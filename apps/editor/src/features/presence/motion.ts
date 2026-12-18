// Motion tokens and the reduced-motion hook for presence, from the editor's
// shared motion foundation, so presence moves like everything else and
// honours the editor's own reduced-motion setting as well as the system's.

import {
  durations,
  easings,
  useReducedMotion as useMotionPreference,
} from "@/motion";

export { durations, easings };

/** Springs. The cursor spring is critically damped, so it never overshoots. */
export const springs = {
  panel: { stiffness: 520, damping: 45.7 },
  layout: { stiffness: 400, damping: 40.1 },
  /** Natural frequency in rad/s and the time by which it always lands. */
  cursor: { omega: 32, settleMs: 280 },
} as const;

/**
 * Whether motion should be reduced. `override` wins when given, so the
 * editor's "agent animation off" preference and tests can force either way.
 */
export function useReducedMotion(override?: boolean): boolean {
  const preference = useMotionPreference();
  return override ?? preference;
}
