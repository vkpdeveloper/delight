import type { Camera, CanvasEngine, GeneratedPage, Rect } from "../src/index";
import { fakeAgentsArea, runFakeAgents } from "../src/index";

/**
 * The automatic benchmark: drives the camera through fixed paths on the
 * generated page and records every frame. Pan and zoom go through the same
 * engine calls the pointer handlers use.
 */

export interface PhaseResult {
  name: string;
  description: string;
  durationMs: number;
  frames: number;
  /** Time between frames, in ms. */
  p50: number;
  p95: number;
  p99: number;
  max: number;
  /** Share of frames slower than one 60 Hz frame (16.7 ms). */
  slowShare: number;
  /** Share of frames slower than two 60 Hz frames (33.3 ms). */
  jankShare: number;
  /** Script time the engine spent per frame, 95th percentile, in ms. */
  engineWorkP95: number;
  longTasks: number;
  longTaskMs: number;
  mountedArtboardsMax: number;
  mountedNodesMax: number;
  domNodesAtEnd: number;
  heapMBAtEnd: number | null;
  /** Whether the phase meets the 60 fps target (p95 within one frame). */
  meets60: boolean | null;
}

export interface BenchReport {
  version: 1;
  startedAt: string;
  userAgent: string;
  gpu: string | null;
  viewport: { width: number; height: number; dpr: number };
  crossOriginIsolated: boolean;
  page: { nodes: number; artboards: number; bounds: Rect };
  timings: {
    generateMs: number;
    storeMs: number;
    firstFrameMs: number;
    settledMs: number;
  };
  phases: PhaseResult[];
  memory: {
    heapMBAfterLoad: number | null;
    heapMBAfterTour: number | null;
    heapMBAfterRelease: number | null;
    /** Whole-page memory from the browser, when it can measure it. */
    userAgentMB: number | null;
    domNodesAfterLoad: number;
    domNodesAfterTour: number;
    domNodesAfterRelease: number;
    mountedArtboardsAfterRelease: number;
    previews: number;
    previewMB: number;
  };
  summary: {
    worstP95: number;
    phasesMeeting60: number;
    phasesMeasured: number;
  };
}

export interface BenchContext {
  engine: CanvasEngine;
  page: GeneratedPage;
  timings: { generateMs: number; storeMs: number; mountedAt: number };
  onPhase?: (name: string) => void;
  onAgents?: (agents: Parameters<CanvasEngine["setAgents"]>[0]) => void;
}

const FRAME_60 = 1000 / 60;

function now(): number {
  return performance.now();
}

function nextFrame(): Promise<number> {
  return new Promise((resolve) => requestAnimationFrame(resolve));
}

async function frames(count: number): Promise<void> {
  for (let i = 0; i < count; i++) await nextFrame();
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)));
  return sorted[i] ?? 0;
}

function round(value: number, digits = 2): number {
  const f = 10 ** digits;
  return Math.round(value * f) / f;
}

function heapMB(): number | null {
  const memory = (
    performance as Performance & { memory?: { usedJSHeapSize: number } }
  ).memory;
  return memory ? round(memory.usedJSHeapSize / 1048576, 1) : null;
}

function collectGarbage(): void {
  (globalThis as { gc?: () => void }).gc?.();
}

function domNodes(): number {
  return document.getElementsByTagName("*").length;
}

export function gpuInfo(): string | null {
  try {
    const canvas = document.createElement("canvas");
    const gl = canvas.getContext("webgl");
    if (!gl) return null;
    const ext = gl.getExtension("WEBGL_debug_renderer_info");
    const value = ext
      ? gl.getParameter(ext.UNMASKED_RENDERER_WEBGL)
      : gl.getParameter(gl.RENDERER);
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

async function userAgentMemoryMB(): Promise<number | null> {
  const measure = (
    performance as Performance & {
      measureUserAgentSpecificMemory?: () => Promise<{ bytes: number }>;
    }
  ).measureUserAgentSpecificMemory;
  if (!measure || !globalThis.crossOriginIsolated) return null;
  try {
    const result = await Promise.race([
      measure.call(performance),
      sleep(20_000).then(() => null),
    ]);
    return result ? round(result.bytes / 1048576, 1) : null;
  } catch {
    return null;
  }
}

/** Wait until nothing is mounting or animating, or the timeout passes. */
async function settle(engine: CanvasEngine, timeoutMs = 8000): Promise<number> {
  const start = now();
  let quiet = 0;
  while (now() - start < timeoutMs) {
    await nextFrame();
    quiet = engine.settled ? quiet + 1 : 0;
    if (quiet >= 3) break;
  }
  return now() - start;
}

function centered(
  engine: CanvasEngine,
  point: { x: number; y: number },
  zoom: number,
): Camera {
  const v = engine.viewport;
  return {
    zoom,
    x: v.width / 2 - point.x * zoom,
    y: v.height / 2 - point.y * zoom,
  };
}

function centerOf(r: Rect): { x: number; y: number } {
  return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
}

const ease = (t: number) => (t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2);

/**
 * Runs `step` once per frame for `durationMs` and records every frame
 * interval, the engine's own work and long tasks.
 */
async function phase(
  ctx: BenchContext,
  name: string,
  description: string,
  durationMs: number,
  step: (t: number) => void,
  options: { target60?: boolean } = {},
): Promise<PhaseResult> {
  const { engine } = ctx;
  ctx.onPhase?.(name);
  await frames(2);
  engine.resetStats();
  const intervals: number[] = [];
  let longTasks = 0;
  let longTaskMs = 0;
  let observer: PerformanceObserver | null = null;
  try {
    observer = new PerformanceObserver((list) => {
      for (const entry of list.getEntries()) {
        longTasks++;
        longTaskMs += entry.duration;
      }
    });
    observer.observe({ type: "longtask", buffered: false });
  } catch {
    observer = null;
  }
  let mountedArtboardsMax = 0;
  let mountedNodesMax = 0;
  let lastSample = 0;
  const start = await nextFrame();
  let last = start;
  for (;;) {
    const t = await nextFrame();
    intervals.push(t - last);
    last = t;
    const progress = Math.min(1, (t - start) / durationMs);
    step(progress);
    if (t - lastSample > 250) {
      lastSample = t;
      const stats = engine.getStats();
      mountedArtboardsMax = Math.max(
        mountedArtboardsMax,
        stats.mountedArtboards,
      );
      mountedNodesMax = Math.max(mountedNodesMax, stats.mountedNodes);
    }
    if (progress >= 1) break;
  }
  await frames(2);
  observer?.disconnect();
  const engineStats = engine.getStats();
  mountedArtboardsMax = Math.max(
    mountedArtboardsMax,
    engineStats.mountedArtboards,
  );
  mountedNodesMax = Math.max(mountedNodesMax, engineStats.mountedNodes);
  const sorted = [...intervals].sort((a, b) => a - b);
  const slow = intervals.filter((v) => v > FRAME_60 + 1).length;
  const jank = intervals.filter((v) => v > FRAME_60 * 2 + 1).length;
  const p95 = percentile(sorted, 0.95);
  return {
    name,
    description,
    durationMs: round(last - start, 0),
    frames: intervals.length,
    p50: round(percentile(sorted, 0.5)),
    p95: round(p95),
    p99: round(percentile(sorted, 0.99)),
    max: round(sorted[sorted.length - 1] ?? 0),
    slowShare: round(intervals.length ? slow / intervals.length : 0, 4),
    jankShare: round(intervals.length ? jank / intervals.length : 0, 4),
    engineWorkP95: round(engineStats.workP95),
    longTasks,
    longTaskMs: round(longTaskMs, 0),
    mountedArtboardsMax,
    mountedNodesMax,
    domNodesAtEnd: domNodes(),
    heapMBAtEnd: heapMB(),
    meets60: options.target60 === false ? null : p95 <= FRAME_60 + 1.5,
  };
}

export async function runBenchmark(ctx: BenchContext): Promise<BenchReport> {
  const { engine, page } = ctx;
  const startedAt = new Date().toISOString();
  await frames(2);
  const firstFrameMs = now() - ctx.timings.mountedAt;
  const settledMs =
    now() - ctx.timings.mountedAt + (await settle(engine, 15_000));
  await sleep(300);
  collectGarbage();
  const heapMBAfterLoad = heapMB();
  const domNodesAfterLoad = domNodes();

  engine.fitPage({ animate: false });
  await settle(engine);
  const fit = engine.getCamera();
  const v = engine.viewport;
  const ids = page.artboardIds;
  const frameOf = (id: string | undefined): Rect =>
    (id ? engine.store.getFrame(id) : undefined) ?? page.bounds;
  const phases: PhaseResult[] = [];

  // 1. Pan the whole page while zoomed all the way out.
  const radius = Math.min(v.width, v.height) * 0.25;
  phases.push(
    await phase(
      ctx,
      "pan-overview",
      "Pan in circles with the whole page in view",
      4000,
      (t) => {
        const a = t * Math.PI * 4;
        engine.moveCameraDirectly({
          zoom: fit.zoom,
          x: fit.x + Math.cos(a) * radius - radius,
          y: fit.y + Math.sin(a) * radius,
        });
      },
    ),
  );

  // 2. Zoom from the whole page to 100% on a cluster of screens and back.
  const focus = centerOf(frameOf(ids[Math.min(ids.length - 1, 24)]));
  const zoomFrom = fit.zoom;
  phases.push(
    await phase(
      ctx,
      "zoom-sweep",
      "Zoom from the whole page to 100% and back",
      6000,
      (t) => {
        const k = t < 0.5 ? ease(t * 2) : ease((1 - t) * 2);
        const zoom = zoomFrom * (1 / zoomFrom) ** k;
        // Move the focus point to the middle as the zoom goes in.
        const start = {
          x: (v.width / 2 - fit.x) / fit.zoom,
          y: (v.height / 2 - fit.y) / fit.zoom,
        };
        const p = {
          x: start.x + (focus.x - start.x) * k,
          y: start.y + (focus.y - start.y) * k,
        };
        engine.moveCameraDirectly(centered(engine, p, zoom));
      },
    ),
  );

  // 3. Pan across a row of screens at a working zoom, mounting as it goes.
  const rowStart = centerOf(frameOf(ids[2]));
  const rowEnd = centerOf(frameOf(ids[Math.min(ids.length - 1, 40)]));
  engine.moveCameraDirectly(centered(engine, rowStart, 0.5));
  await settle(engine);
  phases.push(
    await phase(
      ctx,
      "pan-detail",
      "Pan across screens at 50%, mounting as they come",
      8000,
      (t) => {
        const k = ease(t);
        const p = {
          x: rowStart.x + (rowEnd.x - rowStart.x) * k,
          y:
            rowStart.y +
            (rowEnd.y - rowStart.y) * k +
            Math.sin(t * Math.PI * 2) * 200,
        };
        engine.moveCameraDirectly(centered(engine, p, 0.5));
      },
    ),
  );

  // 4. Fast pinch-style zoom out and back in.
  const pinchAt = centerOf(frameOf(ids[12]));
  engine.moveCameraDirectly(centered(engine, pinchAt, 1));
  await settle(engine);
  phases.push(
    await phase(
      ctx,
      "pinch-zoom",
      "Quick zoom from 100% out to the page and back",
      3000,
      (t) => {
        const k = t < 0.5 ? ease(t * 2) : ease((1 - t) * 2);
        const zoom = fit.zoom ** k;
        engine.moveCameraDirectly(centered(engine, pinchAt, zoom));
      },
    ),
  );

  // 5. The dense artboard: thousands of nodes in one screen.
  const dense = frameOf(page.denseArtboardId);
  const denseCenter = centerOf(dense);
  engine.moveCameraDirectly(centered(engine, denseCenter, 0.75));
  const denseMountMs = await settle(engine, 15_000);
  phases.push({
    ...(await phase(
      ctx,
      "dense-artboard",
      `Pan over the dense artboard (mounted in ${round(denseMountMs, 0)} ms)`,
      5000,
      (t) => {
        const a = t * Math.PI * 2;
        engine.moveCameraDirectly(
          centered(
            engine,
            {
              x: denseCenter.x + Math.cos(a) * 300,
              y: denseCenter.y + Math.sin(a) * 200,
            },
            0.75,
          ),
        );
      },
    )),
  });

  // 6. The long artboard: scroll down a page tens of thousands of pixels tall.
  const longFrame = frameOf(page.longArtboardId);
  const longTop = {
    x: longFrame.x + longFrame.width / 2,
    y: longFrame.y + 500,
  };
  engine.moveCameraDirectly(centered(engine, longTop, 0.6));
  await settle(engine, 15_000);
  phases.push(
    await phase(
      ctx,
      "long-artboard",
      "Scroll down the long artboard at 60%",
      6000,
      (t) => {
        const y =
          longTop.y + ease(t) * Math.min(longFrame.height * 0.6, 30_000);
        engine.moveCameraDirectly(centered(engine, { x: longTop.x, y }, 0.6));
      },
    ),
  );

  // 7. Two fake agents build artboards while the camera watches.
  const origin = { x: 0, y: page.bounds.y + page.bounds.height + 800 };
  const area = fakeAgentsArea(origin);
  engine.fitRect(area, { animate: false });
  await settle(engine);
  const run = runFakeAgents({
    store: engine.store,
    origin,
    speed: 1.5,
    onPresence: (agents) => {
      engine.setAgents(agents);
      ctx.onAgents?.(agents);
    },
  });
  phases.push(
    await phase(
      ctx,
      "agents",
      "Two agents build artboards side by side",
      9000,
      () => {},
    ),
  );
  run.stop();

  // 8. Visit many places, then return to the overview: offscreen DOM must go.
  collectGarbage();
  const tourStart = now();
  for (let i = 0; i < 40; i++) {
    const id = ids[(i * 37) % ids.length];
    engine.fitRect(frameOf(id), { animate: false, maxZoom: 1 });
    await frames(6);
  }
  await settle(engine, 15_000);
  const tourMs = now() - tourStart;
  collectGarbage();
  const heapMBAfterTour = heapMB();
  const domNodesAfterTour = domNodes();
  engine.fitPage({ animate: false });
  await settle(engine);
  await sleep(1500);
  collectGarbage();
  await sleep(300);
  const heapMBAfterRelease = heapMB();
  const domNodesAfterRelease = domNodes();
  const stats = engine.getStats();
  ctx.onPhase?.(`tour done in ${round(tourMs, 0)} ms`);

  const userAgentMB = await userAgentMemoryMB();
  const measured = phases.filter((p) => p.meets60 !== null);
  return {
    version: 1,
    startedAt,
    userAgent: navigator.userAgent,
    gpu: gpuInfo(),
    viewport: { width: v.width, height: v.height, dpr: devicePixelRatio },
    crossOriginIsolated: Boolean(globalThis.crossOriginIsolated),
    page: {
      nodes: engine.store.totalNodeCount(),
      artboards: engine.store.getArtboardIds().length,
      bounds: page.bounds,
    },
    timings: {
      generateMs: round(ctx.timings.generateMs, 0),
      storeMs: round(ctx.timings.storeMs, 0),
      firstFrameMs: round(firstFrameMs, 0),
      settledMs: round(settledMs, 0),
    },
    phases,
    memory: {
      heapMBAfterLoad,
      heapMBAfterTour,
      heapMBAfterRelease,
      userAgentMB,
      domNodesAfterLoad,
      domNodesAfterTour,
      domNodesAfterRelease,
      mountedArtboardsAfterRelease: stats.mountedArtboards,
      previews: stats.previews,
      previewMB: round(stats.previewBytes / 1048576, 1),
    },
    summary: {
      worstP95: Math.max(0, ...measured.map((p) => p.p95)),
      phasesMeeting60: measured.filter((p) => p.meets60).length,
      phasesMeasured: measured.length,
    },
  };
}
