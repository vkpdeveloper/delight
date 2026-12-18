// An agent's write shows on the canvas quickly: over 200 writes, the 95th
// percentile from the write's patch arriving to the frame that paints it
// stays under 100 ms.

import { expect, test } from "@playwright/test";
import {
  canvasNode,
  editorPath,
  firstArtboard,
  PAINT_PROBE,
  percentile,
  textNode,
} from "../support/editor";
import { Agent, newId, str } from "../support/mcp";
import { DelightServer } from "../support/server";

const WRITES = 200;
const BUDGET_MS = 100;

interface Timing {
  arrivedAt: number | null;
  paintedAt: number | null;
}

declare global {
  interface Window {
    __liveProbe: {
      arm(nodeId: string, marker: string): void;
      wait(timeoutMs: number): Promise<Timing>;
    };
  }
}

test("agent writes reach the canvas within budget", async ({ page }, info) => {
  const server = await DelightServer.start();
  try {
    const agent = await Agent.pair(server, "Probe Writer");
    const projectId = await agent.firstProjectId();
    const context = await agent.context(projectId);
    const { pageId, artboardId, revision: start } = firstArtboard(context);
    const generation = context.project.generation;
    const nodeId = newId("n");

    let revision = start;
    const added = await agent.write(
      projectId,
      { generation, artboards: { [artboardId]: revision } },
      [
        {
          op: "insertNodes",
          parent: { artboardId },
          position: { kind: "end" },
          nodes: [textNode(nodeId, "Probe", "probe start")],
        },
      ],
      "Add a probe layer",
    );
    revision = added.artboards[artboardId] ?? revision;

    await page.addInitScript(PAINT_PROBE);
    await page.goto(
      server.baseUrl + editorPath(projectId, { pageId, artboardId }),
    );
    await expect(canvasNode(page, nodeId)).toHaveText("probe start");

    await page.evaluate(() => window.__delightFrameProbe?.start());
    const commitToPaint: number[] = [];
    const sendToPaint: number[] = [];
    let missed = 0;
    for (let i = 0; i < WRITES; i += 1) {
      const marker = `probe ${i} ${newId("m")}`;
      await page.evaluate(([id, text]) => window.__liveProbe.arm(id, text), [
        nodeId,
        marker,
      ] as const);
      const sentAt = Date.now();
      const result = await agent.write(
        projectId,
        { generation, artboards: { [artboardId]: revision } },
        [{ op: "patchNode", nodeId, set: { content: str(marker) }, unset: [] }],
        "Update the probe",
      );
      revision = result.artboards[artboardId] ?? revision;
      const timing = await page.evaluate(() => window.__liveProbe.wait(5_000));
      if (timing.paintedAt === null) {
        missed += 1;
        continue;
      }
      sendToPaint.push(timing.paintedAt - sentAt);
      if (timing.arrivedAt !== null) {
        commitToPaint.push(timing.paintedAt - timing.arrivedAt);
      }
    }
    const frames = await page.evaluate(() =>
      window.__delightFrameProbe?.stop(),
    );

    const summary = {
      writes: WRITES,
      painted: WRITES - missed,
      commitToPaintMs: {
        p50: percentile(commitToPaint, 0.5),
        p95: percentile(commitToPaint, 0.95),
        max: percentile(commitToPaint, 1),
      },
      writeToPaintMs: {
        p50: percentile(sendToPaint, 0.5),
        p95: percentile(sendToPaint, 0.95),
        max: percentile(sendToPaint, 1),
      },
      frames,
    };
    console.log(`commit-to-paint: ${JSON.stringify(summary, null, 2)}`);
    info.annotations.push({
      type: "commit-to-paint p95",
      description: `${summary.commitToPaintMs.p95.toFixed(1)} ms over ${commitToPaint.length} writes`,
    });
    await info.attach("commit-to-paint.json", {
      body: JSON.stringify(summary, null, 2),
      contentType: "application/json",
    });

    expect(missed, "every write should paint").toBe(0);
    expect(commitToPaint.length).toBe(WRITES);
    expect(summary.commitToPaintMs.p95).toBeLessThan(BUDGET_MS);
  } finally {
    await server.stop();
  }
});
