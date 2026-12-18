// Renders of Billing at 390 and 1440 px, in Light and in Dark, each come
// back with their own width and modes, and the runtime records the
// conditions each was drawn under: revision, viewport, fonts, modes and
// state. Uses headless Chromium when DELIGHT_CHROMIUM is set (and then also
// checks the screenshots), else an open editor.

import { expect, test } from "@playwright/test";
import { Agent } from "../support/mcp";
import {
  billing,
  chromiumPath,
  inspect,
  lightAndDark,
  openViewer,
  records,
  startServer,
} from "./support";

/** A PNG's width and height, from its header. */
function pngSize(bytes: Uint8Array): { width: number; height: number } {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}

test("renders at 390 and 1440 px in Light and Dark record their conditions", async ({
  page,
}) => {
  const headless = chromiumPath() !== undefined;
  const server = await startServer({ chromium: headless });
  try {
    const agent = await Agent.pair(server, "Render Checker");
    const projectId = await agent.firstProjectId();
    const context = await agent.context(projectId);
    const board = await billing(agent, projectId, context);
    if (!headless) await openViewer(page, server, projectId, board);
    const { collectionId, light, dark } = lightAndDark(context);

    const out = await inspect(agent, {
      projectId,
      artboardId: board.artboardId,
      widths: [390, 1440],
      modes: [{ [collectionId]: light }, { [collectionId]: dark }],
      checks: headless
        ? ["screenshot", "layout", "overflow", "contrast"]
        : ["layout", "overflow", "contrast"],
    });
    const asked = out.renders.map(
      (render) => `${render.width} ${render.modes[collectionId]}`,
    );
    expect(asked.sort()).toEqual(
      [`390 ${light}`, `390 ${dark}`, `1440 ${light}`, `1440 ${dark}`].sort(),
    );
    for (const render of out.renders) {
      expect(["passed", "failed"]).toContain(render.result.status);
      expect(render.layout.length).toBeGreaterThan(0);
    }

    if (headless) {
      const shots = new Map<string, Uint8Array>();
      for (const render of out.renders) {
        expect(render.screenshotUrl).toBeTruthy();
        const reply = await fetch(String(render.screenshotUrl));
        expect(reply.headers.get("content-type")).toBe("image/png");
        const png = new Uint8Array(await reply.arrayBuffer());
        expect(pngSize(png).width).toBe(render.width);
        shots.set(`${render.width} ${render.modes[collectionId]}`, png);
      }
      // Light and Dark really were drawn differently.
      expect(
        Buffer.from(shots.get(`390 ${light}`) ?? []).equals(
          Buffer.from(shots.get(`390 ${dark}`) ?? []),
        ),
      ).toBe(false);
    }

    const recorded = (
      await records(server, projectId, board.artboardId)
    ).filter((record) => record.revision === out.revision);
    expect(recorded).toHaveLength(4);
    const conditions = recorded.map(
      (record) => `${record.width} ${record.modes[collectionId]}`,
    );
    expect(conditions.sort()).toEqual(asked.sort());
    for (const record of recorded) {
      expect(record.renderer).toBe(headless ? "headless" : "viewer");
      expect(record.viewport?.width).toBe(record.width);
      expect(record.fontSet.length).toBeGreaterThan(0);
      expect(record.state).toBeUndefined();
    }
  } finally {
    await server.stop();
  }
});
