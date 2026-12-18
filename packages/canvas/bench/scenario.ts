import type {
  AgentPresence,
  Camera,
  CanvasEngine,
  FrameNote,
  GeneratedPage,
  Rect,
} from "../src/index";
import { fakeAgentsArea, runFakeAgents } from "../src/index";

/**
 * The automatic benchmark: drives the camera through fixed paths on the
 * generated page and records every frame. Pan and zoom go through the same
 * engine calls the pointer handlers use.
 *
 * It runs in one of three modes, picked by the runner:
 *
 * - `vsync`: frames are paced by the display, as a person sees them. The
 *   time between frames then mostly measures the display, so this mode
 *   reports the display's refresh interval and how many 60 Hz frames got no
 *   new picture (dropped frames), plus the main thread's own time per frame.
 *   This is the run that decides whether the canvas holds 60 fps.
 * - `uncapped`: Chrome is started with vsync and its frame-rate limit off,
 *   so the page is asked for frames as fast as it can make them. Each frame
 *   moves the camera by one 60 Hz step, so it does the work a real frame
 *   does, and the time between frames is the cost of a frame. It is a stress
 *   test: at hundreds of frames a second the browser's drawing queue can
 *   fill up and stall, which a display that asks for 60 or 120 frames a
 *   second never does, so those stalls are reported with the frame rate
 *   that led up to them.
 * - `capped`: the same stress run, but the page's own frames are held to a
 *   few hundred a second. A stall in the uncapped run only counts as a full
 *   drawing queue when it is gone here; a stall that happens here too is
 *   real.
 *
 * Before measuring, a short warm-up visits each kind of content once, so
 * first-use costs (a font or a GPU shader used for the first time in a fresh
 * browser profile) land there. The warm-up is reported on its own, never
 * hidden.
 */

export type BenchMode = "uncapped" | "capped" | "vsync";

export interface Hitch {
  /** When the late frame arrived, in ms from the start of its phase. */
  atMs: number;
  /** Time since the frame before it, in ms. */
  intervalMs: number;
  /** Main-thread time of the frame that ran long, when measured. */
  mainMs: number | null;
  /** What the engine did in that frame. */
  engine: {
    workMs: number;
    mounted: number;
    unmounted: number;
    revealed: number;
    captureMs: number;
    /** Artboards redrawn sharp at a new zoom. */
    redrawn: number;
    motions: number;
  } | null;
  /**
   * The browser's own breakdown of the frame, when the main thread was busy
   * for 50 ms or more (Long Animation Frames).
   */
  browser: {
    durationMs: number;
    scriptMs: number;
    styleLayoutMs: number;
    forcedLayoutMs: number;
    scripts: { name: string; ms: number }[];
  } | null;
  /** The likely cause, in plain words. */
  cause: string;
  /** True when the main thread, not the GPU or compositor, was the hold-up. */
  mainThread: boolean;
  /** Frames per second in the half second before this frame. */
  fpsBefore: number;
  /** JS heap freed across this frame, in MB: a sign of garbage collection. */
  heapFreedMB: number | null;
}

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
  /**
   * Main-thread time per frame: from the frame's start until its script,
   * style, layout and paint are done, in ms.
   */
  mainP50: number;
  mainP95: number;
  mainMax: number;
  /** 60 Hz slots (or display refreshes, when slower) that got no new frame. */
  dropped: number;
  droppedShare: number;
  /** Script time the engine spent per frame, 95th percentile, in ms. */
  engineWorkP95: number;
  longTasks: number;
  longTaskMs: number;
  mountedArtboardsMax: number;
  mountedNodesMax: number;
  domNodesAtEnd: number;
  heapMBAtEnd: number | null;
  /** Frames per second over the phase. */
  fps: number;
  /**
   * Whether the browser paced frames to a display refresh in this phase.
   * In the stress runs this is false when Chrome really ran without vsync.
   */
  paced: boolean;
  /** The slowest frames, with what caused them. */
  hitches: Hitch[];
  /** Whether the phase meets the 60 fps target; null when not judged. */
  meets60: boolean | null;
}

export interface AgentCursorSample {
  client: string;
  name: string;
  /** The cursor's color, as the browser computed it. */
  color: string;
  /** The label pill's background, which should be the same color. */
  labelColor: string;
  opacity: number;
  /** The label sits below and to the right of the arrow's tip. */
  labelUnderArrow: boolean;
}

export interface AgentCheck {
  pass: boolean;
  problems: string[];
  /** The best snapshot taken while both agents worked. */
  cursors: AgentCursorSample[];
  /** Agent tags seen on artboards during the phase. */
  tags: string[];
  samples: number;
}

export interface WarmupResult {
  durationMs: number;
  frames: number;
  max: number;
  over33: number;
  hitches: Hitch[];
}

export interface BenchReport {
  version: 2;
  mode: BenchMode;
  startedAt: string;
  userAgent: string;
  gpu: string | null;
  viewport: { width: number; height: number; dpr: number };
  crossOriginIsolated: boolean;
  /**
   * Median time between frames with nothing changing. In vsync mode this is
   * the display's refresh interval; in uncapped mode it is the cost of an
   * empty frame.
   */
  idleFrameMs: number;
  /** In the stress runs: whether Chrome really ran without vsync. */
  uncapped: boolean;
  /** In the capped run: the most frames a second the page asked for. */
  frameCap: number | null;
  /** What the 60 fps verdict is based on, in plain words. */
  verdictBasis: string;
  /** The generated page, counted before the agents phase adds to it. */
  page: { nodes: number; artboards: number; bounds: Rect };
  /** What the two demo agents built during their phase. */
  agentsAdded: { nodes: number; artboards: number };
  timings: {
    generateMs: number;
    storeMs: number;
    firstFrameMs: number;
    settledMs: number;
  };
  warmup: WarmupResult;
  phases: PhaseResult[];
  agentCheck: AgentCheck;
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
  mode: BenchMode;
  /** In the capped run: the most frames a second the page asks for. */
  frameCap?: number | null;
  timings: { generateMs: number; storeMs: number; mountedAt: number };
  onPhase?: (name: string) => void;
  onAgents?: (agents: readonly AgentPresence[]) => void;
}

const FRAME_60 = 1000 / 60;
/** A frame that took this long missed at least half a 60 Hz refresh. */
const HITCH_MS = 25;
/** Below this median frame time, Chrome really is running without vsync. */
const UNCAPPED_IDLE_MS = 12;
/** Far above any display: the frame rate at which a stall is a stress result. */
const STRESS_FPS = 240;
/** Most 60 Hz slots a vsync-paced phase may miss and still pass. */
const DROPPED_BUDGET = 0.02;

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

function heapBytes(): number | null {
  const memory = (
    performance as Performance & { memory?: { usedJSHeapSize: number } }
  ).memory;
  return memory ? memory.usedJSHeapSize : null;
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

// ------------------------------------------------------------- recording

/** The parts of a Long Animation Frames entry this file reads. */
interface LoafEntry extends PerformanceEntry {
  renderStart: number;
  styleAndLayoutStart: number;
  scripts: readonly {
    duration: number;
    forcedStyleAndLayoutDuration: number;
    invoker: string;
    sourceFunctionName: string;
  }[];
}

interface Loaf {
  start: number;
  end: number;
  durationMs: number;
  scriptMs: number;
  styleLayoutMs: number;
  forcedLayoutMs: number;
  scripts: { name: string; ms: number }[];
}

function toLoaf(entry: LoafEntry): Loaf {
  const scripts = [...(entry.scripts ?? [])];
  const scriptMs = scripts.reduce((sum, s) => sum + s.duration, 0);
  const forcedLayoutMs = scripts.reduce(
    (sum, s) => sum + (s.forcedStyleAndLayoutDuration ?? 0),
    0,
  );
  const end = entry.startTime + entry.duration;
  return {
    start: entry.startTime,
    end,
    durationMs: round(entry.duration, 1),
    scriptMs: round(scriptMs, 1),
    styleLayoutMs: round(
      entry.styleAndLayoutStart > 0 ? end - entry.styleAndLayoutStart : 0,
      1,
    ),
    forcedLayoutMs: round(forcedLayoutMs, 1),
    scripts: scripts
      .sort((a, b) => b.duration - a.duration)
      .slice(0, 3)
      .map((s) => ({
        name: s.sourceFunctionName
          ? `${s.sourceFunctionName} (${s.invoker || "script"})`
          : s.invoker || "script",
        ms: round(s.duration, 1),
      })),
  };
}

interface Recording {
  /** requestAnimationFrame time of every frame. */
  times: number[];
  /** Main-thread time of every frame, or null if it wasn't measured. */
  mains: (number | null)[];
  /** JS heap in use at the start of every frame, in bytes, when known. */
  heaps: (number | null)[];
  loafs: Loaf[];
  longTasks: number;
  longTaskMs: number;
}

/**
 * Records frame times, each frame's main-thread time and the browser's long
 * frame reports. Main-thread time runs from the frame's start until a message
 * posted during the frame arrives, which is after the browser has run style,
 * layout and paint for it.
 */
function startRecording() {
  const times: number[] = [];
  const mains: (number | null)[] = [];
  const heaps: (number | null)[] = [];
  const loafs: Loaf[] = [];
  let longTasks = 0;
  let longTaskMs = 0;
  const channel = new MessageChannel();
  channel.port1.onmessage = (event: MessageEvent<number>) => {
    const i = event.data;
    const t = times[i];
    if (t !== undefined) mains[i] = now() - t;
  };
  const onLongTasks = (entries: PerformanceEntryList) => {
    for (const entry of entries) {
      longTasks++;
      longTaskMs += entry.duration;
    }
  };
  const onLoafs = (entries: PerformanceEntryList) => {
    for (const entry of entries) loafs.push(toLoaf(entry as LoafEntry));
  };
  const observers: { observer: PerformanceObserver; take: typeof onLoafs }[] =
    [];
  const supported = PerformanceObserver.supportedEntryTypes ?? [];
  const watch = (type: string, take: typeof onLoafs) => {
    if (!supported.includes(type)) return;
    const observer = new PerformanceObserver((list) => take(list.getEntries()));
    observer.observe({ type, buffered: false });
    observers.push({ observer, take });
  };
  watch("longtask", onLongTasks);
  watch("long-animation-frame", onLoafs);
  return {
    frame(t: number): void {
      const i = times.length;
      times.push(t);
      mains.push(null);
      heaps.push(heapBytes());
      channel.port2.postMessage(i);
    },
    async stop(): Promise<Recording> {
      // Let the last frame's message and the browser's reports arrive.
      await nextFrame();
      await sleep(0);
      for (const { observer, take } of observers) {
        take(observer.takeRecords());
        observer.disconnect();
      }
      channel.port1.close();
      return { times, mains, heaps, loafs, longTasks, longTaskMs };
    },
  };
}

/**
 * Keeps every engine frame note from now on. The engine holds only its last
 * few hundred, so a long phase is read in pieces as it runs.
 */
function collectNotes(engine: CanvasEngine) {
  const notes: FrameNote[] = [];
  let last = now() - 50;
  const take = (): void => {
    const fresh = engine.recentFrames(last);
    const newest = fresh[fresh.length - 1];
    if (newest) last = newest.t;
    for (const note of fresh) notes.push(note);
  };
  return {
    take,
    all(): FrameNote[] {
      take();
      return notes;
    },
  };
}

function intervalsOf(times: number[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < times.length; i++)
    out.push((times[i] ?? 0) - (times[i - 1] ?? 0));
  return out;
}

function describeHitch(
  rec: Recording,
  notes: readonly FrameNote[],
  i: number,
  phaseStart: number,
  stress: boolean,
): Hitch {
  const from = rec.times[i - 1] ?? 0;
  const to = rec.times[i] ?? 0;
  const mainMs = rec.mains[i - 1] ?? null;
  const inFrame = notes.filter((n) => n.t >= from - 0.5 && n.t <= to + 0.5);
  const engine =
    inFrame.length > 0
      ? {
          workMs: round(Math.max(...inFrame.map((n) => n.workMs)), 1),
          mounted: inFrame.reduce((s, n) => s + n.mounted, 0),
          unmounted: inFrame.reduce((s, n) => s + n.unmounted, 0),
          revealed: inFrame.reduce((s, n) => s + n.revealed, 0),
          captureMs: round(
            inFrame.reduce((s, n) => s + n.captureMs, 0),
            1,
          ),
          redrawn: inFrame.reduce((s, n) => s + n.redrawn, 0),
          motions: inFrame.reduce((s, n) => s + n.motions, 0),
        }
      : null;
  let best: Loaf | null = null;
  let bestOverlap = 0;
  for (const loaf of rec.loafs) {
    const overlap = Math.min(loaf.end, to) - Math.max(loaf.start, from - 5);
    if (overlap > bestOverlap) {
      bestOverlap = overlap;
      best = loaf;
    }
  }
  const browser = best
    ? {
        durationMs: best.durationMs,
        scriptMs: best.scriptMs,
        styleLayoutMs: best.styleLayoutMs,
        forcedLayoutMs: best.forcedLayoutMs,
        scripts: best.scripts,
      }
    : null;
  const interval = to - from;
  const mainThread =
    browser !== null || (mainMs !== null && mainMs > interval * 0.6);
  let before = 0;
  for (let j = i - 1; j >= 0 && (rec.times[j] ?? 0) >= from - 500; j--)
    before++;
  const fpsBefore = Math.round(before * 2);
  const heapFrom = rec.heaps[i - 1] ?? null;
  const heapTo = rec.heaps[i] ?? null;
  const heapFreedMB =
    heapFrom !== null && heapTo !== null
      ? round(Math.max(0, heapFrom - heapTo) / 1048576, 1)
      : null;
  return {
    atMs: round(to - phaseStart, 0),
    intervalMs: round(interval, 1),
    mainMs: mainMs === null ? null : round(mainMs, 1),
    engine,
    browser,
    cause: causeOf(
      engine,
      browser,
      mainMs,
      mainThread,
      stress ? fpsBefore : 0,
      heapFreedMB,
    ),
    mainThread,
    fpsBefore,
    heapFreedMB,
  };
}

function causeOf(
  engine: Hitch["engine"],
  browser: Hitch["browser"],
  mainMs: number | null,
  mainThread: boolean,
  fpsBefore: number,
  heapFreedMB: number | null,
): string {
  const did: string[] = [];
  if (engine) {
    if (engine.mounted > 0)
      did.push(
        `${engine.mounted} artboard${engine.mounted === 1 ? "" : "s"} mounted`,
      );
    if (engine.unmounted > 0) did.push(`${engine.unmounted} released`);
    if (engine.revealed > 0) did.push(`${engine.revealed} nodes revealed`);
    if (engine.captureMs >= 2)
      did.push(`preview capture ${engine.captureMs} ms`);
    if (engine.redrawn > 0)
      did.push(
        `sharp redraw of ${engine.redrawn} artboard${engine.redrawn === 1 ? "" : "s"} after zoom`,
      );
    if (engine.motions > 0) did.push(`${engine.motions} animating`);
  }
  const main = mainMs === null ? "?" : String(round(mainMs, 1));
  let where: string;
  if (browser) {
    const layout = browser.styleLayoutMs + browser.forcedLayoutMs;
    const script = browser.scriptMs - browser.forcedLayoutMs;
    const top = browser.scripts[0];
    where =
      layout >= script
        ? `style and layout ${round(layout, 1)} ms`
        : `script ${round(script, 1)} ms${top ? ` (${top.name})` : ""}`;
  } else if (mainThread) {
    where = `main thread ${main} ms`;
  } else {
    where = `not the main thread (main ${main} ms): the GPU or compositor, usually drawing something for the first time`;
  }
  const parts = [where];
  if (did.length > 0) parts.push(`engine: ${did.join(", ")}`);
  if (heapFreedMB !== null && heapFreedMB >= 1)
    parts.push(
      `the JS heap shrank by ${heapFreedMB} MB across it, so garbage collection ran`,
    );
  if (fpsBefore > STRESS_FPS)
    parts.push(
      `the page was drawing ${fpsBefore} frames a second just before, far above any display, so most likely the browser's drawing queue filled up and the page waited for it`,
    );
  return parts.join("; ");
}

/**
 * The slowest frames of a recording, with causes. `stress` marks the
 * uncapped run, where a stall after hundreds of frames a second gets a note
 * about the browser's drawing queue.
 */
function hitchesOf(
  rec: Recording,
  notes: readonly FrameNote[],
  phaseStart: number,
  stress: boolean,
  limit = 3,
): Hitch[] {
  const slow: { i: number; interval: number }[] = [];
  for (let i = 1; i < rec.times.length; i++) {
    const interval = (rec.times[i] ?? 0) - (rec.times[i - 1] ?? 0);
    if (interval > HITCH_MS) slow.push({ i, interval });
  }
  slow.sort((a, b) => b.interval - a.interval);
  return slow
    .slice(0, limit)
    .map(({ i }) => describeHitch(rec, notes, i, phaseStart, stress));
}

// ------------------------------------------------------------------ phases

interface Judge {
  mode: BenchMode;
  /** One 60 Hz slot, or the display refresh when that is slower. */
  slotMs: number;
}

/**
 * Runs `step` once per frame for `durationMs` and records every frame
 * interval, its main-thread time, the engine's own work and long tasks.
 *
 * In the stress runs each frame moves the path on by one 60 Hz step, so a
 * frame does the work a real frame does however fast frames come, and the
 * phase takes as many frames as it would at 60 Hz. Phases driven by their
 * own clock (the agents) pass `realTime`.
 */
async function phase(
  ctx: BenchContext,
  judge: Judge,
  name: string,
  description: string,
  durationMs: number,
  step: (t: number) => void,
  options: { target60?: boolean; realTime?: boolean } = {},
): Promise<PhaseResult> {
  const { engine } = ctx;
  ctx.onPhase?.(name);
  await frames(2);
  engine.resetStats();
  let mountedArtboardsMax = 0;
  let mountedNodesMax = 0;
  let lastSample = 0;
  const notes = collectNotes(engine);
  const rec = startRecording();
  const start = await nextFrame();
  rec.frame(start);
  let last = start;
  const fixedStep = judge.mode !== "vsync" && options.realTime !== true;
  let n = 0;
  for (;;) {
    const t = await nextFrame();
    rec.frame(t);
    last = t;
    n++;
    const progress = Math.min(
      1,
      fixedStep ? (n * FRAME_60) / durationMs : (t - start) / durationMs,
    );
    step(progress);
    if (t - lastSample > 250) {
      lastSample = t;
      notes.take();
      const stats = engine.getStats();
      mountedArtboardsMax = Math.max(
        mountedArtboardsMax,
        stats.mountedArtboards,
      );
      mountedNodesMax = Math.max(mountedNodesMax, stats.mountedNodes);
    }
    if (progress >= 1) break;
  }
  const recording = await rec.stop();
  const engineStats = engine.getStats();
  mountedArtboardsMax = Math.max(
    mountedArtboardsMax,
    engineStats.mountedArtboards,
  );
  mountedNodesMax = Math.max(mountedNodesMax, engineStats.mountedNodes);

  const times = recording.times;
  const intervals = intervalsOf(times);
  const sorted = [...intervals].sort((a, b) => a - b);
  const mains = recording.mains
    .slice(0, times.length)
    .filter((m): m is number => m !== null)
    .sort((a, b) => a - b);
  const slow = intervals.filter((v) => v > FRAME_60 + 1).length;
  const jank = intervals.filter((v) => v > FRAME_60 * 2 + 1).length;
  let dropped = 0;
  for (const v of intervals)
    dropped += Math.max(0, Math.round(v / judge.slotMs) - 1);
  const elapsed = last - start;
  const slots = Math.max(1, elapsed / judge.slotMs);
  const droppedShare = Math.min(1, dropped / slots);
  const p50 = percentile(sorted, 0.5);
  const p95 = percentile(sorted, 0.95);
  const mainP95 = percentile(mains, 0.95);
  // With vsync off, frames come faster than any display; a median this low
  // shows Chrome really stopped pacing them.
  const paced = !(judge.mode !== "vsync" && p50 < UNCAPPED_IDLE_MS);
  let meets60: boolean | null = null;
  if (options.target60 !== false) {
    meets60 = paced
      ? droppedShare <= DROPPED_BUDGET && mainP95 <= FRAME_60
      : p95 <= FRAME_60;
  }
  return {
    name,
    description,
    durationMs: round(elapsed, 0),
    frames: intervals.length,
    p50: round(p50),
    p95: round(p95),
    p99: round(percentile(sorted, 0.99)),
    max: round(sorted[sorted.length - 1] ?? 0),
    slowShare: round(intervals.length ? slow / intervals.length : 0, 4),
    jankShare: round(intervals.length ? jank / intervals.length : 0, 4),
    mainP50: round(percentile(mains, 0.5)),
    mainP95: round(mainP95),
    mainMax: round(mains[mains.length - 1] ?? 0),
    dropped,
    droppedShare: round(droppedShare, 4),
    engineWorkP95: round(engineStats.workP95),
    longTasks: recording.longTasks,
    longTaskMs: round(recording.longTaskMs, 0),
    mountedArtboardsMax,
    mountedNodesMax,
    domNodesAtEnd: domNodes(),
    heapMBAtEnd: heapMB(),
    fps: Math.round(intervals.length / Math.max(0.001, elapsed / 1000)),
    paced,
    hitches: hitchesOf(
      recording,
      notes.all(),
      start,
      judge.mode === "uncapped",
    ),
    meets60,
  };
}

/**
 * Median time between frames with the canvas still. A one-pixel element
 * changes every frame so the browser has something to draw; with nothing
 * changing, Chrome can slow its frames down even with vsync off.
 */
async function idleFrameMs(): Promise<number> {
  const ticker = document.createElement("div");
  ticker.style.cssText =
    "position:fixed;left:0;bottom:0;width:1px;height:1px;pointer-events:none;background:rgb(0 0 0 / 0.01)";
  document.body.appendChild(ticker);
  try {
    await frames(10);
    const times: number[] = [];
    for (let i = 0; i < 90; i++) {
      times.push(await nextFrame());
      ticker.style.transform = `translateX(${i % 2}px)`;
    }
    const sorted = intervalsOf(times).sort((a, b) => a - b);
    return round(percentile(sorted, 0.5), 2);
  } finally {
    ticker.remove();
  }
}

/** Two stand-in agents, used to draw cursors and tags once during warm-up. */
function warmupAgents(
  engine: CanvasEngine,
  artboardId: string | undefined,
): AgentPresence[] {
  const v = engine.viewport;
  const c = engine.getCamera();
  const at = (sx: number, sy: number) => ({
    x: (sx - c.x) / c.zoom,
    y: (sy - c.y) / c.zoom,
  });
  return [
    {
      id: "warmup-codex",
      name: "Teal Heron",
      client: "Codex",
      status: "writing",
      artboardId: artboardId ?? null,
      cursor: at(v.width * 0.4, v.height * 0.45),
    },
    {
      id: "warmup-claude",
      name: "Amber Finch",
      client: "Claude",
      status: "reading",
      artboardId: artboardId ?? null,
      cursor: at(v.width * 0.6, v.height * 0.55),
    },
  ];
}

/**
 * Visit each kind of content once before measuring: artboards zoomed in,
 * the dense and long artboards, agent cursors and tags. Records every frame
 * so first-use costs are reported.
 */
async function warmUp(
  ctx: BenchContext,
  fit: Camera,
  frameOf: (id: string | undefined) => Rect,
): Promise<WarmupResult> {
  const { engine, page } = ctx;
  ctx.onPhase?.("warm-up");
  const ids = page.artboardIds;
  const notes = collectNotes(engine);
  const rec = startRecording();
  const start = await nextFrame();
  rec.frame(start);
  let running = true;
  const loop = (async () => {
    let lastTake = start;
    while (running) {
      const t = await nextFrame();
      rec.frame(t);
      if (t - lastTake > 250) {
        lastTake = t;
        notes.take();
      }
    }
  })();

  // Zoom from the page into a group of screens, as a person would.
  const target = centerOf(frameOf(ids[Math.min(ids.length - 1, 5)]));
  const from = {
    x: (engine.viewport.width / 2 - fit.x) / fit.zoom,
    y: (engine.viewport.height / 2 - fit.y) / fit.zoom,
  };
  const zoomStart = now();
  for (;;) {
    await nextFrame();
    const k = ease(Math.min(1, (now() - zoomStart) / 1200));
    engine.moveCameraDirectly(
      centered(
        engine,
        {
          x: from.x + (target.x - from.x) * k,
          y: from.y + (target.y - from.y) * k,
        },
        fit.zoom * (1 / fit.zoom) ** k,
      ),
    );
    if (k >= 1) break;
  }
  await settle(engine);
  engine.moveCameraDirectly(
    centered(engine, centerOf(frameOf(page.denseArtboardId)), 0.75),
  );
  await settle(engine, 15_000);
  const longFrame = frameOf(page.longArtboardId);
  engine.moveCameraDirectly(
    centered(
      engine,
      { x: longFrame.x + longFrame.width / 2, y: longFrame.y + 500 },
      0.6,
    ),
  );
  await settle(engine, 15_000);
  engine.setAgents(warmupAgents(engine, page.longArtboardId));
  await frames(45);
  engine.setAgents([]);
  await frames(30);
  engine.fitPage({ animate: false });
  await settle(engine);

  running = false;
  await loop;
  const recording = await rec.stop();
  const intervals = intervalsOf(recording.times);
  return {
    durationMs: round(now() - start, 0),
    frames: intervals.length,
    max: round(Math.max(0, ...intervals), 1),
    over33: intervals.filter((v) => v > FRAME_60 * 2 + 1).length,
    hitches: hitchesOf(recording, notes.all(), start, ctx.mode === "uncapped"),
  };
}

// ------------------------------------------------------------ agent check

/** The label starts below the middle of the arrow and right of its tip. */
function isUnder(label: DOMRect | undefined, arrow: DOMRect | undefined) {
  if (!label || !arrow || label.width === 0) return false;
  return (
    label.top >= arrow.top + arrow.height * 0.5 && label.left >= arrow.left
  );
}

function sampleCursors(root: HTMLElement): AgentCursorSample[] {
  const out: AgentCursorSample[] = [];
  for (const el of root.querySelectorAll<HTMLElement>(".dl-agent-cursor")) {
    if (el.style.visibility === "hidden") continue;
    const style = getComputedStyle(el);
    const arrow = el.querySelector("svg")?.getBoundingClientRect();
    const labelEl = el.querySelector<HTMLElement>(".dl-agent-label");
    const label = labelEl?.getBoundingClientRect();
    const client = el.querySelector<HTMLElement>(".dl-agent-client");
    const name = el.querySelector<HTMLElement>(".dl-agent-name");
    out.push({
      client: client?.hidden === false ? (client.textContent ?? "") : "",
      name: name?.textContent ?? "",
      color: style.color,
      labelColor: labelEl ? getComputedStyle(labelEl).backgroundColor : "",
      opacity: round(Number(style.opacity), 2),
      labelUnderArrow: isUnder(label, arrow),
    });
  }
  return out;
}

function judgeCursors(cursors: AgentCursorSample[]): string[] {
  const shown = cursors.filter((c) => c.opacity >= 0.5);
  const problems: string[] = [];
  if (shown.length !== 2)
    problems.push(`expected 2 visible agent cursors, saw ${shown.length}`);
  const clients = shown.map((c) => c.client).sort();
  if (clients.join("|") !== "Claude|Codex")
    problems.push(
      `expected the clients Claude and Codex on the cursors, saw ${clients.map((c) => `"${c}"`).join(" and ") || "none"}`,
    );
  for (const c of shown) {
    const who = c.client || c.name || "a cursor";
    if (!/^\S+ \S+$/.test(c.name))
      problems.push(`${who}: "${c.name}" is not a two-word name`);
    if (!c.labelUnderArrow)
      problems.push(`${who}: the label is not under the arrow`);
    if (!c.color || c.labelColor !== c.color)
      problems.push(
        `${who}: the label (${c.labelColor || "none"}) is not in the cursor's color (${c.color || "none"})`,
      );
  }
  if (shown.length === 2 && shown[0]?.color === shown[1]?.color)
    problems.push(`both cursors are the same color (${shown[0]?.color})`);
  return problems;
}

/** Watches the agent cursors during a phase and keeps the best snapshot. */
function watchAgentCursors(root: HTMLElement | null) {
  let best: AgentCursorSample[] = [];
  let bestProblems: string[] = ["no agent cursors were seen"];
  let samples = 0;
  const tags = new Set<string>();
  return {
    sample(): void {
      if (!root || bestProblems.length === 0) return;
      samples++;
      for (const tag of root.querySelectorAll<HTMLElement>(".dl-agent-tag")) {
        const text = tag.textContent?.trim();
        if (text) tags.add(text);
      }
      const cursors = sampleCursors(root);
      const problems = judgeCursors(cursors);
      if (problems.length <= bestProblems.length) {
        best = cursors;
        bestProblems = problems;
      }
    },
    result(): AgentCheck {
      return {
        pass: bestProblems.length === 0,
        problems: bestProblems,
        cursors: best,
        tags: [...tags].slice(0, 12),
        samples,
      };
    },
  };
}

// --------------------------------------------------------------- the run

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
  const pageNodes = engine.store.totalNodeCount();
  const pageArtboards = engine.store.getArtboardIds().length;

  engine.fitPage({ animate: false });
  await settle(engine);
  const fit = engine.getCamera();
  const v = engine.viewport;
  const ids = page.artboardIds;
  const frameOf = (id: string | undefined): Rect =>
    (id ? engine.store.getFrame(id) : undefined) ?? page.bounds;

  ctx.onPhase?.("measuring the idle frame");
  const idle = await idleFrameMs();
  const judge: Judge = {
    mode: ctx.mode,
    slotMs: ctx.mode === "vsync" && idle > FRAME_60 ? idle : FRAME_60,
  };

  const warmup = await warmUp(ctx, fit, frameOf);
  await settle(engine);
  const phases: PhaseResult[] = [];

  // 1. Pan the whole page while zoomed all the way out.
  const radius = Math.min(v.width, v.height) * 0.25;
  phases.push(
    await phase(
      ctx,
      judge,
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
      judge,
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
      judge,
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
      judge,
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
  phases.push(
    await phase(
      ctx,
      judge,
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
    ),
  );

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
      judge,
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

  // 7. Two fake agents build artboards while the camera watches, and the
  // cursors are checked: one Codex and one Claude, each with a two-word name
  // under its arrow in its own color.
  const origin = { x: 0, y: page.bounds.y + page.bounds.height + 800 };
  const area = fakeAgentsArea(origin);
  engine.fitRect(area, { animate: false });
  await settle(engine);
  const watcher = watchAgentCursors(engine.root);
  const run = runFakeAgents({
    store: engine.store,
    origin,
    speed: 1.5,
    onPresence: (agents) => {
      engine.setAgents(agents);
      ctx.onAgents?.(agents);
    },
  });
  let lastCheck = 0;
  phases.push(
    await phase(
      ctx,
      judge,
      "agents",
      "Two agents build artboards side by side",
      9000,
      () => {
        const t = now();
        if (t - lastCheck < 250) return;
        lastCheck = t;
        watcher.sample();
      },
      { realTime: true },
    ),
  );
  run.stop();
  const agentCheck = watcher.result();
  const agentsAdded = {
    nodes: engine.store.totalNodeCount() - pageNodes,
    artboards: engine.store.getArtboardIds().length - pageArtboards,
  };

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
  const free = phases.filter((p) => !p.paced).length;
  const uncapped = ctx.mode !== "vsync" && free * 2 >= phases.length;
  const frameCap = ctx.mode === "capped" ? (ctx.frameCap ?? null) : null;
  const held = frameCap
    ? `, the page's frames held to ${frameCap} a second`
    : "";
  const pacedRule = `at most ${DROPPED_BUDGET * 100}% of 60 Hz frames dropped and main-thread p95 within 16.7 ms`;
  const verdictBasis =
    ctx.mode === "vsync"
      ? pacedRule
      : uncapped
        ? `with vsync off${held} and one 60 Hz camera step per frame, p95 time between frames (the cost of a frame) within 16.7 ms`
        : `Chrome kept pacing frames with vsync off, so judged like the vsync run: ${pacedRule}`;
  return {
    version: 2,
    mode: ctx.mode,
    startedAt,
    userAgent: navigator.userAgent,
    gpu: gpuInfo(),
    viewport: { width: v.width, height: v.height, dpr: devicePixelRatio },
    crossOriginIsolated: Boolean(globalThis.crossOriginIsolated),
    idleFrameMs: idle,
    uncapped,
    frameCap,
    verdictBasis,
    page: { nodes: pageNodes, artboards: pageArtboards, bounds: page.bounds },
    agentsAdded,
    timings: {
      generateMs: round(ctx.timings.generateMs, 0),
      storeMs: round(ctx.timings.storeMs, 0),
      firstFrameMs: round(firstFrameMs, 0),
      settledMs: round(settledMs, 0),
    },
    warmup,
    phases,
    agentCheck,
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
