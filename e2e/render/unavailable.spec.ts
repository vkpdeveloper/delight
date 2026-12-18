// With no editor open and headless Chromium off, nothing can draw Billing:
// inspect says so for every render, and a write's visual check is
// unavailable, never passed.

import { expect, test } from "@playwright/test";
import { Agent } from "../support/mcp";
import {
  addInvoiceNumber,
  billing,
  inspect,
  records,
  renderStatus,
  startServer,
} from "./support";

test("with no viewer and Chromium off, renders are unavailable", async () => {
  const server = await startServer({ chromium: false });
  try {
    const status = await renderStatus(server);
    expect(status.headless).toBe(false);
    expect(status.viewers).toBe(0);

    const agent = await Agent.pair(server, "Render Checker");
    const projectId = await agent.firstProjectId();
    const context = await agent.context(projectId);
    const board = await billing(agent, projectId, context);

    const added = await addInvoiceNumber(
      agent,
      projectId,
      context.project.generation,
      board,
      "nowrap",
    );
    const checks = added.result.checks as {
      visual: { status: string; reason?: string };
    };
    expect(checks.visual).toEqual({
      status: "unavailable",
      reason: "render_unavailable",
    });

    const out = await inspect(agent, {
      projectId,
      artboardId: board.artboardId,
      widths: [390, 1440],
    });
    expect(out.revision).toBe(added.revision);
    expect(out.renders.map((render) => render.width)).toEqual([390, 1440]);
    for (const render of out.renders) {
      expect(render.result).toEqual({
        status: "unavailable",
        reason: "render_unavailable",
      });
      expect(render.issues).toEqual([]);
      expect(render.screenshotUrl).toBeUndefined();
    }

    const recorded = await records(server, projectId, board.artboardId);
    expect(recorded.length).toBeGreaterThanOrEqual(2);
    for (const record of recorded) {
      expect(record.renderer).toBe("none");
      expect(record.result.status).toBe("unavailable");
    }
  } finally {
    await server.stop();
  }
});
