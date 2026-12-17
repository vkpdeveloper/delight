// Motion values for the inspector. These are local stand-ins named exactly
// as the motion foundation's tokens (W1-11, `src/motion/tokens.ts`); once
// that merges, this file re-exports from there instead.

/** Durations in milliseconds. */
export const durations = {
  instant: 0,
  fast: 120,
  base: 180,
  slow: 280,
} as const;

/** Cubic bezier easings. */
export const easings = {
  standard: [0.2, 0, 0, 1],
  emphasized: [0.2, 0.8, 0.2, 1],
  exit: [0.4, 0, 1, 1],
} as const;

/** Springs for panels, layout changes and agent cursors. */
export const springs = {
  panel: { type: "spring", stiffness: 420, damping: 40, mass: 1 },
  layout: { type: "spring", stiffness: 500, damping: 45, mass: 1 },
  cursor: { type: "spring", stiffness: 300, damping: 35, mass: 1 },
} as const;

/** A duration token in seconds, as `motion` expects. */
export function seconds(ms: number): number {
  return ms / 1000;
}
