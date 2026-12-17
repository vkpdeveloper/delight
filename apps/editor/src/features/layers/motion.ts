// Local copies of the W1-11 motion tokens, with the same names, until
// `src/motion` merges and replaces them.

/** Durations in milliseconds. */
export const durations = {
  instant: 0,
  fast: 120,
  base: 180,
  slow: 280,
} as const;

type Bezier = [number, number, number, number];

/** Cubic bezier easings. `standard` is the Delight ease. */
export const easings: Record<"standard" | "emphasized" | "exit", Bezier> = {
  standard: [0.2, 0.8, 0.2, 1],
  emphasized: [0.3, 0, 0, 1],
  exit: [0.4, 0, 1, 1],
};

/** How long a row keeps an agent's tint after the agent changed it. */
export const AGENT_TINT_MS = 2400;

/** Seconds, as `motion` expects. */
export function seconds(ms: number): number {
  return ms / 1000;
}
