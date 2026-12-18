// The library panel moves with the editor's shared motion tokens, so its
// timings, curves and springs are the same as everywhere else.

import type { Transition } from "motion/react";
import { durations, easings, springTransition } from "@/motion";

/** Durations in milliseconds. */
export const duration = durations;

/** Cubic-bezier easings. */
export const easing = easings;

/** Springs, critically damped so nothing overshoots. */
export const spring = {
  panel: springTransition("panel"),
  layout: springTransition("layout"),
  cursor: springTransition("cursor"),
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
