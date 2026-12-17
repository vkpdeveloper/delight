import type { TargetAndTransition } from "motion/react";

/** Enter and exit targets for a `motion` element. */
export interface MotionPreset {
  initial: TargetAndTransition;
  animate: TargetAndTransition;
  exit: TargetAndTransition;
}

/** Things that come and go: islands and panels, drawers, sheets, popovers. */
export type PresenceKind = "panel" | "drawer" | "sheet" | "popover";

/** The edge a panel or drawer comes from, or the side a popover opens on. */
export type PresenceSide = "left" | "right" | "top" | "bottom";
