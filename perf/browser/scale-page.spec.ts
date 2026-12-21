// The 100,000-node page: how soon it answers input while it loads, what it
// mounts, the tab's memory, and pan and zoom at 60 fps (median frame time
// at most 16.7 ms) at the page overview, 50% and 100%.

import { expect, test } from "@playwright/test";
import { DelightServer } from "../../e2e/support/server";
import {
  SCALE_PAGE,
  SCALE_PAGE_NODES,
  SCREENS,
  screenArtboard,
} from "./dataset";
import {
  cameraKey,
  idle,
  openEditor,
  saveFailure,
  scene,
} from "./support/editor";
import {
  browserInfo,
  FRAME_BUDGET_MS,
  percentile,
  round,
  type SceneStats,
  saveResult,
  tabMemory,
  traced,
} from "./support/measure";
import {
  currentZoom,
  drive,
  idleFrameMs,
  LOAD_PROBE,
  mounted,
} from "./support/probes";

/** A screen near the middle of the grid, which the link selects. */
const MIDDLE = screenArtboard(97);

test("the 100,000-node page pans and zooms at 60 fps", async ({
  page,
  browser,
}, info) => {
  const server = await DelightServer.start();
  try {
    const allLoadedAt = await openEditor(
      page,
      server,
      {
        pageId: SCALE_PAGE,
        artboardId: MIDDLE,
        artboards: SCREENS + 1,
        initScripts: [LOAD_PROBE],
      },
      "scale-page",
    );
    const probe = await page.evaluate(() => {
      const load = window.__perfLoad;
      if (!load) return null;
      load.stop();
      return {
        canvasAt: load.canvasAt,
        firstArtboardAt: load.firstArtboardAt,
        firstAnswerAt: load.firstAnswerAt,
        latencies: [...load.latencies],
        sent: load.sent,
      };
    });
    const firstSnapshotAt = await page.evaluate(() =>
      Math.min(...window.__perfSocket.snapshots.map((s) => s.at)),
    );
    const load = {
      /** Milliseconds from navigation start. */
      canvasOnPageMs: round(probe?.canvasAt ?? Number.NaN, 0),
      firstArtboardSnapshotMs: round(firstSnapshotAt, 0),
      firstArtboardDrawnMs: round(probe?.firstArtboardAt ?? Number.NaN, 0),
      allArtboardsLoadedMs: round(allLoadedAt, 0),
      /** From the canvas appearing to the camera first moving for a wheel. */
      initialInteractionDelayMs:
        probe?.firstAnswerAt != null && probe.canvasAt != null
          ? round(probe.firstAnswerAt - probe.canvasAt, 0)
          : null,
      inputWhileLoading: {
        sent: probe?.sent ?? 0,
        answered: probe?.latencies.length ?? 0,
        p50Ms: round(percentile(probe?.latencies ?? [], 0.5)),
        p95Ms: round(percentile(probe?.latencies ?? [], 0.95)),
        maxMs: round(percentile(probe?.latencies ?? [], 1)),
      },
    };
    process.stdout.write(`[perf] load ${JSON.stringify(load)}\n`);

    const frameMs = await idleFrameMs(page);
    await saveResult(
      info,
      "browser",
      await browserInfo(browser, page, frameMs),
    );

    // The whole page.
    await cameraKey(page, "Shift+Digit1");
    await idle(page, 2_000);
    const fitZoom = await currentZoom(page);
    const mountedAtFit = await mounted(page);
    const memoryAfterLoad = await tabMemory(browser, page, true);

    const scenes: SceneStats[] = [];
    scenes.push(
      await scene(page, "scale-overview-pan", "Whole page in view, panning", {
        kind: "pan",
        durationMs: 5_000,
        dx: 15,
        dy: 6,
        reverseEveryMs: 1_500,
      }),
    );
    scenes.push(
      await scene(
        page,
        "scale-zoom-sweep",
        "Pinch zoom from the whole page to 100% and back",
        {
          kind: "zoom",
          durationMs: 6_000,
          step: 2.5,
          minZoom: fitZoom,
          maxZoom: 1,
        },
      ),
    );

    // 50%, on the middle screen the link selected.
    await cameraKey(page, "Shift+Digit2", "Shift+Digit0", "-", "-");
    await idle(page);
    const zoom50 = await currentZoom(page);
    const mountedAt50 = await mounted(page);
    scenes.push(
      await scene(
        page,
        "scale-pan-50",
        `Panning at ${Math.round(zoom50 * 100)}%`,
        {
          kind: "pan",
          durationMs: 5_000,
          dx: 20,
          dy: 0,
          reverseEveryMs: 2_000,
        },
      ),
    );

    // 100%.
    await cameraKey(page, "Shift+Digit2", "Shift+Digit0");
    await idle(page);
    const zoom100 = await currentZoom(page);
    const mountedAt100 = await mounted(page);
    scenes.push(
      await scene(
        page,
        "scale-pan-100",
        `Panning at ${Math.round(zoom100 * 100)}%`,
        {
          kind: "pan",
          durationMs: 5_000,
          dx: 12,
          dy: 8,
          reverseEveryMs: 2_000,
        },
      ),
    );
    const { file: trace } = await traced(browser, page, "scale-pan-100", () =>
      drive(page, {
        kind: "pan",
        durationMs: 3_000,
        dx: 12,
        dy: 8,
        reverseEveryMs: 1_500,
      }),
    );
    await cameraKey(page, "Shift+Digit1");
    await idle(page);
    const { file: zoomTrace } = await traced(
      browser,
      page,
      "scale-zoom-sweep",
      () =>
        drive(page, {
          kind: "zoom",
          durationMs: 4_000,
          step: 2.5,
          minZoom: fitZoom,
          maxZoom: 1,
        }),
    );
    const memoryAfterScenes = await tabMemory(browser, page, true);

    await saveResult(info, "scale-page", {
      page: SCALE_PAGE,
      nodes: SCALE_PAGE_NODES,
      artboards: SCREENS + 1,
      load,
      zoom: {
        fit: round(fitZoom, 4),
        half: round(zoom50, 4),
        full: round(zoom100, 4),
      },
      mounted: { fit: mountedAtFit, half: mountedAt50, full: mountedAt100 },
      memory: { afterLoad: memoryAfterLoad, afterScenes: memoryAfterScenes },
      scenes,
      traces: [trace, zoomTrace],
    });

    for (const stats of scenes) {
      expect
        .soft(stats.medianFrameMs, `${stats.scene} median frame time (ms)`)
        .toBeLessThanOrEqual(FRAME_BUDGET_MS);
    }
    expect(
      load.initialInteractionDelayMs,
      "the canvas answered input while loading",
    ).not.toBeNull();
  } catch (error) {
    await saveFailure(page, server, "scale-page", info, error);
    throw error;
  } finally {
    await saveFailure(page, server, "scale-page", info);
    await server.stop();
  }
});
