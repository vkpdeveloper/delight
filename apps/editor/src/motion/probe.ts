import { type MotionClock, systemClock } from "./clock";

/**
 * A frame-time probe: it watches animation frames and counts the ones the
 * page missed. Wave 2 and 3 tests start it around an interaction, or read
 * it from the page as `window.__delightFrameProbe` in Playwright, and
 * check the report against the 60 fps budget.
 */

export interface FrameReport {
  /** Frames the page drew while the probe ran. */
  frames: number;
  /** Frames it should have drawn but missed. */
  dropped: number;
  /** `dropped` as a share of all the frames that were due, 0 to 1. */
  droppedRatio: number;
  /** The median frame rate, from the median gap between frames. */
  medianFps: number;
  /** The 95th percentile gap between frames, in milliseconds. */
  p95FrameMs: number;
  /** The longest gap between frames, in milliseconds. */
  longestFrameMs: number;
  /** How long the probe ran, in milliseconds. */
  durationMs: number;
}

export interface FrameProbeOptions {
  clock?: MotionClock;
  /** The display's frame interval; 1000 / 60 by default. */
  frameMs?: number;
}

export interface FrameProbe {
  start(): void;
  /** Stops watching and returns the report. */
  stop(): FrameReport;
  /** The report so far, while still running. */
  report(): FrameReport;
  readonly running: boolean;
}

function percentile(sorted: number[], share: number): number {
  if (sorted.length === 0) return 0;
  const index = Math.min(
    sorted.length - 1,
    Math.ceil(share * sorted.length) - 1,
  );
  return sorted[Math.max(0, index)] ?? 0;
}

export function createFrameProbe(
  options: FrameProbeOptions = {},
): FrameProbe {
  const clock = options.clock ?? systemClock;
  const frameMs = options.frameMs ?? 1000 / 60;
  let gaps: number[] = [];
  let startedAt = 0;
  let stoppedAt: number | undefined;
  let last: number | undefined;
  let handle: number | undefined;

  const onFrame = (time: number) => {
    if (last !== undefined) gaps.push(time - last);
    last = time;
    handle = clock.requestFrame(onFrame);
  };

  const report = (): FrameReport => {
    const end = stoppedAt ?? clock.now();
    let dropped = 0;
    for (const gap of gaps) {
      // A gap a little over one frame is jitter; each further whole frame
      // that fits in the gap is a frame the page did not draw.
      dropped += Math.max(0, Math.round(gap / frameMs) - 1);
    }
    const sorted = [...gaps].sort((a, b) => a - b);
    const median = percentile(sorted, 0.5);
    const due = gaps.length + dropped;
    return {
      frames: gaps.length,
      dropped,
      droppedRatio: due > 0 ? dropped / due : 0,
      medianFps: median > 0 ? 1000 / median : 0,
      p95FrameMs: percentile(sorted, 0.95),
      longestFrameMs: sorted.at(-1) ?? 0,
      durationMs: end - startedAt,
    };
  };

  return {
    get running() {
      return handle !== undefined;
    },
    start() {
      if (handle !== undefined) return;
      gaps = [];
      last = undefined;
      stoppedAt = undefined;
      startedAt = clock.now();
      handle = clock.requestFrame(onFrame);
    },
    stop() {
      if (handle !== undefined) clock.cancelFrame(handle);
      handle = undefined;
      stoppedAt = clock.now();
      return report();
    },
    report,
  };
}

/**
 * Watches frames for `ms` milliseconds and resolves with the report, for
 * tests that run in a real browser.
 */
export function measureFrames(
  ms: number,
  options: FrameProbeOptions = {},
): Promise<FrameReport> {
  const clock = options.clock ?? systemClock;
  const probe = createFrameProbe(options);
  probe.start();
  return new Promise((resolve) => {
    clock.setTimer(() => resolve(probe.stop()), ms);
  });
}

declare global {
  interface Window {
    __delightFrameProbe?: FrameProbe;
  }
}

/** Puts one shared probe on `window` for Playwright to start and read. */
export function installFrameProbe(
  options: FrameProbeOptions = {},
): FrameProbe {
  const probe = window.__delightFrameProbe ?? createFrameProbe(options);
  window.__delightFrameProbe = probe;
  return probe;
}
