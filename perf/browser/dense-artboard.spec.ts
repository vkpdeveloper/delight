// The dense artboard: 10,000 layers packed into one 1440 x 1900 artboard
// on the 100,000-node page. Pan and zoom hold 60 fps (median frame time at
// most 16.7 ms) with the whole artboard in view and at 100%.

import { expect, test } from "@playwright/test";
import { DelightServer } from "../../e2e/support/server";
import { DENSE_ARTBOARD, DENSE_NODES, SCALE_PAGE, SCREENS } from "./dataset";
import {
  cameraKey,
  idle,
  openEditor,
  saveFailure,
  scene,
} from "./support/editor";
import {
  FRAME_BUDGET_MS,
  round,
  type SceneStats,
  saveResult,
  tabMemory,
  traced,
} from "./support/measure";
import { currentZoom, drive, mounted } from "./support/probes";

test("the dense artboard pans and zooms at 60 fps", async ({
  page,
  browser,
}, info) => {
  const server = await DelightServer.start();
  try {
    await openEditor(
      page,
      server,
      {
        pageId: SCALE_PAGE,
        artboardId: DENSE_ARTBOARD,
        artboards: SCREENS + 1,
      },
      "dense-artboard",
    );

    // The whole dense artboard, which the link selected.
    await cameraKey(page, "Shift+Digit2");
    await idle(page, 2_000);
    const fitZoom = await currentZoom(page);
    const mountedAtFit = await mounted(page);
    const denseMounted = await page.evaluate(
      (id) =>
        document.querySelectorAll(`[data-artboard-id="${id}"] [data-node-id]`)
          .length,
      DENSE_ARTBOARD,
    );

    const scenes: SceneStats[] = [];
    scenes.push(
      await scene(
        page,
        "dense-fit-pan",
        "Whole dense artboard in view, panning",
        {
          kind: "pan",
          durationMs: 5_000,
          dx: 6,
          dy: 4,
          reverseEveryMs: 1_000,
        },
      ),
    );
    scenes.push(
      await scene(
        page,
        "dense-zoom-sweep",
        "Pinch zoom from the whole dense artboard to 200% and back",
        {
          kind: "zoom",
          durationMs: 6_000,
          step: 2.5,
          minZoom: fitZoom,
          maxZoom: 2,
        },
      ),
    );
    const { file: zoomTrace } = await traced(
      browser,
      page,
      "dense-zoom-sweep",
      () =>
        drive(page, {
          kind: "zoom",
          durationMs: 4_000,
          step: 2.5,
          minZoom: fitZoom,
          maxZoom: 2,
        }),
    );

    await cameraKey(page, "Shift+Digit2", "Shift+Digit0");
    await idle(page);
    const zoom100 = await currentZoom(page);
    const mountedAt100 = await mounted(page);
    scenes.push(
      await scene(
        page,
        "dense-pan-100",
        `Panning across the dense artboard at ${Math.round(zoom100 * 100)}%`,
        {
          kind: "pan",
          durationMs: 5_000,
          dx: 10,
          dy: 6,
          reverseEveryMs: 1_500,
        },
      ),
    );
    const { file: panTrace } = await traced(
      browser,
      page,
      "dense-pan-100",
      () =>
        drive(page, {
          kind: "pan",
          durationMs: 3_000,
          dx: 10,
          dy: 6,
          reverseEveryMs: 1_500,
        }),
    );
    const memory = await tabMemory(browser, page, true);

    await saveResult(info, "dense-artboard", {
      artboard: DENSE_ARTBOARD,
      nodes: DENSE_NODES,
      zoom: { fit: round(fitZoom, 4), full: round(zoom100, 4) },
      mounted: {
        fit: mountedAtFit,
        denseLayersAtFit: denseMounted,
        full: mountedAt100,
      },
      memory,
      scenes,
      traces: [zoomTrace, panTrace],
    });

    for (const stats of scenes) {
      expect
        .soft(stats.medianFrameMs, `${stats.scene} median frame time (ms)`)
        .toBeLessThanOrEqual(FRAME_BUDGET_MS);
    }
  } catch (error) {
    await saveFailure(page, server, "dense-artboard", info, error);
    throw error;
  } finally {
    await saveFailure(page, server, "dense-artboard", info);
    await server.stop();
  }
});
