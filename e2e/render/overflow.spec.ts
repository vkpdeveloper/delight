// At 390 px a long invoice number on one line overflows Billing, and the
// finding names its layer; once the number may wrap, the rerun is clean.
// Runs once with the runtime's headless Chromium (when DELIGHT_CHROMIUM is
// set) and once with an open editor doing the drawing.

import { expect, test } from "@playwright/test";
import { Agent, str } from "../support/mcp";
import {
  addInvoiceNumber,
  billing,
  chromiumPath,
  inspect,
  openViewer,
  type RenderResult,
  startServer,
} from "./support";

function only(renders: RenderResult[]): RenderResult {
  expect(renders).toHaveLength(1);
  const [render] = renders;
  if (!render) throw new Error("no render came back");
  return render;
}

for (const renderer of ["headless", "viewer"] as const) {
  test(`a long invoice number overflows at 390 px and wrapping clears it (${renderer})`, async ({
    page,
  }) => {
    test.skip(
      renderer === "headless" && chromiumPath() === undefined,
      "DELIGHT_CHROMIUM isn't set",
    );
    const server = await startServer({ chromium: renderer === "headless" });
    try {
      const agent = await Agent.pair(server, "Render Checker");
      const projectId = await agent.firstProjectId();
      const context = await agent.context(projectId);
      const generation = context.project.generation;
      const board = await billing(agent, projectId, context);
      if (renderer === "viewer") {
        await openViewer(page, server, projectId, board);
      }

      const added = await addInvoiceNumber(
        agent,
        projectId,
        generation,
        board,
        "nowrap",
      );
      const checks = added.result.checks as { visual: { status: string } };
      // A renderer is there, so the visual check runs after the write.
      expect(checks.visual.status).toBe("pending");

      const args = {
        projectId,
        artboardId: board.artboardId,
        widths: [390],
        checks: ["layout", "overflow"],
      };
      const before = await inspect(agent, args);
      expect(before.revision).toBe(added.revision);
      const overflowing = only(before.renders);
      expect(overflowing.width).toBe(390);
      expect(overflowing.result.status).toBe("failed");
      const overflow = overflowing.issues.filter(
        (issue) => issue.rule === "overflow",
      );
      expect(overflow.map((issue) => issue.nodeId)).toEqual([added.nodeId]);
      expect(overflow[0]?.conditions?.width).toBe(390);
      expect(
        overflowing.layout.find((box) => box.nodeId === added.nodeId)
          ?.overflows,
      ).toBe(true);

      const fixed = await agent.write(
        projectId,
        { generation, artboards: { [board.artboardId]: added.revision } },
        [
          {
            op: "patchNode",
            nodeId: added.nodeId,
            set: { textWrap: str("wrap") },
            unset: [],
          },
        ],
        "Let the invoice number wrap",
      );
      const after = await inspect(agent, args);
      expect(after.revision).toBe(fixed.artboards[board.artboardId]);
      const wrapped = only(after.renders);
      expect(
        wrapped.issues.filter((issue) => issue.rule === "overflow"),
      ).toEqual([]);
      expect(
        wrapped.layout.find((box) => box.nodeId === added.nodeId)?.overflows,
      ).toBe(false);
      expect(wrapped.result.status).toBe("passed");
    } finally {
      await server.stop();
    }
  });
}
