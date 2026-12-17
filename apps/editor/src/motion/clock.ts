/**
 * The time source every motion helper runs on. In the browser it is the
 * page's animation frames and timers; tests swap in a manual clock so
 * timing rules can be checked frame by frame without waiting.
 */
export interface MotionClock {
  /** Milliseconds, on the same scale as `performance.now()`. */
  now(): number;
  /** Runs `run` on the next animation frame with that frame's time. */
  requestFrame(run: (time: number) => void): number;
  cancelFrame(handle: number): void;
  setTimer(run: () => void, delayMs: number): number;
  clearTimer(handle: number): void;
}

/** The browser's clock: `requestAnimationFrame` and `setTimeout`. */
export const systemClock: MotionClock = {
  now: () => performance.now(),
  requestFrame: (run) => requestAnimationFrame(run),
  cancelFrame: (handle) => cancelAnimationFrame(handle),
  setTimer: (run, delayMs) => window.setTimeout(run, delayMs),
  clearTimer: (handle) => window.clearTimeout(handle),
};

/** A clock that only moves when a test tells it to. */
export interface ManualClock extends MotionClock {
  /**
   * Moves time forward by `ms`, firing timers in time order and a frame
   * every `frameMs` along the way, as a browser would. A timer due at the
   * same moment as a frame runs first.
   */
  advance(ms: number): void;
  /** Moves forward until no frames or timers are pending, up to `limitMs`. */
  runUntilIdle(limitMs?: number): void;
  /** The gap between frames, 1000 / 60 by default. */
  frameMs: number;
}

interface Pending {
  handle: number;
  at: number;
  run: () => void;
}

/**
 * Creates a manual clock. Frames land every `frameMs` from the start
 * time; a frame callback sees that frame's time, and a frame that a
 * callback requests runs on the following frame, never the same one.
 */
export function createManualClock(
  options: { start?: number; frameMs?: number } = {},
): ManualClock {
  let time = options.start ?? 0;
  let lastFrame = time;
  let nextHandle = 1;
  let frames = new Map<number, (time: number) => void>();
  const timers: Pending[] = [];

  const clock: ManualClock = {
    frameMs: options.frameMs ?? 1000 / 60,
    now: () => time,
    requestFrame(run) {
      const handle = nextHandle++;
      frames.set(handle, run);
      return handle;
    },
    cancelFrame(handle) {
      frames.delete(handle);
    },
    setTimer(run, delayMs) {
      const handle = nextHandle++;
      timers.push({ handle, at: time + Math.max(0, delayMs), run });
      return handle;
    },
    clearTimer(handle) {
      const index = timers.findIndex((timer) => timer.handle === handle);
      if (index >= 0) timers.splice(index, 1);
    },
    advance(ms) {
      const end = time + ms;
      while (time < end) {
        const nextFrame = lastFrame + clock.frameMs;
        const nextTimer = earliest(timers);
        const step = Math.min(nextFrame, nextTimer?.at ?? nextFrame);
        if (step > end) {
          time = end;
          break;
        }
        time = step;
        if (nextTimer && nextTimer.at <= time) {
          timers.splice(timers.indexOf(nextTimer), 1);
          nextTimer.run();
          continue;
        }
        lastFrame = time;
        const due = frames;
        frames = new Map();
        for (const run of due.values()) run(time);
      }
    },
    runUntilIdle(limitMs = 10_000) {
      const end = time + limitMs;
      while ((frames.size > 0 || timers.length > 0) && time < end) {
        clock.advance(clock.frameMs);
      }
    },
  };
  return clock;
}

function earliest(timers: Pending[]): Pending | undefined {
  let first: Pending | undefined;
  for (const timer of timers) {
    if (!first || timer.at < first.at) first = timer;
  }
  return first;
}
