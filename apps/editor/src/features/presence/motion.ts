// Motion tokens and the reduced-motion hook for presence. These carry the
// names of the shared motion foundation (W1-11) so W2-11 can switch the
// imports to `@/motion` once it has merged, without changing any values.

import { useSyncExternalStore } from "react";

/** Durations in milliseconds. */
export const durations = {
  instant: 0,
  fast: 120,
  base: 180,
  slow: 280,
} as const;

/** Cubic bezier easings. */
export const easings = {
  standard: [0.2, 0.8, 0.2, 1],
  emphasized: [0.3, 0, 0, 1],
  exit: [0.4, 0, 1, 1],
} as const;

/** Springs. The cursor spring is critically damped, so it never overshoots. */
export const springs = {
  panel: { stiffness: 420, damping: 40 },
  layout: { stiffness: 520, damping: 46 },
  /** Natural frequency in rad/s and the time by which it always lands. */
  cursor: { omega: 32, settleMs: 280 },
} as const;

const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function canMatchMedia(): boolean {
  return (
    typeof window !== "undefined" && typeof window.matchMedia === "function"
  );
}

function subscribeReducedMotion(onChange: () => void): () => void {
  if (!canMatchMedia()) {
    return () => {};
  }
  const query = window.matchMedia(REDUCED_MOTION_QUERY);
  query.addEventListener("change", onChange);
  return () => query.removeEventListener("change", onChange);
}

function readReducedMotion(): boolean {
  return canMatchMedia() && window.matchMedia(REDUCED_MOTION_QUERY).matches;
}

function serverReducedMotion(): boolean {
  return false;
}

/**
 * Whether motion should be reduced. `override` wins when given, so the
 * editor's "agent animation off" preference and tests can force either way.
 */
export function useReducedMotion(override?: boolean): boolean {
  const system = useSyncExternalStore(
    subscribeReducedMotion,
    readReducedMotion,
    serverReducedMotion,
  );
  return override ?? system;
}
