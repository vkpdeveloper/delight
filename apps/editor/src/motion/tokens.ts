/**
 * Delight's motion tokens. Every animation in the editor takes its timing
 * from here, and `motion.css` carries the same values as CSS custom
 * properties for CSS transitions. A test keeps the two files in step.
 */

/** Durations in milliseconds. */
export const durations = {
  /** No animation: the change shows on the next frame. */
  instant: 0,
  /** Hover, press and small state changes. */
  fast: 120,
  /** Elements arriving and short moves. */
  base: 180,
  /** Panels, drawers and longer moves. */
  slow: 280,
} as const;

export type DurationToken = keyof typeof durations;

/** A cubic Bézier curve as its four control values. */
export type CubicBezier = readonly [number, number, number, number];

/** Easing curves for timed (non-spring) animation. */
export const easings = {
  /** Delight's everyday curve: quick start, long gentle settle. */
  standard: [0.2, 0.8, 0.2, 1],
  /** For something the person should notice, such as a sheet arriving. */
  emphasized: [0.05, 0.7, 0.1, 1],
  /** For things leaving: starts slowly and gets out of the way. */
  exit: [0.4, 0, 1, 1],
} as const satisfies Record<string, CubicBezier>;

export type EasingToken = keyof typeof easings;

/**
 * A physical spring. Every Delight spring is critically damped or a
 * little over, so nothing bounces or overshoots its target.
 */
export interface SpringToken {
  stiffness: number;
  damping: number;
  mass: number;
}

/** Springs for motion that follows a target rather than a fixed time. */
export const springs = {
  /** Panels, islands and drawers opening, closing and collapsing. */
  panel: { stiffness: 520, damping: 45.7, mass: 1 },
  /** Elements gliding to a new position or size on the canvas. */
  layout: { stiffness: 400, damping: 40.1, mass: 1 },
  /** An agent's cursor travelling to where it works. */
  cursor: { stiffness: 700, damping: 53, mass: 1 },
} as const satisfies Record<string, SpringToken>;

export type SpringName = keyof typeof springs;

/**
 * How long an agent's cursor takes to land, whatever the distance: short
 * hops land at `minMs`, and anything `fullDistance` pixels or further away
 * lands at `maxMs`, so the cursor always leads the change it announces.
 */
export const cursorTravel = {
  minMs: 160,
  maxMs: 260,
  fullDistance: 800,
  /** The cursor has landed once it is this close, in pixels. */
  landDistance: 0.5,
} as const;

/**
 * Agent writes, from the design system: content fades in over 200 ms, and
 * the outline that marked the element's final bounds fades out about
 * 600 ms after the agent's last write to it.
 */
export const agentTimings = {
  /** The longest the change waits for the cursor after its patch. */
  maxLeadMs: 80,
  contentFadeMs: 200,
  outlineHoldMs: 600,
  outlineFadeMs: 200,
  workingDotsMs: 1400,
} as const;

/** Popovers, menus and tooltips fade and rise 4px; closing is quicker. */
export const popoverTimings = {
  enterMs: 150,
  exitMs: 100,
  rise: 4,
} as const;

/** Milliseconds to seconds, which is what `motion/react` transitions take. */
export function seconds(ms: number): number {
  return ms / 1000;
}

/** A curve as CSS: `cubic-bezier(0.2, 0.8, 0.2, 1)`. */
export function cssEasing(curve: CubicBezier): string {
  return `cubic-bezier(${curve.join(", ")})`;
}

/** The damping at which a spring stops overshooting. */
export function criticalDamping(
  spring: Omit<SpringToken, "damping">,
): number {
  return 2 * Math.sqrt(spring.stiffness * spring.mass);
}
