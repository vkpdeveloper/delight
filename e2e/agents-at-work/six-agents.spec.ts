// Six agents building Billing at once, with animation on: the page stays at
// 60 fps (median of at least 58 and under 1% dropped frames on the frame
// probe), every cursor shows its two-word name, the viewport stays where the
// person left it, and an agent's change still reaches the screen fast
// (commit-to-paint p95 under 100 ms).

import { expect, test } from "@playwright/test";
import { percentile } from "../support/editor";
import { DelightServer } from "../support/server";
import {
  ATOM,
  BILLING_PATH,
  CLAUDE_CODE,
  newId,
  runAgentSim,
  WorkingAgent,
} from "./support/agent";
import { readWrite, TRACE_SCRIPT } from "./support/trace";

const PROBE_WRITES = 40;

declare global {
  interface Window {
    __delightFrameProbe?: {
      start(): void;
      stop(): {
        frames: number;
        dropped: number;
        droppedRatio: number;
        medianFps: number;
        p95FrameMs: number;
        longestFrameMs: number;
        durationMs: number;
      };
    };
  }
}

/** The canvas's camera, read from the world layer's transform. */
const worldTransform = () =>
  (document.querySelector(".dl-world") as HTMLElement | null)?.style
    .transform ?? "";

test("six agents at once stay smooth, named and out of the way", async ({
  page,
}, info) => {
  const server = await DelightServer.start();
  const sim: { stop: () => void } = { stop: () => {} };
  try {
    // One more agent of our own, relabelling a note, to time commit-to-paint
    // while the six work.
    const probe = await WorkingAgent.join(server, CLAUDE_CODE);
    const noteId = newId("n");
    const added = await probe.addText(ATOM.billing, noteId, "probe start", {
      x: 24,
      y: 780,
    });
    const probeActor = added.actorId ?? "";

    await page.addInitScript(TRACE_SCRIPT);
    await page.goto(server.baseUrl + BILLING_PATH);
    await expect(
      page.locator(`[data-artboard-id] [data-node-id="${noteId}"]`),
    ).toHaveText("probe start");
    const viewportBefore = await page.evaluate(worldTransform);

    const run = runAgentSim(server, "six-agents.toml");
    // The sim failing part way would leave fewer agents at work while the
    // numbers below still look fine.
    let stopRequested = false;
    let simFailed = false;
    run.done.catch(() => {
      if (!stopRequested) simFailed = true;
    });
    sim.stop = () => {
      stopRequested = true;
      run.process.kill("SIGINT");
    };
    // Wait until all six are on the canvas.
    const cursors = page.locator('[data-testid^="presence-cursor-"]');
    await expect
      .poll(() => cursors.count(), { timeout: 20_000 })
      .toBeGreaterThanOrEqual(7);

    await page.evaluate(() => window.__delightFrameProbe?.start());
    const commitToPaint: number[] = [];
    for (let index = 0; index < PROBE_WRITES; index += 1) {
      const marker = `probe ${index} ${newId("m")}`;
      const spec = { actorId: probeActor, nodeId: noteId, marker };
      const since = await page.evaluate((next) => {
        window.__agentTrace.watch(next);
        return performance.now();
      }, spec);
      await probe.setText(ATOM.billing, noteId, marker);
      await page
        .waitForFunction(
          ({ nodeId, text }) =>
            document
              .querySelector(`[data-artboard-id] [data-node-id="${nodeId}"]`)
              ?.textContent?.includes(text) ?? false,
          { nodeId: noteId, text: marker },
          { timeout: 5_000 },
        )
        .catch(() => undefined);
      const { events, samples } = await page.evaluate(() => ({
        samples: window.__agentTrace.stop(),
        events: window.__agentTrace.events.slice(),
      }));
      const trace = readWrite(events, samples, spec, since);
      if (trace?.patchToShownMs != null) {
        commitToPaint.push(trace.patchToShownMs);
      }
      await page.waitForTimeout(400);
    }
    const frames = await page.evaluate(() =>
      window.__delightFrameProbe?.stop(),
    );

    // Every cursor shows a two-word name.
    const names = await cursors.evaluateAll((elements) =>
      elements.map(
        (element) =>
          element.querySelector("button span span")?.textContent?.trim() ?? "",
      ),
    );
    const viewportAfter = await page.evaluate(worldTransform);

    expect(simFailed, "the six agents kept working").toBe(false);
    sim.stop();
    const simOutput = await run.done.catch((error: Error) => error.message);

    const summary = {
      frames,
      commitToPaintMs: {
        writes: commitToPaint.length,
        p50: percentile(commitToPaint, 0.5),
        p95: percentile(commitToPaint, 0.95),
        max: percentile(commitToPaint, 1),
      },
      names,
      viewport: { before: viewportBefore, after: viewportAfter },
    };
    console.log(`six agents: ${JSON.stringify(summary, null, 2)}`);
    console.log(simOutput);
    info.annotations.push({
      type: "frame probe",
      description: `median ${frames?.medianFps.toFixed(1)} fps, ${(
        (frames?.droppedRatio ?? 1) * 100
      ).toFixed(2)}% dropped, p95 frame ${frames?.p95FrameMs.toFixed(1)} ms`,
    });
    info.annotations.push({
      type: "commit-to-paint p95",
      description: `${summary.commitToPaintMs.p95.toFixed(1)} ms over ${commitToPaint.length} writes`,
    });
    await info.attach("six-agents.json", {
      body: JSON.stringify(summary, null, 2),
      contentType: "application/json",
    });

    expect(frames, "the frame probe ran").toBeDefined();
    expect(frames?.medianFps ?? 0).toBeGreaterThanOrEqual(58);
    expect(frames?.droppedRatio ?? 1).toBeLessThan(0.01);
    expect(names.length).toBeGreaterThanOrEqual(7);
    for (const name of names) {
      expect(name, "each cursor shows a two-word name").toMatch(
        /^\p{Lu}\p{Ll}+ \p{Lu}\p{Ll}+$/u,
      );
    }
    expect(viewportAfter, "the viewport stays where it was").toBe(
      viewportBefore,
    );
    expect(commitToPaint.length).toBeGreaterThanOrEqual(PROBE_WRITES * 0.9);
    expect(summary.commitToPaintMs.p95).toBeLessThan(100);
  } finally {
    sim.stop();
    await server.stop();
  }
});
