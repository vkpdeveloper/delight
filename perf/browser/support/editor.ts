// Opening the editor on the perf dataset and moving its camera.

import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Page, TestInfo } from "@playwright/test";
import { editorPath } from "../../../e2e/support/editor";
import type { DelightServer } from "../../../e2e/support/server";
import { PROJECT } from "../dataset";
import {
  describeScene,
  resultsDir,
  type SceneStats,
  sceneStats,
} from "./measure";
import {
  type DriveOptions,
  drive,
  SOCKET_METER,
  waitForArtboards,
} from "./probes";

export interface OpenOptions {
  pageId: string;
  artboardId?: string;
  /** Wait until this many artboard snapshots have arrived. */
  artboards?: number;
  /** More scripts to install before the editor loads. */
  initScripts?: string[];
}

const consoleLines = new WeakMap<Page, string[]>();
/** Errors that already carry diagnostics, so they are not saved twice. */
const diagnosed = new WeakSet<object>();
let currentStep = "running the spec";

/** Names the step a spec is on, for the diagnostics if it fails there. */
export function step(label: string): void {
  currentStep = label;
}

/**
 * Saves diagnostics when a spec fails: with the error it threw, or, when it
 * finished with soft checks missed, with those checks. Call it from the
 * spec's `catch` (with the error) and `finally` (without), before the server
 * stops.
 */
export async function saveFailure(
  page: Page,
  server: DelightServer,
  name: string,
  info: TestInfo,
  error?: unknown,
): Promise<void> {
  if (error !== undefined) {
    if (typeof error === "object" && error !== null && diagnosed.has(error)) {
      return;
    }
    if (typeof error === "object" && error !== null) diagnosed.add(error);
    await diagnose(page, server, name, currentStep, error);
    return;
  }
  if (info.errors.length === 0) return;
  const missed = info.errors
    .map((e) => (e.message ?? String(e.value ?? "")).split("\n")[0])
    .join("; ");
  await diagnose(
    page,
    server,
    `${name}-checks`,
    "checks after the run",
    missed,
  );
}

function collectConsole(page: Page): void {
  if (consoleLines.has(page)) return;
  const lines: string[] = [];
  consoleLines.set(page, lines);
  const keep = (line: string) => {
    lines.push(line);
    if (lines.length > 200) lines.splice(0, lines.length - 200);
  };
  page.on("console", (message) => {
    if (message.type() === "error" || message.type() === "warning") {
      keep(`${message.type()}: ${message.text()}`);
    }
  });
  page.on("pageerror", (error) => keep(`page error: ${error.message}`));
  page.on("requestfailed", (request) =>
    keep(
      `request failed: ${request.url()} ${request.failure()?.errorText ?? ""}`,
    ),
  );
}

/**
 * Saves what the page and server looked like when a step failed, to
 * `diagnostics/<name>.json` in the results folder, and returns a short
 * description for the error.
 */
export async function diagnose(
  page: Page,
  server: DelightServer,
  name: string,
  step: string,
  error: unknown,
): Promise<string> {
  const state = await page
    .evaluate(() => {
      const canvas = document.querySelector<HTMLElement>(".dl-canvas");
      const rect = canvas?.getBoundingClientRect();
      const meter = window.__perfSocket;
      return {
        url: location.href,
        bodyText: (document.body?.textContent ?? "").slice(0, 600),
        canvas: canvas
          ? { width: rect?.width ?? 0, height: rect?.height ?? 0 }
          : null,
        world: document.querySelector(".dl-world") !== null,
        artboardsMounted: document.querySelectorAll(
          ".dl-world [data-artboard-id]",
        ).length,
        nodesMounted: document.querySelectorAll(".dl-world [data-node-id]")
          .length,
        socket: meter
          ? {
              messages: meter.messages,
              bytes: meter.bytes,
              patches: meter.patches,
              artboardSnapshots: meter.snapshots.length,
              firstSnapshots: meter.snapshots.slice(0, 5).map((s) => s.id),
            }
          : null,
      };
    })
    .catch((reason: unknown) => ({ unreadable: String(reason) }));
  const serverLog = server.output();
  const report = {
    step,
    error: error instanceof Error ? error.message : String(error),
    state,
    console: consoleLines.get(page) ?? [],
    serverLogTail: serverLog.slice(-6_000),
  };
  try {
    const dir = join(resultsDir(), "diagnostics");
    mkdirSync(dir, { recursive: true });
    writeFileSync(
      join(dir, `${name}.json`),
      `${JSON.stringify(report, null, 2)}\n`,
    );
  } catch {
    // The error below still carries the essentials.
  }
  return [
    `${step} failed: ${report.error.split("\n")[0]}`,
    `page: ${JSON.stringify(state)}`,
    `console (last 10): ${report.console.slice(-10).join(" | ") || "none"}`,
    `server log (tail): ${serverLog.slice(-1_500) || "empty"}`,
  ].join("\n");
}

/**
 * Opens the editor with the socket meter installed. Returns when the canvas
 * is on the page and, with `artboards`, when that many artboard snapshots
 * have arrived (the time of the last, in page milliseconds); a failure saves
 * diagnostics first.
 */
export async function openEditor(
  page: Page,
  server: DelightServer,
  options: OpenOptions,
  name = "open",
): Promise<number> {
  collectConsole(page);
  await page.addInitScript(SOCKET_METER);
  for (const script of options.initScripts ?? []) {
    await page.addInitScript(script);
  }
  currentStep = "running the spec";
  let step = "loading the editor";
  try {
    await page.goto(
      server.baseUrl +
        editorPath(PROJECT, {
          pageId: options.pageId,
          artboardId: options.artboardId,
        }),
    );
    step = "waiting for the canvas";
    // The world layer is a 0 x 0 transformed container, never "visible".
    await page.locator(".dl-canvas").waitFor({ timeout: 120_000 });
    await page.locator(".dl-canvas .dl-world").waitFor({
      state: "attached",
      timeout: 30_000,
    });
    if (options.artboards === undefined) return 0;
    step = `waiting for ${options.artboards} artboard snapshots`;
    return await waitForArtboards(page, options.artboards);
  } catch (error) {
    const failure = new Error(await diagnose(page, server, name, step, error));
    diagnosed.add(failure);
    throw failure;
  }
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
