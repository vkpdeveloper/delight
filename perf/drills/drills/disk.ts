// Full-disk drills: run out of disk during a checkpoint and during an export,
// on a small disk image made and removed with hdiutil inside the drill.
//
// The project lives on a 64 MiB HFS+ image; the server's other files and the
// drill's logs stay on the normal disk. The project is grown first, so a
// checkpoint and an export copy need real room. Then:
//
// Checkpoint: the image is filled to the last byte and a named checkpoint is
// created. It must fail with `disk_full` and a next step, store nothing, and
// leave the server answering. After the filler is deleted the same request
// (same operationId) must succeed. A large write sent while the disk is full
// must also fail with `disk_full`, or commit if SQLite had room reserved, and
// a refused one must commit when retried unchanged.
//
// Export: the image is filled to half the project's size and an export copy
// is made. It must fail with `disk_full`, leave no partial file behind, and
// succeed unchanged once the room is back, with a copy that passes
// SQLite's integrity check.
//
// Both end with a clean stop, SQLite's full integrity check of the project
// and a restart that opens it (the runtime refuses a damaged file with
// `integrity_failed`) and finds the checkpoint and the retried write.

import { existsSync, readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  type Context,
  type DrillResult,
  drillDir,
  integrity,
  seedInto,
  server,
  token,
} from "../lib/context.ts";
import { DiskImage, hdiutilAvailable } from "../lib/disk.ts";
import {
  AGENTS,
  type Json,
  Mcp,
  readArtboard,
  type ToolResult,
} from "../lib/mcp.ts";
import { answers } from "../lib/server.ts";
import { bytes, check, log, now, tag } from "../lib/util.ts";
import { ATOM, Writer } from "../lib/writer.ts";

const IMAGE_MB = 64;

function describe(answer: ToolResult): string {
  if (answer.ok) return "succeeded";
  const next = answer.error.nextAction
    ? ` Next step: "${answer.error.nextAction}"`
    : " (no next step given)";
  return `\`${answer.error.code}\`: "${answer.error.message}".${next}`;
}

function fileBytes(file: string): number {
  let total = 0;
  for (const suffix of ["", "-wal"]) {
    if (existsSync(file + suffix)) total += statSync(file + suffix).size;
  }
  return total;
}

export async function disk(ctx: Context, port: number): Promise<DrillResult[]> {
  const started = now();
  const titles = {
    checkpoint: "Disk full during a checkpoint",
    export: "Disk full during an export",
  };
  if (!hdiutilAvailable()) {
    const why =
      "needs hdiutil (macOS) for the small disk image; nothing was tested";
    return (["checkpoint", "export"] as const).map((kind) => ({
      name: `disk-${kind}`,
      title: titles[kind],
      status: "NOT RUN" as const,
      seconds: 0,
      headline: why,
      details: [`- Not run: ${why}.`],
      failures: [`not run: ${why}`],
    }));
  }

  const dir = drillDir(ctx, "disk");
  const image = new DiskImage(dir, IMAGE_MB);
  const cp = { failures: [] as string[], details: [] as string[] };
  const ex = { failures: [] as string[], details: [] as string[] };
  const shared: string[] = [];
  let srv: ReturnType<typeof server> | null = null;
  const runTag = tag();

  try {
    image.attach();
    const projectsDir = join(image.mount, "projects");
    const file = seedInto(ctx, projectsDir);
    srv = server(ctx, dir, "server", port, projectsDir);

    // Grow the project so a checkpoint and a copy need real room.
    await srv.start();
    const pairing = await token(srv, "disk-drill");
    const url = srv.url;
    await Promise.all(
      ATOM.artboards.map(async (target, index) => {
        const mcp = await Mcp.connect(url, pairing, AGENTS[index]);
        await mcp.declare(ATOM.project);
        const writer = new Writer(
          mcp,
          ATOM.project,
          target.id,
          target.parent,
          `dg${runTag}w${index}`,
          300,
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
    // A clean stop folds SQLite's log into the file, so the restart below
    // starts with no room already reserved in the log.
    await srv.stop();
    const grown = fileBytes(file);
    shared.push(
      `- Project on a ${IMAGE_MB} MiB HFS+ image made with hdiutil, grown to ${bytes(grown)} (600 inserted text nodes); ${bytes(image.free())} free before filling.`,
    );

    await srv.start();
    const agent = await Mcp.connect(srv.url, pairing, AGENTS[0]);
    await agent.declare(ATOM.project);
    const [first, second] = ATOM.artboards;
    const w0 = new Writer(
      agent,
      ATOM.project,
      first.id,
      first.parent,
      `dc${runTag}a`,
      300,
    );
    await w0.sync();
    const helper = await Mcp.connect(srv.url, pairing, AGENTS[1]);
    await helper.declare(ATOM.project);
    const w1 = new Writer(
      helper,
      ATOM.project,
      second.id,
      second.parent,
      `dc${runTag}b`,
      300,
    );
    await w1.sync();
    // One more change, so the checkpoint's snapshots are not stored yet.
    const fresh = await w0.insert(5);
    if (fresh.kind !== "acked")
      throw new Error("the write before filling the disk failed");

    // ---- Checkpoint on a full disk.
    const freeFull = image.fill(0);
    log(`disk: image filled, ${freeFull} bytes free`);
    const cpName = `Drill on a full disk ${runTag}`;
    const cpArgs = {
      action: "create",
      projectId: ATOM.project,
      name: cpName,
      note: "Created by the full-disk drill.",
      operationId: `op_drill_checkpoint_${runTag}`,
    };
    const cpFull = await agent.call("checkpoint", cpArgs);
    const bigWrite = await w1.insert(100);
    const healthy = await answers(srv.url);
    const listFull = await agent.must("checkpoint", {
      action: "list",
      projectId: ATOM.project,
    });
    const storedWhileFull = (listFull.checkpoints ?? []).some(
      (c: Json) => c.name === cpName,
    );
    const freeAfter = image.unfill();

    const cpRetry = await agent.call("checkpoint", cpArgs);
    const checkpointId: string | undefined = cpRetry.ok
      ? cpRetry.value.checkpoints?.[0]?.id
      : undefined;
    const listAfter = await agent.must("checkpoint", {
      action: "list",
      projectId: ATOM.project,
    });
    const listedAfter = (listAfter.checkpoints ?? []).some(
      (c: Json) => c.name === cpName,
    );

    let bigRetry: ToolResult | null = null;
    const bigIds =
      bigWrite.kind === "refused"
        ? []
        : (w1.acks.at(-1)?.inserted.map((n) => n.id) ?? []);
    let bigRetryIds: string[] = [];
    if (bigWrite.kind === "refused" && bigWrite.args) {
      bigRetry = await helper.call("write", bigWrite.args);
      bigRetryIds = bigWrite.args.ops[0].nodes.map((n: Json) => n.id);
    }

    check(
      !cpFull.ok && cpFull.error.code === "disk_full",
      `checkpoint on a full disk: expected disk_full, got ${describe(cpFull)}`,
      cp.failures,
    );
    check(
      cpFull.ok || Boolean(cpFull.error.nextAction),
      "the disk_full error gave no next step",
      cp.failures,
    );
    check(
      !storedWhileFull,
      "the refused checkpoint was listed while the disk was full",
      cp.failures,
    );
    check(
      healthy,
      "the server stopped answering /health while the disk was full",
      cp.failures,
    );
    check(
      cpRetry.ok && listedAfter,
      `the same checkpoint request failed after space came back: ${describe(cpRetry)}`,
      cp.failures,
    );
    if (bigWrite.kind === "refused") {
      check(
        bigWrite.error.code === "disk_full",
        `a write on a full disk: expected disk_full, got \`${bigWrite.error.code}\``,
        cp.failures,
      );
      check(
        bigRetry?.ok === true && bigRetry.value.replayed === false,
        `the refused write, retried unchanged, did not commit: ${bigRetry ? describe(bigRetry) : "not retried"}`,
        cp.failures,
      );
    } else if (bigWrite.kind === "unanswered") {
      cp.failures.push("a write on a full disk got no answer");
    }

    cp.details.push(
      `- Filled the image to ${bytes(freeFull)} free, then created the checkpoint "${cpName}" with operationId \`${cpArgs.operationId}\`: ${describe(cpFull)}`,
      `- While full: /health ${healthy ? "answered" : "did not answer"}; the checkpoint list ${storedWhileFull ? "showed" : "did not show"} the refused checkpoint.`,
      bigWrite.kind === "acked"
        ? "- A 100-node write sent while full committed: SQLite still had room reserved in its log. Nothing was refused, so nothing needed keeping."
        : bigWrite.kind === "refused"
          ? `- A 100-node write sent while full: \`${bigWrite.error.code}\`. Retried unchanged after space came back: ${bigRetry ? (bigRetry.ok ? `committed (replayed: ${bigRetry.value.replayed})` : describe(bigRetry)) : "not retried"}.`
          : "- A 100-node write sent while full got no answer.",
      `- Deleted the filler (${bytes(freeAfter)} free) and sent the same checkpoint request again: ${cpRetry.ok ? `saved as \`${checkpointId}\`` : describe(cpRetry)}.`,
    );

    // ---- Export on a disk with room for half a copy.
    const before = fileBytes(file);
    const slack = Math.floor(before / 2);
    const freeHalf = image.fill(slack);
    log(`disk: image filled to ${freeHalf} bytes free for the export`);
    const exportArgs = {
      action: "exportCopy",
      projectId: ATOM.project,
      name: `Drill export ${runTag}`,
    };
    const exFull = await agent.call("project", exportArgs);
    const exportsDir = join(projectsDir, "exports");
    const leftovers = existsSync(exportsDir) ? readdirSync(exportsDir) : [];
    const freeBack = image.unfill();
    const exRetry = await agent.call("project", exportArgs);
    const exportedName: string | undefined = exRetry.ok
      ? exRetry.value.projects?.[0]?.fileName
      : undefined;
    const exported = exportedName ? join(projectsDir, exportedName) : "";
    const exportedCheck =
      exported && existsSync(exported) ? integrity(exported) : "no file";

    check(
      !exFull.ok && exFull.error.code === "disk_full",
      `export on a full disk: expected disk_full, got ${describe(exFull)}`,
      ex.failures,
    );
    check(
      exFull.ok || Boolean(exFull.error.nextAction),
      "the disk_full error gave no next step",
      ex.failures,
    );
    check(
      leftovers.length === 0,
      `the failed export left files behind: ${leftovers.join(", ")}`,
      ex.failures,
    );
    check(
      exRetry.ok,
      `the same export failed after space came back: ${describe(exRetry)}`,
      ex.failures,
    );
    check(
      exportedCheck === "ok",
      `the exported copy failed integrity_check: ${exportedCheck}`,
      ex.failures,
    );
    ex.details.push(
      `- Filled the image to ${bytes(freeHalf)} free (half of the ${bytes(before)} project) and exported a copy: ${describe(exFull)}`,
      `- Files left in the exports folder by the failed export: ${leftovers.length === 0 ? "none" : leftovers.join(", ")}.`,
      `- Deleted the filler (${bytes(freeBack)} free) and sent the same export again: ${exRetry.ok ? `wrote \`${exportedName}\`, integrity_check ${exportedCheck}` : describe(exRetry)}.`,
    );

    // ---- The project reopens intact.
    await agent.close();
    await helper.close();
    await srv.stop();
    const fileCheck = integrity(file);
    await srv.start();
    const reader = await Mcp.connect(srv.url, pairing, AGENTS[2]);
    const reopen = await reader.call("context", {
      projectId: ATOM.project,
      agent: {
        model: AGENTS[2].model,
        reasoningEffort: AGENTS[2].reasoningEffort,
      },
    });
    // Comparing the checkpoint with the current state reads its snapshots.
    const cpGet = checkpointId
      ? await reader.call("checkpoint", {
          action: "compare",
          projectId: ATOM.project,
          from: { kind: "checkpoint", checkpointId },
          to: { kind: "current" },
        })
      : null;
    const nodes = reopen.ok
      ? (await readArtboard(reader, ATOM.project, second.id)).nodes
      : [];
    const ids = new Set(nodes.map((n: Json) => n.id));
    const expectIds = bigWrite.kind === "refused" ? bigRetryIds : bigIds;
    const missing = expectIds.filter((id) => !ids.has(id)).length;
    await reader.close();
    await srv.stop();

    const reopenLine = `- After a clean stop: \`PRAGMA integrity_check\` ${fileCheck}; the restarted server opened the project ${reopen.ok ? "without an error" : `with ${describe(reopen)}`}.`;
    for (const part of [cp, ex]) {
      check(
        fileCheck === "ok",
        `the project failed integrity_check: ${fileCheck}`,
        part.failures,
      );
      check(
        reopen.ok,
        `the project did not reopen: ${describe(reopen)}`,
        part.failures,
      );
      part.details.push(reopenLine);
    }
    check(
      cpGet?.ok === true,
      `the checkpoint did not resolve after reopening: ${cpGet ? describe(cpGet) : "no checkpoint"}`,
      cp.failures,
    );
    check(
      missing === 0,
      `${missing} of ${expectIds.length} nodes of the write made around the full disk are missing after reopening`,
      cp.failures,
    );
    cp.details.push(
      `- After reopening, checkpoint \`${checkpointId ?? "none"}\` ${cpGet?.ok ? "resolves (compared with the current state)" : "does not resolve"}, and ${expectIds.length - missing} of ${expectIds.length} nodes of the 100-node write are stored.`,
    );
  } finally {
    if (srv?.running) await srv.kill("SIGKILL");
    image.detach();
  }

  const seconds = (now() - started) / 1000;
  return [
    {
      name: "disk-checkpoint",
      title: titles.checkpoint,
      status: cp.failures.length === 0 ? "PASS" : "FAIL",
      seconds,
      headline:
        cp.failures.length === 0
          ? "disk_full, nothing stored, same request saved after space came back, file intact"
          : cp.failures[0],
      details: [...shared, ...cp.details],
      failures: cp.failures,
    },
    {
      name: "disk-export",
      title: titles.export,
      status: ex.failures.length === 0 ? "PASS" : "FAIL",
      seconds,
      headline:
        ex.failures.length === 0
          ? "disk_full, no partial file, same export written after space came back, file intact"
          : ex.failures[0],
      details: [...shared, ...ex.details],
      failures: ex.failures,
    },
  ];
}
