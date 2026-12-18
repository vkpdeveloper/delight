// One huge artboard (1440 x 24,000, 20,001 layers) must not make the canvas
// unusable: clicking a layer selects it promptly and panning keeps
// answering. Frame times are reported against 60 fps as well.
//
// "Responds" here means the web's usual bars: a selection shows within
// 200 ms of the click (a good interaction to next paint), and the camera
// shows a pan within 100 ms of the wheel event at the 95th percentile.

import { expect, type Page, test } from "@playwright/test";
import { DelightServer } from "../../e2e/support/server";
import { HUGE_ARTBOARD, HUGE_NODES, HUGE_PAGE } from "./dataset";
import {
  cameraKey,
  focusCanvas,
  idle,
  openEditor,
  saveFailure,
  scene,
  step,
} from "./support/editor";
import {
  FRAME_BUDGET_MS,
  percentile,
  round,
  type SceneStats,
  saveResult,
  tabMemory,
  traced,
} from "./support/measure";
import { currentZoom, drive, mounted } from "./support/probes";

const SELECT_BUDGET_MS = 200;
const PAN_ANSWER_BUDGET_MS = 100;
const CLICKS = 12;

interface Target {
  id: string;
  name: string;
  x: number;
  y: number;
}

interface Selected {
  id: string;
  /** Pointer down to the live region naming the layer. */
  announcedMs: number | null;
  /** Pointer down to the first frame after that: the frame that shows it. */
  shownMs: number | null;
  /** Pointer down to the layers panel marking the row selected. */
  panelMs: number | null;
}

/** Cells fully inside the middle of the canvas, spread out. */
async function visibleCells(page: Page, count: number): Promise<Target[]> {
  const cells = await page.evaluate(() => {
    const root = document.querySelector(".dl-canvas");
    if (!root) return [];
    const area = root.getBoundingClientRect();
    const inset = { x: area.width * 0.2, y: area.height * 0.2 };
    const found: { id: string; name: string; x: number; y: number }[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(
      ".dl-world [data-node-id]",
    )) {
      const id = el.dataset.nodeId ?? "";
      const match = /^n_h(\d{3})cell(\d{2})$/.exec(id);
      if (!match) continue;
      const r = el.getBoundingClientRect();
      if (r.width < 6 || r.height < 6) continue;
      if (
        r.left < area.left + inset.x ||
        r.right > area.right - inset.x ||
        r.top < area.top + inset.y ||
        r.bottom > area.bottom - inset.y
      ) {
        continue;
      }
      found.push({
        id,
        name: `Cell ${Number(match[1])}-${Number(match[2])}`,
        x: r.left + r.width / 2,
        y: r.top + r.height / 2,
      });
    }
    return found;
  });
  if (cells.length === 0) return [];
  const stride = Math.max(1, Math.floor(cells.length / count));
  const picked: Target[] = [];
  for (let i = 0; i < cells.length && picked.length < count; i += stride) {
    const cell = cells[i];
    if (cell) picked.push(cell);
  }
  return picked;
}

/** Clicks a layer with the deep-select modifier and times what follows. */
async function selectTimed(page: Page, target: Target): Promise<Selected> {
  await page.evaluate((t) => {
    const state = {
      downAt: null as number | null,
      announcedAt: null as number | null,
      shownAt: null as number | null,
      panelAt: null as number | null,
      done: false,
    };
    (window as unknown as { __perfSelect: typeof state }).__perfSelect = state;
    window.addEventListener(
      "pointerdown",
      (event) => {
        if (state.downAt === null) state.downAt = event.timeStamp;
      },
      { capture: true, once: true },
    );
    const live = document.querySelector(".dl-canvas [aria-live]");
    const started = performance.now();
    const check = (t2: number) => {
      if (state.announcedAt === null && live?.textContent?.includes(t.name)) {
        state.announcedAt = performance.now();
        requestAnimationFrame((frame) => {
          state.shownAt = frame;
        });
      }
      if (
        state.panelAt === null &&
        document.querySelector(
          `[role="tree"] [data-layer-id="${t.id}"][aria-selected="true"]`,
        )
      ) {
        state.panelAt = t2;
      }
      const waited = performance.now() - started;
      if (
        (state.shownAt !== null && state.panelAt !== null) ||
        waited > 5_000
      ) {
        state.done = true;
        return;
      }
      requestAnimationFrame(check);
    };
    requestAnimationFrame(check);
  }, target);
  const modifier = process.platform === "darwin" ? "Meta" : "Control";
  await page.keyboard.down(modifier);
  await page.mouse.click(target.x, target.y);
  await page.keyboard.up(modifier);
  await page.waitForFunction(
    () =>
      (window as unknown as { __perfSelect?: { done: boolean } }).__perfSelect
        ?.done === true,
    undefined,
    { timeout: 10_000, polling: 50 },
  );
  const state = await page.evaluate(
    () =>
      (
        window as unknown as {
          __perfSelect: {
            downAt: number | null;
            announcedAt: number | null;
            shownAt: number | null;
            panelAt: number | null;
          };
        }
      ).__perfSelect,
  );
  const since = (at: number | null) =>
    at !== null && state.downAt !== null ? round(at - state.downAt, 1) : null;
  return {
    id: target.id,
    announcedMs: since(state.announcedAt),
    shownMs: since(state.shownAt),
    panelMs: since(state.panelAt),
  };
}

/** The page point at the middle of the canvas, from the world transform. */
async function viewCenter(page: Page): Promise<{ x: number; y: number }> {
  return page.evaluate(() => {
    const root = document.querySelector(".dl-canvas");
    const world = document.querySelector<HTMLElement>(".dl-world");
    if (!root || !world) return { x: Number.NaN, y: Number.NaN };
    const area = root.getBoundingClientRect();
    const m = new DOMMatrixReadOnly(world.style.transform || "none");
    return {
      x: Math.round((area.width / 2 - m.e) / m.a),
      y: Math.round((area.height / 2 - m.f) / m.a),
    };
  });
}

/**
 * Waits until the huge artboard is mounted with at least `cells` cells in
 * the DOM, and returns how long that took, or null when it never did.
 */
async function waitForCells(
  page: Page,
  cells: number,
  timeoutMs: number,
): Promise<number | null> {
  const started = Date.now();
  try {
    await page.waitForFunction(
      ({ id, want }) => {
        const world = document.querySelector(".dl-world");
        if (!world?.querySelector(`[data-artboard-id="${id}"]`)) return false;
        let n = 0;
        for (const el of world.querySelectorAll("[data-node-id]")) {
          if (/^n_h\d{3}cell\d{2}$/.test(el.getAttribute("data-node-id") ?? ""))
            n++;
          if (n >= want) return true;
        }
        return false;
      },
      { id: HUGE_ARTBOARD, want: cells },
      { timeout: timeoutMs, polling: 100 },
    );
    return Date.now() - started;
  } catch {
    return null;
  }
}

test("one huge artboard keeps selection and pan responsive", async ({
  page,
  browser,
}, info) => {
  const server = await DelightServer.start();
  try {
    await openEditor(
      page,
      server,
      { pageId: HUGE_PAGE, artboardId: HUGE_ARTBOARD, artboards: 1 },
      "huge-artboard",
    );

    step("fitting the huge artboard");
    await cameraKey(page, "Shift+Digit2");
    await idle(page, 2_000);
    const fitZoom = await currentZoom(page);
    const mountedAtFit = await mounted(page);
    const scenes: SceneStats[] = [];
    // A small swing: at about 3% a screen pixel is some 30 page pixels, so a
    // longer pan would carry the artboard out of view.
    step("panning the whole artboard");
    scenes.push(
      await scene(
        page,
        "huge-overview-pan",
        "Whole huge artboard in view, panning",
        {
          kind: "pan",
          durationMs: 5_000,
          dx: 0,
          dy: 3,
          reverseEveryMs: 1_000,
        },
      ),
    );

    // Fit again so actual size lands on the middle of the artboard, then
    // wait for its layers to mount before measuring anything at 100%.
    step("zooming to 100% on the middle of the artboard");
    await cameraKey(page, "Shift+Digit2", "Shift+Digit0");
    const zoom100 = await currentZoom(page);
    const center = await viewCenter(page);
    const mountMs = await waitForCells(page, 50, 60_000);
    await idle(page, 2_000);
    const mountedAt100 = await mounted(page);
    const onArtboard =
      center.x >= 0 && center.x <= 1_440 && center.y >= 0 && center.y <= 24_000;
    process.stdout.write(
      `[perf] huge at ${round(zoom100 * 100, 1)}%: view center ${center.x}, ${center.y}; cells mounted ${mountMs === null ? "never (60 s)" : `after ${mountMs} ms`}; ${JSON.stringify(mountedAt100)}\n`,
    );
    if (mountMs === null) {
      // Keep what was measured, so the summary reports it next to the miss.
      await saveResult(info, "huge-artboard", {
        artboard: HUGE_ARTBOARD,
        nodes: HUGE_NODES,
        zoom: { fit: round(fitZoom, 4), full: round(zoom100, 4) },
        viewCenterAt100: center,
        mountAt100Ms: null,
        mounted: { fit: mountedAtFit, full: mountedAt100 },
        memory: null,
        selection: { clicks: 0, shown: 0, layersPanelMarked: 0, each: [] },
        budgets: {
          selectMs: SELECT_BUDGET_MS,
          panAnswerP95Ms: PAN_ANSWER_BUDGET_MS,
        },
        scenes,
        traces: [],
      });
      throw new Error(
        `The editor did not mount the huge artboard's layers within 60 s at ${round(
          zoom100 * 100,
          1,
        )}% with the view centered on page point ${center.x}, ${center.y} (${
          onArtboard ? "on" : "off"
        } the 1440 x 24,000 artboard); ${mountedAtFit.canvasNodes} layers at fit, ${mountedAt100.canvasNodes} now.`,
      );
    }

    step("scrolling through the rows at 100%");
    scenes.push(
      await scene(
        page,
        "huge-pan-100",
        `Scrolling through the rows at ${Math.round(zoom100 * 100)}%`,
        {
          kind: "pan",
          durationMs: 5_000,
          dx: 0,
          dy: 25,
          reverseEveryMs: 2_000,
        },
      ),
    );
    await idle(page);

    // Select cells one after another.
    step("selecting cells");
    await focusCanvas(page);
    const targets = await visibleCells(page, CLICKS);
    const selections: Selected[] = [];
    for (const target of targets) {
      selections.push(await selectTimed(page, target));
      await page.waitForTimeout(200);
    }
    const shown = selections
      .map((s) => s.shownMs)
      .filter((v): v is number => v !== null);
    const panel = selections
      .map((s) => s.panelMs)
      .filter((v): v is number => v !== null);
    const selection = {
      clicks: selections.length,
      shown: shown.length,
      shownP50Ms: round(percentile(shown, 0.5), 1),
      shownP95Ms: round(percentile(shown, 0.95), 1),
      shownMaxMs: round(percentile(shown, 1), 1),
      layersPanelMarked: panel.length,
      layersPanelP50Ms: round(percentile(panel, 0.5), 1),
      layersPanelP95Ms: round(percentile(panel, 0.95), 1),
      each: selections,
    };
    process.stdout.write(
      `[perf] huge selection ${JSON.stringify(selection)}\n`,
    );

    // Pan again with a layer selected.
    step("scrolling with a cell selected");
    scenes.push(
      await scene(
        page,
        "huge-pan-100-selected",
        "Scrolling through the rows with a layer selected",
        {
          kind: "pan",
          durationMs: 5_000,
          dx: 0,
          dy: 25,
          reverseEveryMs: 2_000,
        },
      ),
    );
    const { file: trace } = await traced(browser, page, "huge-pan-100", () =>
      drive(page, {
        kind: "pan",
        durationMs: 3_000,
        dx: 0,
        dy: 25,
        reverseEveryMs: 1_500,
      }),
    );
    const memory = await tabMemory(browser, page, true);

    await saveResult(info, "huge-artboard", {
      artboard: HUGE_ARTBOARD,
      nodes: HUGE_NODES,
      zoom: { fit: round(fitZoom, 4), full: round(zoom100, 4) },
      viewCenterAt100: center,
      mountAt100Ms: mountMs,
      mounted: { fit: mountedAtFit, full: mountedAt100 },
      memory,
      selection,
      budgets: {
        selectMs: SELECT_BUDGET_MS,
        panAnswerP95Ms: PAN_ANSWER_BUDGET_MS,
      },
      scenes,
      traces: [trace],
    });

    expect(targets.length, "cells in view to click").toBeGreaterThan(0);
    expect
      .soft(shown.length, "every click showed a selection")
      .toBe(selections.length);
    expect
      .soft(selection.shownP95Ms, "selection shown, p95 (ms)")
      .toBeLessThanOrEqual(SELECT_BUDGET_MS);
    for (const stats of scenes) {
      if (stats.scene === "huge-overview-pan") continue;
      expect
        .soft(
          stats.inputToFrameP95Ms,
          `${stats.scene} wheel to frame, p95 (ms)`,
        )
        .toBeLessThanOrEqual(PAN_ANSWER_BUDGET_MS);
    }
    // Reported against 60 fps; the acceptance for this artboard is
    // responsiveness, so frame times are not asserted here.
    for (const stats of scenes) {
      if (stats.medianFrameMs > FRAME_BUDGET_MS) {
        process.stdout.write(
          `[perf] ${stats.scene} misses 60 fps: median ${stats.medianFrameMs} ms\n`,
        );
      }
    }
  } catch (error) {
    await saveFailure(page, server, "huge-artboard", info, error);
    throw error;
  } finally {
    await saveFailure(page, server, "huge-artboard", info);
    await server.stop();
  }
});
