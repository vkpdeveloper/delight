// Node-side measuring: frame statistics, tab memory, Chrome traces and the
// result files the summary is built from.

import { execFileSync } from "node:child_process";
import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import type { Browser, Page, TestInfo } from "@playwright/test";
import type { DriveResult } from "./probes";

/** One 60 Hz frame. The target is a median frame time at most this. */
export const FRAME_BUDGET_MS = 16.7;
const SIXTY_HZ_MS = 1000 / 60;

export function percentile(values: readonly number[], share: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(share * sorted.length) - 1),
  );
  return sorted[index] ?? Number.NaN;
}

export function round(value: number, places = 2): number {
  if (!Number.isFinite(value)) return value;
  const scale = 10 ** places;
  return Math.round(value * scale) / scale;
}

export interface SceneStats {
  scene: string;
  description: string;
  durationMs: number;
  frames: number;
  medianFrameMs: number;
  p95FrameMs: number;
  p99FrameMs: number;
  longestFrameMs: number;
  /** Frames a 60 Hz display would have shown that the page missed. */
  dropped60: number;
  dropped60Ratio: number;
  /** The same from W1-11's frame probe, which runs alongside. */
  probe: DriveResult["probe"];
  inputToFrameP50Ms: number;
  inputToFrameP95Ms: number;
  inputToFrameMaxMs: number;
  longFrames: number;
  longFrameBlockingMs: number;
  zoom: { start: number; end: number; min: number; max: number };
  /** Median frame time at most 16.7 ms. */
  meets60: boolean;
}

export function sceneStats(
  scene: string,
  description: string,
  result: DriveResult,
): SceneStats {
  const { gaps } = result;
  let dropped = 0;
  for (const gap of gaps) {
    dropped += Math.max(0, Math.round(gap / SIXTY_HZ_MS) - 1);
  }
  const median = percentile(gaps, 0.5);
  return {
    scene,
    description,
    durationMs: round(
      gaps.reduce((sum, gap) => sum + gap, 0),
      0,
    ),
    frames: gaps.length,
    medianFrameMs: round(median, 1),
    p95FrameMs: round(percentile(gaps, 0.95)),
    p99FrameMs: round(percentile(gaps, 0.99)),
    longestFrameMs: round(percentile(gaps, 1)),
    dropped60: dropped,
    dropped60Ratio: round(dropped / Math.max(1, gaps.length + dropped), 4),
    probe: result.probe,
    inputToFrameP50Ms: round(percentile(result.inputToFrame, 0.5)),
    inputToFrameP95Ms: round(percentile(result.inputToFrame, 0.95)),
    inputToFrameMaxMs: round(percentile(result.inputToFrame, 1)),
    longFrames: result.longFrames.length,
    longFrameBlockingMs: round(
      result.longFrames.reduce((sum, frame) => sum + frame.blocking, 0),
      0,
    ),
    zoom: {
      start: round(result.zoomStart, 4),
      end: round(result.zoomEnd, 4),
      min: round(result.zoomMin, 4),
      max: round(result.zoomMax, 4),
    },
    // Judged on the median as reported, to 0.1 ms: a 60 Hz display shows a
    // frame every 16.67 ms, so a steady 60 fps median reads 16.7.
    meets60: Number.isFinite(median) && round(median, 1) <= FRAME_BUDGET_MS,
  };
}

export function describeScene(stats: SceneStats): string {
  return `${stats.scene}: median ${stats.medianFrameMs} ms, p95 ${stats.p95FrameMs} ms, ${(
    stats.dropped60Ratio * 100
  ).toFixed(
    2,
  )}% dropped at 60 Hz, input to frame p95 ${stats.inputToFrameP95Ms} ms`;
}

// ---- memory

export interface TabMemory {
  jsHeapUsedMiB: number;
  jsHeapTotalMiB: number;
  domNodes: number;
  documents: number;
  jsEventListeners: number;
  /** Resident memory of the browser's renderer processes. */
  rendererRssMiB: number | null;
  gpuRssMiB: number | null;
  /** Whether a garbage collection ran first. */
  afterGc: boolean;
}

function rssMiB(pid: number): number | null {
  try {
    const out = execFileSync("ps", ["-o", "rss=", "-p", String(pid)], {
      encoding: "utf8",
    }).trim();
    const kib = Number(out);
    return Number.isFinite(kib) && out !== "" ? kib / 1024 : null;
  } catch {
    return null;
  }
}

/** The tab's memory, after a garbage collection when `gc` is set. */
export async function tabMemory(
  browser: Browser,
  page: Page,
  gc: boolean,
): Promise<TabMemory> {
  const session = await page.context().newCDPSession(page);
  try {
    if (gc) {
      await session.send("HeapProfiler.enable");
      await session.send("HeapProfiler.collectGarbage");
      await session.send("HeapProfiler.collectGarbage");
    }
    await session.send("Performance.enable");
    const { metrics } = (await session.send("Performance.getMetrics")) as {
      metrics: { name: string; value: number }[];
    };
    const metric = (name: string) =>
      metrics.find((entry) => entry.name === name)?.value ?? Number.NaN;
    const counters = (await session.send("Memory.getDOMCounters")) as {
      documents: number;
      nodes: number;
      jsEventListeners: number;
    };
    let rendererRss: number | null = null;
    let gpuRss: number | null = null;
    try {
      const browserSession = await browser.newBrowserCDPSession();
      const info = (await browserSession.send("SystemInfo.getProcessInfo")) as {
        processInfo: { type: string; id: number }[];
      };
      await browserSession.detach();
      for (const process of info.processInfo) {
        const rss = rssMiB(process.id);
        if (rss === null) continue;
        if (process.type === "renderer") rendererRss = (rendererRss ?? 0) + rss;
        if (process.type === "GPU") gpuRss = (gpuRss ?? 0) + rss;
      }
    } catch {
      // Process details are a bonus; the heap numbers still stand.
    }
    return {
      jsHeapUsedMiB: round(metric("JSHeapUsedSize") / 1024 / 1024, 1),
      jsHeapTotalMiB: round(metric("JSHeapTotalSize") / 1024 / 1024, 1),
      domNodes: counters.nodes,
      documents: counters.documents,
      jsEventListeners: counters.jsEventListeners,
      rendererRssMiB: rendererRss === null ? null : round(rendererRss, 1),
      gpuRssMiB: gpuRss === null ? null : round(gpuRss, 1),
      afterGc: gc,
    };
  } finally {
    await session.detach();
  }
}

// ---- results and traces

export function resultsDir(): string {
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: set by global setup
  const dir = process.env.PERF_RESULTS_DIR;
  if (!dir)
    throw new Error("PERF_RESULTS_DIR is not set; run with -c perf/browser.");
  mkdirSync(dir, { recursive: true });
  return dir;
}

/** Writes `<name>.json` for the summary and attaches it to the test. */
export async function saveResult(
  info: TestInfo,
  name: string,
  data: unknown,
): Promise<void> {
  const body = `${JSON.stringify(data, null, 2)}\n`;
  writeFileSync(join(resultsDir(), `${name}.json`), body);
  await info.attach(`${name}.json`, { body, contentType: "application/json" });
}

/**
 * Records a Chrome performance trace of `run` and saves it gzipped as
 * `traces/<name>.json.gz`; the trace opens in Chrome's performance panel.
 */
export async function traced<T>(
  browser: Browser,
  page: Page,
  name: string,
  run: () => Promise<T>,
): Promise<{ value: T; file: string }> {
  const dir = join(resultsDir(), "traces");
  mkdirSync(dir, { recursive: true });
  await browser.startTracing(page, { screenshots: false });
  let value: T;
  try {
    value = await run();
  } finally {
    const buffer = await browser.stopTracing();
    writeFileSync(join(dir, `${name}.json.gz`), gzipSync(buffer));
  }
  return { value, file: `traces/${name}.json.gz` };
}

/** Bytes on disk of the project files in a projects folder. */
export function projectBytes(dir: string): { db: number; wal: number } {
  let db = 0;
  let wal = 0;
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.name.endsWith(".delight")) db += statSync(path).size;
      else if (entry.name.endsWith(".delight-wal")) wal += statSync(path).size;
    }
  };
  walk(dir);
  return { db, wal };
}

export interface BrowserInfo {
  version: string;
  userAgent: string;
  headless: boolean;
  devicePixelRatio: number;
  viewport: { width: number; height: number };
  idleFrameMs: number;
}

export async function browserInfo(
  browser: Browser,
  page: Page,
  idleFrameMs: number,
): Promise<BrowserInfo> {
  const details = await page.evaluate(() => ({
    userAgent: navigator.userAgent,
    devicePixelRatio: window.devicePixelRatio,
    viewport: { width: window.innerWidth, height: window.innerHeight },
  }));
  return {
    version: browser.version(),
    userAgent: details.userAgent,
    headless: details.userAgent.includes("Headless"),
    devicePixelRatio: details.devicePixelRatio,
    viewport: details.viewport,
    idleFrameMs: round(idleFrameMs),
  };
}
