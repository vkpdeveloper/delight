// A manual clock for tests: time moves only when the test advances it, one
// 16 ms frame at a time, with timers firing before the frame at the same time.

import type { FrameScheduler } from "./types";

export interface ManualScheduler extends FrameScheduler {
  /** Moves time forward by `ms`, running due timers and every frame. */
  advance(ms: number, frameMs?: number): void;
  /** Frames waiting for the next tick. */
  pendingFrames(): number;
}

export function createManualScheduler(start = 0): ManualScheduler {
  let time = start;
  let nextHandle = 1;
  const frames = new Map<number, (time: number) => void>();
  const timers = new Map<number, { at: number; callback: () => void }>();

  function runTimers(): void {
    const due = Array.from(timers.entries())
      .filter(([, timer]) => timer.at <= time)
      .sort((a, b) => a[1].at - b[1].at || a[0] - b[0]);
    for (const [handle, timer] of due) {
      if (timers.delete(handle)) {
        timer.callback();
      }
    }
  }

  function runFrames(): void {
    const due = Array.from(frames.entries());
    frames.clear();
    for (const [, callback] of due) {
      callback(time);
    }
  }

  return {
    now: () => time,
    requestFrame(callback) {
      const handle = nextHandle++;
      frames.set(handle, callback);
      return handle;
    },
    cancelFrame(handle) {
      frames.delete(handle);
    },
    setTimeout(callback, ms) {
      const handle = nextHandle++;
      timers.set(handle, { at: time + ms, callback });
      return handle;
    },
    clearTimeout(handle) {
      timers.delete(handle);
    },
    advance(ms, frameMs = 16) {
      const end = time + ms;
      while (time < end) {
        time = Math.min(end, time + frameMs);
        runTimers();
        runFrames();
      }
    },
    pendingFrames: () => frames.size,
  };
}
