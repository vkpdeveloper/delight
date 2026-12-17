// Local motion values, named exactly as the motion foundation's tokens
// (W1-11, `motion/tokens.ts`) so this feature can switch to them once that
// lands without changing any call site.

import { useEffect, useState } from "react";

/** Durations in milliseconds. */
export const durations = {
  instant: 0,
  fast: 120,
  base: 180,
  slow: 280,
} as const;

/** Cubic bezier easings. `standard` is the Delight ease. */
export const easings = {
  standard: [0.2, 0.8, 0.2, 1],
  emphasized: [0.3, 0, 0, 1],
  exit: [0.4, 0, 1, 1],
} as const;

/** Springs for things that move with intent. */
export const springs = {
  panel: { type: "spring", stiffness: 420, damping: 40, mass: 1 },
  layout: { type: "spring", stiffness: 520, damping: 46, mass: 1 },
  cursor: { type: "spring", stiffness: 300, damping: 35, mass: 1 },
} as const;

/** Seconds, as the motion package takes them. */
export function seconds(milliseconds: number): number {
  return milliseconds / 1000;
}

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function prefersReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  if (typeof window.matchMedia !== "function") return false;
  return window.matchMedia(REDUCED_MOTION).matches;
}

/**
 * Whether the person asked for reduced motion. Every transition in this
 * feature becomes an instant change or a short cross-fade when it is set.
 */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(prefersReducedMotion);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(REDUCED_MOTION);
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);
  return reduced;
}
