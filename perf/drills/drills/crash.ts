// Crash drill: SIGKILL the runtime while agents write, restart it, and
// reconcile every acknowledged receipt with the stored state.
//
// Three agents write into the three Atom artboards as fast as the runtime
// acknowledges. Each round kills the server with SIGKILL at a random moment
// mid-writes; after three rounds the server starts once more and a fresh
// agent checks that:
// - every node an acknowledged write inserted is stored, with its text;
// - retrying every acknowledged write with the same operationId and the
//   same content returns `replayed: true` with the same revisions;
// - writes sent but never answered either replay (they committed before
//   the kill) or commit now (they did not), and never fail as reused;
// - the file passes SQLite's full integrity check after a clean stop.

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
import { AGENTS, type Json, Mcp, readArtboard } from "../lib/mcp.ts";
import { check, log, ms, now, sleep, tag } from "../lib/util.ts";
import { type Ack, ATOM, type Unanswered, Writer } from "../lib/writer.ts";

const ROUNDS = 3;

export async function crash(ctx: Context, port: number): Promise<DrillResult> {
  const started = now();
  const dir = drillDir(ctx, "crash");
  const failures: string[] = [];
  const details: string[] = [];
  const file = seedInto(ctx, join(dir, "projects"));
  const srv = server(ctx, dir, "server", port);
  const acks: Ack[] = [];
  const unanswered: Unanswered[] = [];
  const kills: {
    round: number;
    acked: number;
    unanswered: number;
    aliveMs: number;
  }[] = [];
  const refusals: string[] = [];
  let pairing = "";
  const runTag = tag();

  try {
    for (let round = 1; round <= ROUNDS; round++) {
      const boot = await srv.start();
      if (!pairing) pairing = await token(srv, "crash-drill");
      const writers: Writer[] = [];
      for (const [index, target] of ATOM.artboards.entries()) {
        const mcp = await Mcp.connect(srv.url, pairing, AGENTS[index]);
        await mcp.declare(ATOM.project);
        const writer = new Writer(
          mcp,
          ATOM.project,
          target.id,
          target.parent,
          `cr${runTag}r${round}w${index}`,
        );
        await writer.sync();
        writers.push(writer);
      }

      // Every writer writes until its request goes unanswered.
      let stop = false;
      const loops = writers.map(async (writer) => {
        while (!stop) {
          const outcome = await writer.insert(
            1 + Math.floor(Math.random() * 3),
          );
          if (outcome.kind === "unanswered") return;
          if (outcome.kind === "refused") {
            refusals.push(`${outcome.error.code}: ${outcome.error.message}`);
            await sleep(50);
          }
        }
      });

      // Kill at a random moment once at least 30 writes are acknowledged.
      const killAfter = 1500 + Math.random() * 3000;
      const roundStart = now();
      while (
        now() - roundStart < killAfter ||
        writers.reduce((n, w) => n + w.acks.length, 0) < 30
      ) {
        if (now() - roundStart > 60_000)
          throw new Error("fewer than 30 writes were acknowledged in 60 s");
        await sleep(25);
      }
      const ackedBefore = writers.reduce((n, w) => n + w.acks.length, 0);
      await srv.kill("SIGKILL");
      stop = true;
      await Promise.all(loops);
      for (const writer of writers) {
        acks.push(...writer.acks);
        unanswered.push(...writer.unanswered);
      }
      const roundAcked = writers.reduce((n, w) => n + w.acks.length, 0);
      const roundUnanswered = writers.reduce(
        (n, w) => n + w.unanswered.length,
        0,
      );
      kills.push({
        round,
        acked: roundAcked,
        unanswered: roundUnanswered,
        aliveMs: now() - boot.spawnedAt,
      });
      log(
        `crash round ${round}: SIGKILL after ${roundAcked} acknowledged writes (${ackedBefore} when the kill was sent), ${roundUnanswered} unanswered`,
      );
    }

    // Restart and reconcile.
    const boot = await srv.start();
    const verifier = await Mcp.connect(srv.url, pairing, AGENTS[0]);
    const openStarted = now();
    await verifier.declare(ATOM.project);
    const openMs = now() - openStarted;

    const stored = new Map<string, Json>();
    const revisions = new Map<string, number>();
    for (const target of ATOM.artboards) {
      const read = await readArtboard(verifier, ATOM.project, target.id);
      revisions.set(target.id, read.revision);
      for (const node of read.nodes) stored.set(node.id, node);
    }

    let missing = 0;
    let wrongText = 0;
    const missingExamples: string[] = [];
    for (const ack of acks) {
      for (const node of ack.inserted) {
        const found = stored.get(node.id);
        if (!found) {
          missing += 1;
          if (missingExamples.length < 5)
            missingExamples.push(`${node.id} (${ack.operationId})`);
        } else if (found.props?.content?.value !== node.content) {
          wrongText += 1;
          if (missingExamples.length < 5)
            missingExamples.push(`${node.id} has other text`);
        }
      }
    }

    let replayed = 0;
    const replayProblems: string[] = [];
    for (const ack of acks) {
      const answer = await verifier.call("write", ack.args);
      if (!answer.ok) {
        replayProblems.push(
          `${ack.operationId}: ${answer.error.code}: ${answer.error.message}`,
        );
        continue;
      }
      const sameRevision =
        answer.value.artboards?.[ack.artboardId] ===
        ack.result.artboards?.[ack.artboardId];
      if (answer.value.replayed === true && sameRevision) {
        replayed += 1;
      } else {
        replayProblems.push(
          `${ack.operationId}: replayed=${answer.value.replayed}, revision ${answer.value.artboards?.[ack.artboardId]} (acknowledged ${ack.result.artboards?.[ack.artboardId]})`,
        );
      }
    }

    let committedBeforeKill = 0;
    let committedNow = 0;
    let notApplicable = 0;
    const unansweredProblems: string[] = [];
    for (const pending of unanswered) {
      const answer = await verifier.call("write", pending.args);
      if (answer.ok) {
        if (answer.value.replayed) committedBeforeKill += 1;
        else committedNow += 1;
      } else if (
        answer.error.code === "stale_revision" ||
        answer.error.code === "stale_generation"
      ) {
        // Not committed, and its expected revision has moved on: the writer
        // would read again and rebuild it. Nothing was lost.
        notApplicable += 1;
      } else {
        unansweredProblems.push(
          `${pending.operationId}: ${answer.error.code}: ${answer.error.message}`,
        );
      }
    }
    await verifier.close();
    await srv.stop();
    const fileCheck = integrity(file);

    check(
      acks.length > 0,
      "no write was acknowledged, so nothing was tested",
      failures,
    );
    check(
      missing === 0,
      `${missing} acknowledged node(s) were not stored: ${missingExamples.join(", ")}`,
      failures,
    );
    check(
      wrongText === 0,
      `${wrongText} acknowledged node(s) were stored with other text`,
      failures,
    );
    check(
      replayProblems.length === 0,
      `${replayProblems.length} acknowledged write(s) did not replay: ${replayProblems.slice(0, 5).join("; ")}`,
      failures,
    );
    check(
      unansweredProblems.length === 0,
      `${unansweredProblems.length} unanswered write(s) failed on retry: ${unansweredProblems.slice(0, 5).join("; ")}`,
      failures,
    );
    check(
      fileCheck === "ok",
      `the file failed integrity_check after a clean stop: ${fileCheck}`,
      failures,
    );

    const insertedNodes = acks.reduce((n, ack) => n + ack.inserted.length, 0);
    details.push(
      `- ${ROUNDS} rounds of three agents inserting text nodes into the three Atom artboards, each ended by \`SIGKILL\` at a random moment mid-writes.`,
      ...kills.map(
        (kill) =>
          `- Round ${kill.round}: killed ${ms(kill.aliveMs)} after start, with ${kill.acked} acknowledged writes and ${kill.unanswered} sent but unanswered.`,
      ),
      `- After the last kill the server reached /health in ${ms(boot.healthMs)}; the first \`context\` (opening the file and replaying its log) took ${ms(openMs)}.`,
      `- Acknowledged writes: ${acks.length}, inserting ${insertedNodes} nodes. Stored after restart: ${insertedNodes - missing - wrongText} of ${insertedNodes} with the acknowledged text (${missing} missing, ${wrongText} with other text).`,
      `- Retried with the same operationId and content: ${replayed} of ${acks.length} returned \`replayed: true\` with the acknowledged revision.`,
      `- Unanswered at a kill: ${unanswered.length}. On retry ${committedBeforeKill} replayed (they had committed before the kill), ${committedNow} committed then, ${notApplicable} were refused as stale (never committed), ${unansweredProblems.length} failed otherwise.`,
      `- Final artboard revisions: ${[...revisions.entries()].map(([id, rev]) => `${id} ${rev}`).join(", ")}.`,
      `- \`PRAGMA integrity_check\` after a clean stop: ${fileCheck}.`,
    );
    if (refusals.length > 0) {
      details.push(
        `- Writes refused during the rounds (not acknowledged, so not counted as lost): ${refusals.length}, first: ${refusals[0]}.`,
      );
    }

    return {
      name: "crash",
      title: "SIGKILL mid-writes, then reconcile receipts",
      status: failures.length === 0 ? "PASS" : "FAIL",
      seconds: (now() - started) / 1000,
      headline: `${acks.length} acknowledged writes over ${ROUNDS} kills; ${missing + wrongText} lost; ${replayed}/${acks.length} replayed`,
      details,
      failures,
    };
  } finally {
    if (srv.running) await srv.kill("SIGKILL");
  }
}
