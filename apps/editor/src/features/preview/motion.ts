// Preview moves with the editor's shared motion tokens, so its timings,
// curves and springs are the same as everywhere else, and it honours the
// editor's own reduced-motion setting as well as the system's.

import { springs as foundationSprings } from "@/motion";

export { durations, easings, seconds, useReducedMotion } from "@/motion";

/** Springs for things that move with intent. */
export const springs = {
  panel: { type: "spring", ...foundationSprings.panel },
  layout: { type: "spring", ...foundationSprings.layout },
  cursor: { type: "spring", ...foundationSprings.cursor },
} as const;
