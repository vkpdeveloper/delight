// Opening the editor on the perf dataset and moving its camera.

import type { Page } from "@playwright/test";
import { editorPath } from "../../../e2e/support/editor";
import type { DelightServer } from "../../../e2e/support/server";
import { PROJECT } from "../dataset";
import { describeScene, type SceneStats, sceneStats } from "./measure";
import { type DriveOptions, drive, SOCKET_METER } from "./probes";

export interface OpenOptions {
  pageId: string;
  artboardId?: string;
  /** More scripts to install before the editor loads. */
  initScripts?: string[];
}

/** Opens the editor with the socket meter installed; returns when the canvas is on the page. */
export async function openEditor(
  page: Page,
  server: DelightServer,
  options: OpenOptions,
): Promise<void> {
  await page.addInitScript(SOCKET_METER);
  for (const script of options.initScripts ?? []) {
    await page.addInitScript(script);
  }
  await page.goto(
    server.baseUrl +
      editorPath(PROJECT, {
        pageId: options.pageId,
        artboardId: options.artboardId,
      }),
  );
  await page.locator(".dl-canvas .dl-world").waitFor({ timeout: 120_000 });
}

/** Waits until the camera has stopped moving for `quietMs`. */
export async function settle(page: Page, quietMs = 400): Promise<void> {
  await page.waitForFunction(
    (quiet) => {
      const world = document.querySelector<HTMLElement>(".dl-world");
      if (!world) return false;
      const w = window as unknown as {
        __perfSettle?: { transform: string; since: number };
      };
      const now = performance.now();
      const transform = world.style.transform;
      if (!w.__perfSettle || w.__perfSettle.transform !== transform) {
        w.__perfSettle = { transform, since: now };
        return false;
      }
      return now - w.__perfSettle.since >= quiet;
    },
    quietMs,
    { polling: 50, timeout: 30_000 },
  );
  await page.evaluate(() => {
    (window as unknown as { __perfSettle?: unknown }).__perfSettle = undefined;
  });
}

/** Lets the canvas finish drawing what came into view. */
export async function idle(page: Page, ms = 1_500): Promise<void> {
  await settle(page);
  await page.waitForTimeout(ms);
}

/** Puts the pointer and keyboard focus on the canvas, selecting nothing. */
export async function focusCanvas(page: Page): Promise<void> {
  const root = page.locator(".dl-canvas");
  await root.focus();
  const box = await root.boundingBox();
  if (box) {
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  }
}

/**
 * Presses a camera shortcut on the canvas and waits for the camera to
 * settle: `Shift+Digit1` fits the page, `Shift+Digit2` the selection,
 * `Shift+Digit0` is actual size, `-` and `+` step the zoom.
 */
export async function cameraKey(page: Page, ...keys: string[]): Promise<void> {
  await focusCanvas(page);
  for (const key of keys) {
    await page.keyboard.press(key);
    await settle(page);
  }
}

/**
 * One measured scene: a warm-up of the same motion (so what it brings into
 * view is mounted, as it is for a person who keeps moving), then the
 * measured run with the frame probe alongside.
 */
export async function scene(
  page: Page,
  name: string,
  description: string,
  options: DriveOptions,
  warmupMs = 1_500,
): Promise<SceneStats> {
  if (warmupMs > 0) {
    await drive(page, { ...options, durationMs: warmupMs, useProbe: false });
  }
  const result = await drive(page, { ...options, useProbe: true });
  const stats = sceneStats(name, description, result);
  process.stdout.write(`[perf] ${describeScene(stats)}\n`);
  return stats;
}
