// Cold start against a warm session.
//
// The Atom project is grown to 600 extra nodes. A cold start is a new server
// process opening it from disk: time to /health, then a new agent's first
// `context` (which opens the project) and a full read of the three
// artboards. A warm session is the same agent work against the running
// server that already has the project open. The operating system's file
// cache is not flushed between cold starts, because that needs admin rights;
// the cold numbers are a new process, not a cold disk.

import { join } from "node:path";
import {
  type Context,
  type DrillResult,
  drillDir,
  seedInto,
  server,
  token,
} from "../lib/context.ts";
import { AGENTS, Mcp, readArtboard } from "../lib/mcp.ts";
import { check, median, ms, now, tag } from "../lib/util.ts";
import { ATOM, Writer } from "../lib/writer.ts";

const COLD = 5;
const WARM = 10;

type Timing = {
  health: number;
  connect: number;
  context: number;
  read: number;
  total: number;
};

async function session(
  url: string,
  pairing: string,
): Promise<Omit<Timing, "health" | "total">> {
  const t0 = now();
  const mcp = await Mcp.connect(url, pairing, AGENTS[1]);
  const t1 = now();
  await mcp.declare(ATOM.project);
  const t2 = now();
  for (const target of ATOM.artboards)
    await readArtboard(mcp, ATOM.project, target.id);
  const t3 = now();
  await mcp.close();
  return { connect: t1 - t0, context: t2 - t1, read: t3 - t2 };
}

function row(label: string, timings: Timing[], key: keyof Timing): string {
  const values = timings.map((t) => t[key]);
  return `| ${label} | ${ms(median(values))} | ${ms(Math.min(...values))} | ${ms(Math.max(...values))} |`;
}

export async function start(ctx: Context, port: number): Promise<DrillResult> {
  const started = now();
  const dir = drillDir(ctx, "start");
  const failures: string[] = [];
  seedInto(ctx, join(dir, "projects"));
  const srv = server(ctx, dir, "server", port);
  const runTag = tag();
  try {
    await srv.start();
    const pairing = await token(srv, "start-drill");
    await Promise.all(
      ATOM.artboards.map(async (target, index) => {
        const mcp = await Mcp.connect(srv.url, pairing, AGENTS[index]);
        await mcp.declare(ATOM.project);
        const writer = new Writer(
          mcp,
          ATOM.project,
          target.id,
          target.parent,
          `st${runTag}w${index}`,
          48,
        );
        await writer.sync();
        for (let i = 0; i < 10; i++) {
          const outcome = await writer.insert(20);
          if (outcome.kind !== "acked")
            throw new Error(
              `growing the project failed: ${JSON.stringify(outcome)}`,
            );
        }
        await mcp.close();
      }),
    );
    await srv.stop();

    const cold: Timing[] = [];
    const warm: Timing[] = [];
    for (let i = 0; i < COLD; i++) {
      const boot = await srv.start();
      const s = await session(srv.url, pairing);
      cold.push({ health: boot.healthMs, ...s, total: now() - boot.spawnedAt });
      if (i < COLD - 1) await srv.stop();
    }
    for (let i = 0; i < WARM; i++) {
      const s = await session(srv.url, pairing);
      warm.push({ health: 0, ...s, total: s.connect + s.context + s.read });
    }
    await srv.stop();

    check(
      cold.length === COLD && warm.length === WARM,
      "not every start was timed",
      failures,
    );
    const coldTotal = median(cold.map((t) => t.total));
    const warmTotal = median(warm.map((t) => t.total));
    const details = [
      `- Dataset: the seeded Atom project plus 600 inserted text nodes across its three artboards; ${COLD} cold starts and ${WARM} warm sessions.`,
      "- Cold: a new server process; the first agent's `context` opens the project from disk. Warm: a new agent session against the running server with the project open. The OS file cache is not flushed (that needs admin rights).",
      "",
      "| Cold start (new process) | Median | Min | Max |",
      "| --- | --- | --- | --- |",
      row("Process start to /health", cold, "health"),
      row("MCP initialize", cold, "connect"),
      row("First `context` (opens the project)", cold, "context"),
      row("Read the three artboards", cold, "read"),
      row("Process start to first full read", cold, "total"),
      "",
      "| Warm session (running server) | Median | Min | Max |",
      "| --- | --- | --- | --- |",
      row("MCP initialize", warm, "connect"),
      row("`context`", warm, "context"),
      row("Read the three artboards", warm, "read"),
      row("Session start to full read", warm, "total"),
    ];
    return {
      name: "start",
      title: "Cold start against a warm session",
      status: failures.length === 0 ? "PASS" : "FAIL",
      seconds: (now() - started) / 1000,
      headline: `cold ${ms(coldTotal)} from process start to first full read (median of ${COLD}); warm ${ms(warmTotal)} (median of ${WARM})`,
      details,
      failures,
    };
  } finally {
    if (srv.running) await srv.kill("SIGKILL");
  }
}
