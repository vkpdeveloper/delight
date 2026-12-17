// Local motion constants until the motion foundation (W1-11) merges. The
// names match its tokens exactly, so switching to `@/motion/tokens` later is
// an import change only.

import type { Transition } from "motion/react";

/** Durations in milliseconds. */
export const duration = {
  instant: 0,
  fast: 120,
  base: 180,
  slow: 280,
} as const;

/** Cubic-bezier easings. */
export const easing = {
  standard: [0.2, 0, 0, 1],
  emphasized: [0.2, 0.8, 0.2, 1],
  exit: [0.4, 0, 1, 1],
} as const satisfies Record<string, readonly [number, number, number, number]>;

/** Springs, critically damped so nothing overshoots. */
export const spring = {
  panel: { type: "spring", stiffness: 420, damping: 41, mass: 1 },
  layout: { type: "spring", stiffness: 520, damping: 46, mass: 1 },
  cursor: { type: "spring", stiffness: 380, damping: 39, mass: 1 },
} as const satisfies Record<string, Transition>;

const seconds = (ms: number) => ms / 1000;

/** A tween with one of the tokens, or an instant change under reduced motion. */
export function tween(
  reduced: boolean,
  ms: number = duration.base,
  ease: keyof typeof easing = "standard",
): Transition {
  if (reduced) {
    return { duration: 0 };
  }
  return { duration: seconds(ms), ease: [...easing[ease]] };
}

/** Section expand and collapse: height and opacity, or a cross-fade. */
export function sectionMotion(reduced: boolean) {
  if (reduced) {
    return {
      initial: { opacity: 0 },
      animate: { opacity: 1 },
      exit: { opacity: 0 },
      transition: { duration: seconds(duration.fast) },
    };
  }
  return {
    initial: { height: 0, opacity: 0 },
    animate: { height: "auto", opacity: 1 },
    exit: { height: 0, opacity: 0 },
    transition: tween(false, duration.base, "emphasized"),
  };
}

/** A drawer that slides in from the right edge of its panel. */
export function drawerMotion(reduced: boolean) {
  if (reduced) {
    return {
      initial: { opacity: 0 },
      animate: { opacity: 1 },
      exit: { opacity: 0 },
      transition: { duration: seconds(duration.fast) },
    };
  }
  return {
    initial: { opacity: 0, x: 24 },
    animate: { opacity: 1, x: 0 },
    exit: {
      opacity: 0,
      x: 24,
      transition: tween(false, duration.fast, "exit"),
    },
    transition: spring.panel,
  };
}

/** Rows that reorder glide with a transform-only layout animation. */
export function listLayoutTransition(reduced: boolean): Transition {
  return reduced ? { duration: 0 } : spring.layout;
}
