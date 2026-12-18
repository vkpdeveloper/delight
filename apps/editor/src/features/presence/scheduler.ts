import type { FrameScheduler } from "./types";

/** Frames from `requestAnimationFrame`, time from `performance.now()`. */
export const browserScheduler: FrameScheduler = {
  now: () => performance.now(),
  requestFrame: (callback) => window.requestAnimationFrame(callback),
  cancelFrame: (handle) => window.cancelAnimationFrame(handle),
  setTimeout: (callback, ms) => window.setTimeout(callback, ms),
  clearTimeout: (handle) => window.clearTimeout(handle),
};
