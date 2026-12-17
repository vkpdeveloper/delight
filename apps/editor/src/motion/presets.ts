import type { TargetAndTransition, Transition } from "motion/react";
import {
  agentTimings,
  durations,
  easings,
  popoverTimings,
  seconds,
  springs,
} from "./tokens";
import type { MotionPreset, PresenceKind, PresenceSide } from "./types";

/**
 * Ready-made `motion/react` props for each kind of movement in the editor.
 * Each takes `reduced` and, when it is true, returns the reduced variant:
 * opacity only, applied at once. Only transform and opacity animate.
 */

/** The instant change used whenever motion is reduced. */
export const instantTransition: Transition = { duration: 0 };

/** A spring token as a `motion/react` transition. */
export function springTransition(name: keyof typeof springs): Transition {
  return { type: "spring", ...springs[name] };
}

/** A timed transition from the duration and easing tokens. */
export function tweenTransition(
  ms: number,
  ease: keyof typeof easings = "standard",
): Transition {
  return { type: "tween", duration: seconds(ms), ease: easings[ease] };
}

const fade = { opacity: 0 };
const shown = { opacity: 1 };

function reducedPreset(): MotionPreset {
  return {
    initial: { ...fade },
    animate: { ...shown, transition: instantTransition },
    exit: { ...fade, transition: instantTransition },
  };
}

/** How far each kind travels as it enters, away from where it rests. */
function offset(
  kind: PresenceKind,
  side: PresenceSide,
): { x?: number | string; y?: number | string } {
  const sign = side === "left" || side === "top" ? -1 : 1;
  const horizontal = side === "left" || side === "right";
  switch (kind) {
    case "panel":
      return horizontal ? { x: sign * 12 } : { y: sign * 12 };
    case "drawer":
      return horizontal ? { x: `${sign * 100}%` } : { y: `${sign * 100}%` };
    case "sheet":
      return { y: "100%" };
    case "popover":
      // A popover rises towards its anchor: it starts on the far side.
      return horizontal
        ? { x: -sign * popoverTimings.rise }
        : { y: -sign * popoverTimings.rise };
  }
}

function defaultSide(kind: PresenceKind): PresenceSide {
  if (kind === "sheet") return "bottom";
  if (kind === "popover") return "bottom";
  return "left";
}

/**
 * Enter and exit for something that appears and disappears. Panels and
 * drawers slide on the panel spring and fade quickly; sheets rise from the
 * bottom; popovers fade and rise 4px over 150 ms and close in 100 ms.
 */
export function presenceMotion(
  kind: PresenceKind,
  options: { side?: PresenceSide; reduced: boolean },
): MotionPreset {
  if (options.reduced) return reducedPreset();
  const away = offset(kind, options.side ?? defaultSide(kind));
  const rest = { x: 0, y: 0 };
  if (kind === "popover") {
    return {
      initial: { ...fade, ...away },
      animate: {
        ...shown,
        ...rest,
        transition: tweenTransition(popoverTimings.enterMs),
      },
      exit: {
        ...fade,
        ...away,
        transition: tweenTransition(popoverTimings.exitMs, "exit"),
      },
    };
  }
  return {
    initial: { ...fade, ...away },
    animate: {
      ...shown,
      ...rest,
      transition: {
        type: "spring",
        ...springs.panel,
        opacity: tweenTransition(durations.fast),
      },
    },
    exit: {
      ...fade,
      ...away,
      transition: {
        type: "tween",
        duration: seconds(durations.base),
        ease: easings.exit,
        opacity: tweenTransition(durations.fast, "exit"),
      },
    },
  };
}

/**
 * A node arriving on the canvas: it fades in over 200 ms from a slightly
 * smaller scale, in place, so nothing around it shifts. Its exit is the
 * fade a deleted node leaves with.
 */
export function arrive(options: { reduced: boolean }): MotionPreset {
  if (options.reduced) return reducedPreset();
  return {
    initial: { opacity: 0, scale: 0.96 },
    animate: {
      opacity: 1,
      scale: 1,
      transition: tweenTransition(agentTimings.contentFadeMs),
    },
    exit: {
      opacity: 0,
      scale: 0.98,
      transition: tweenTransition(durations.base, "exit"),
    },
  };
}

/** A node leaving the canvas: it fades out where it was. */
export function leave(options: { reduced: boolean }): TargetAndTransition {
  return arrive(options).exit;
}

/**
 * The transition for a node that someone else moved or resized: it glides
 * there on the layout spring. Use with `layout` on a `motion` element, or
 * with `glide` and `animateLayout` for elements inside the zoomed canvas.
 */
export function glide(options: { reduced: boolean }): Transition {
  return options.reduced ? instantTransition : springTransition("layout");
}
