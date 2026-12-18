// Stalled-viewer drill: freeze a viewer while agents keep writing, let it
// go, and compare what it shows with a fresh read.
//
// The viewer is a separate process mirroring the three Atom artboards over
// /ws the way an editor tab does. First a control round: agents write while
// it watches, and its state must match a fresh read. Then the viewer is
// frozen with SIGSTOP for the stall time while agents insert, edit and
// delete; the runtime must keep acknowledging writes (a slow viewer never
// holds up a save). After SIGCONT the viewer recovers however the runtime
// tells it to (patches it still has, `resyncRequired`, or a dropped
// connection it reopens) and must then match a fresh read node for node.

import { closeSync, existsSync, openSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import {
  type Context,
  type DrillResult,
  drillDir,
  seedInto,
  server,
  token,
} from "../lib/context.ts";
import { AGENTS, Mcp } from "../lib/mcp.ts";
import {
  differences,
  freshRead,
  nodeCount,
  type ViewerState,
} from "../lib/sync.ts";
import { check, log, median, ms, now, sleep, tag } from "../lib/util.ts";
import { ATOM, Writer } from "../lib/writer.ts";

const ARTBOARDS = ATOM.artboards.map((a) => a.id);

export async function viewer(ctx: Context, port: number): Promise<DrillResult> {
  const started = now();
  const dir = drillDir(ctx, "viewer");
  const failures: string[] = [];
  const details: string[] = [];
  seedInto(ctx, join(dir, "projects"));
  const srv = server(ctx, dir, "server", port);
  const logFd = openSync(join(dir, "viewer.log"), "a");
  let child: ReturnType<typeof Bun.spawn> | null = null;
  let stopped = false;
  const runTag = tag();

  const dump = async (label: string): Promise<ViewerState> => {
    const path = join(dir, `viewer-${label}.json`);
    if (existsSync(path)) rmSync(path);
    const stdin = child?.stdin;
    if (!stdin || typeof stdin === "number")
      throw new Error("the viewer has no stdin");
    stdin.write(`dump ${path}\n`);
    stdin.flush();
    const deadline = now() + 10_000;
    while (!existsSync(path)) {
      if (now() > deadline)
        throw new Error("the viewer did not answer a dump within 10 s");
      await sleep(20);
    }
    return JSON.parse(readFileSync(path, "utf8")) as ViewerState;
  };

  /**
   * Waits until the viewer is synced at the stored revisions, then takes a
   * fresh read and compares. Nothing writes while this runs.
   */
  const settle = async (reader: Mcp, label: string, timeoutMs: number) => {
    const deadline = now() + timeoutMs;
    const settleStart = now();
    for (;;) {
      const revisions = await Promise.all(
        ARTBOARDS.map(async (artboardId) => {
          const out = await reader.must("read", {
            projectId: ATOM.project,
            artboardId,
            format: "outline",
            depth: 1,
          });
          return out.artboardRevision as number;
        }),
      );
      const seen = await dump(label);
      const caughtUp =
        seen.synced &&
        ARTBOARDS.every(
          (id, i) => seen.artboards[id]?.revision === revisions[i],
        );
      if (caughtUp || now() > deadline) {
        const waited = now() - settleStart;
        const fresh = await freshRead(srv.url, ATOM.project, ARTBOARDS);
        const final = await dump(`${label}-final`);
        return { seen: final, fresh, caughtUp, ms: waited };
      }
      await sleep(200);
    }
  };

  try {
    await srv.start();
    const pairing = await token(srv, "viewer-drill");
    const writers: Writer[] = [];
    for (const [index, target] of ATOM.artboards.entries()) {
      const mcp = await Mcp.connect(srv.url, pairing, AGENTS[index]);
      await mcp.declare(ATOM.project);
      const writer = new Writer(
        mcp,
        ATOM.project,
        target.id,
        target.parent,
        `vw${runTag}w${index}`,
        48,
      );
      await writer.sync();
      writers.push(writer);
    }

    child = Bun.spawn({
      cmd: [
        process.execPath,
        join(import.meta.dir, "..", "viewer-child.ts"),
        srv.url,
        ATOM.project,
        ARTBOARDS.join(","),
      ],
      stdin: "pipe",
      stdout: logFd,
      stderr: logFd,
    });
    const ready = await settle(writers[0].mcp, "ready", 30_000);
    if (!ready.seen.synced) throw new Error("the viewer never subscribed");

    // Control round: the viewer watches live.
    const acksBefore = () => writers.reduce((n, w) => n + w.acks.length, 0);
    await Promise.all(
      writers.map(async (w) => {
        for (let i = 0; i < 30; i++) await w.mixed();
      }),
    );
    const control = await settle(writers[0].mcp, "control", 30_000);
    const controlDiff = differences(control.seen.artboards, control.fresh);
    check(
      control.caughtUp && controlDiff.length === 0,
      `without a stall the viewer did not match a fresh read: ${controlDiff.join("; ") || "it never caught up"}`,
      failures,
    );
    const controlCounters = control.seen.counters;

    // The stall.
    const stallMs = ctx.stallSeconds * 1000;
    const pid = child.pid;
    process.kill(pid, "SIGSTOP");
    stopped = true;
    const stallStart = now();
    const ackTimes: number[] = [];
    const ackedAtStall = acksBefore();
    let refusedDuringStall = 0;
    await Promise.all(
      writers.map(async (w) => {
        while (now() - stallStart < stallMs - 1000) {
          const t = now();
          const outcome = await w.mixed();
          if (outcome.kind === "acked") ackTimes.push(now() - t);
          else refusedDuringStall += 1;
        }
      }),
    );
    while (now() - stallStart < stallMs) await sleep(50);
    const writesDuringStall = acksBefore() - ackedAtStall;
    process.kill(pid, "SIGCONT");
    stopped = false;
    const actualStall = now() - stallStart;
    log(
      `viewer: stalled ${ms(actualStall)} while ${writesDuringStall} writes were acknowledged`,
    );

    const after = await settle(writers[0].mcp, "after", 60_000);
    const diff = differences(after.seen.artboards, after.fresh);
    const c = after.seen.counters;
    check(
      writesDuringStall > 0,
      "no write was acknowledged while the viewer was stalled",
      failures,
    );
    check(
      refusedDuringStall === 0,
      `${refusedDuringStall} write(s) were refused while the viewer was stalled`,
      failures,
    );
    check(
      after.caughtUp,
      `after the stall the viewer did not catch up within 60 s (connected: ${after.seen.connected}, last error: ${c.lastError ?? "none"})`,
      failures,
    );
    check(
      diff.length === 0,
      `after the stall the viewer differs from a fresh read: ${diff.join("; ")}`,
      failures,
    );

    const recovered: string[] = [];
    if (c.closes > controlCounters.closes)
      recovered.push(
        `the runtime dropped the connection and the viewer opened a new one (${c.connects - controlCounters.connects}x)`,
      );
    if (c.resyncRequired > controlCounters.resyncRequired)
      recovered.push(
        `\`resyncRequired\` ${c.resyncRequired - controlCounters.resyncRequired}x (${Object.entries(
          c.resyncReasons,
        )
          .map(([r, n]) => `${r} ${n}`)
          .join(", ")})`,
      );
    if (c.gaps > controlCounters.gaps)
      recovered.push(
        `a gap in \`seq\` ${c.gaps - controlCounters.gaps}x, answered with \`resync\``,
      );
    if (recovered.length === 0)
      recovered.push("the patches waiting for it, in order, with no resync");

    details.push(
      `- Viewer: a separate process mirroring the three Atom artboards over /ws like an editor tab (snapshot, patches in seq order, resync on a gap or \`resyncRequired\`, reconnect when dropped).`,
      `- Control round without a stall: 90 writes; the viewer matched a fresh read (${nodeCount(control.fresh)} nodes) ${control.caughtUp && controlDiff.length === 0 ? "exactly" : "NOT exactly"}.`,
      `- Stall: SIGSTOP for ${ms(actualStall)}. Agents kept writing (inserts, edits, deletes): ${writesDuringStall} writes acknowledged, ${refusedDuringStall} refused, ack median ${ms(median(ackTimes))}, max ${ms(Math.max(0, ...ackTimes))}.`,
      `- After SIGCONT the viewer recovered through: ${recovered.join("; ")}. It caught up in ${ms(after.ms)}.`,
      `- Compared with a fresh read: ${diff.length === 0 ? `identical, ${nodeCount(after.fresh)} nodes over ${ARTBOARDS.length} artboards at revisions ${ARTBOARDS.map((id) => after.fresh[id]?.revision).join(", ")}` : diff.join("; ")}.`,
      `- Viewer counters: ${c.connects} connections, ${c.snapshots} snapshots, ${c.patches} patches applied, ${c.duplicatePatches} duplicates ignored, ${c.resyncsSent} resyncs sent, ${c.errors} errors.`,
    );
    for (const w of writers) await w.mcp.close();
    await srv.stop();
    return {
      name: "viewer",
      title: "Stalled viewer reconnects and matches a fresh read",
      status: failures.length === 0 ? "PASS" : "FAIL",
      seconds: (now() - started) / 1000,
      headline:
        failures.length === 0
          ? `stalled ${ms(actualStall)} over ${writesDuringStall} writes; matched a fresh read`
          : failures[0],
      details,
      failures,
    };
  } finally {
    if (child) {
      if (stopped) process.kill(child.pid, "SIGCONT");
      child.kill("SIGKILL");
      await child.exited;
    }
    closeSync(logFd);
    if (srv.running) await srv.kill("SIGKILL");
  }
}
