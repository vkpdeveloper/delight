import type { Rect } from "@delight/protocol";
import { isReducedMotion } from "./reduced-motion";
import { springEasing, supportsLinearEasing } from "./spring";
import { cssEasing, easings, springs } from "./tokens";

/**
 * FLIP for elements that change position or size: measure where the
 * element was, let it jump to its new place, then play a transform from
 * the old place back to none. Only `transform` animates, on the
 * compositor through Web Animations, so layout is read once and never
 * thrashed, and input is never blocked.
 */

/** The offset and scale that put an element back where it was. */
export interface LayoutDelta {
  x: number;
  y: number;
  scaleX: number;
  scaleY: number;
}

export interface LayoutOptions {
  /**
   * `position` (the default) glides position only, so text never
   * stretches; `both` also eases a size change with scale.
   */
  mode?: "position" | "both";
  /**
   * The zoom of the layer the element sits in, for canvas nodes measured
   * in screen pixels inside a scaled world. Defaults to 1.
   */
  zoom?: number;
  /** Overrides the reduced-motion check. */
  reduced?: boolean;
}

/** A playing layout animation, or nothing when no move was needed. */
export interface LayoutAnimation {
  finished: Promise<void>;
  cancel(): void;
}

/** Measures an element before a layout change, in screen pixels. */
export function captureLayout(element: Element): Rect {
  const box = element.getBoundingClientRect();
  return { x: box.left, y: box.top, width: box.width, height: box.height };
}

/**
 * The transform that takes an element from `last` back to `first`, both
 * measured in the same space, divided by `zoom` to land in the element's
 * own units. With `mode: "both"` the element must scale about its centre,
 * the default transform origin.
 */
export function flipDelta(
  first: Rect,
  last: Rect,
  options: Pick<LayoutOptions, "mode" | "zoom"> = {},
): LayoutDelta {
  const zoom = options.zoom ?? 1;
  if (options.mode !== "both") {
    return {
      x: (first.x - last.x) / zoom,
      y: (first.y - last.y) / zoom,
      scaleX: 1,
      scaleY: 1,
    };
  }
  // Scale happens about the element's centre, so the move is centre to
  // centre.
  const centre = (rect: Rect) => ({
    x: rect.x + rect.width / 2,
    y: rect.y + rect.height / 2,
  });
  const from = centre(first);
  const to = centre(last);
  return {
    x: (from.x - to.x) / zoom,
    y: (from.y - to.y) / zoom,
    scaleX: last.width > 0 ? first.width / last.width : 1,
    scaleY: last.height > 0 ? first.height / last.height : 1,
  };
}

function isNoMove(delta: LayoutDelta): boolean {
  return (
    Math.abs(delta.x) < 0.5 &&
    Math.abs(delta.y) < 0.5 &&
    Math.abs(delta.scaleX - 1) < 0.005 &&
    Math.abs(delta.scaleY - 1) < 0.005
  );
}

function transformOf(delta: LayoutDelta): string {
  const move = `translate(${delta.x}px, ${delta.y}px)`;
  if (delta.scaleX === 1 && delta.scaleY === 1) return move;
  return `${move} scale(${delta.scaleX}, ${delta.scaleY})`;
}

/** The layout spring as a Web Animations timing. */
function layoutTiming(): { easing: string; duration: number } {
  if (supportsLinearEasing()) {
    const spring = springEasing(springs.layout);
    return { easing: spring.easing, duration: spring.durationMs };
  }
  return { easing: cssEasing(easings.standard), duration: 280 };
}

/**
 * Plays `delta` back to rest on `element`. The animation adds to whatever
 * transform the element already has, so it works on canvas nodes that
 * are placed with a transform of their own.
 */
export function playLayoutDelta(
  element: Element,
  delta: LayoutDelta,
  options: Pick<LayoutOptions, "reduced"> = {},
): LayoutAnimation | null {
  const reduced = options.reduced ?? isReducedMotion();
  if (reduced || isNoMove(delta) || typeof element.animate !== "function") {
    return null;
  }
  const rest: LayoutDelta = { x: 0, y: 0, scaleX: 1, scaleY: 1 };
  const timing = layoutTiming();
  const animation = element.animate(
    [{ transform: transformOf(delta) }, { transform: transformOf(rest) }],
    { ...timing, composite: "add" },
  );
  return {
    finished: animation.finished.then(
      () => undefined,
      () => undefined,
    ),
    cancel: () => animation.cancel(),
  };
}

/**
 * Animates an element that has already moved: `first` is what
 * `captureLayout` returned before the change. Call it after the new
 * layout is in the DOM and before the next paint, for example in a
 * layout effect.
 */
export function animateLayout(
  element: Element,
  first: Rect,
  options: LayoutOptions = {},
): LayoutAnimation | null {
  const reduced = options.reduced ?? isReducedMotion();
  if (reduced) return null;
  const last = captureLayout(element);
  return playLayoutDelta(element, flipDelta(first, last, options), {
    reduced,
  });
}

/**
 * Glides a node that someone else moved from `from` to `to`, both in the
 * node's own (world) units, without measuring the DOM. The node should
 * already be drawn at `to`.
 */
export function glideElement(
  element: Element,
  from: Rect,
  to: Rect,
  options: Omit<LayoutOptions, "zoom"> = {},
): LayoutAnimation | null {
  return playLayoutDelta(element, flipDelta(from, to, options), options);
}
