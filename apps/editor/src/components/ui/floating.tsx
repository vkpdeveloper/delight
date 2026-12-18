// Floating surfaces the editor positions itself rather than through Base UI:
// the actor details card, the layer and page menus, the delete page dialog.
// They render into <body>, so a panel's overflow, an island's transform or
// a virtualized row's stacking context can never clip them or paint over
// them, and they stay inside the window: a box flips to the other side of
// its anchor when there is no room and slides along it otherwise.

import {
  type CSSProperties,
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { createPortal } from "react-dom";

/** Space kept free between a floating box and the window's edges. */
export const VIEWPORT_PADDING = 8;

export interface AnchorBox {
  top: number;
  left: number;
  width: number;
  height: number;
}

export interface FloatingSize {
  width: number;
  height: number;
}

export type FloatingSide = "top" | "bottom";

export interface PlaceOptions {
  /** The side of the anchor the box prefers. */
  side?: FloatingSide;
  /** Line the box up with the anchor's start (left) or end (right) edge. */
  align?: "start" | "end";
  /** The gap between the anchor and the box. */
  offset?: number;
  /** Space kept free at the window's edges. */
  padding?: number;
}

export interface Placement {
  top: number;
  left: number;
  side: FloatingSide;
}

function clamp(value: number, min: number, max: number): number {
  return max < min ? min : Math.min(Math.max(value, min), max);
}

/**
 * Where a box of `size` goes next to `anchor`, in window coordinates. It
 * takes the preferred side when it fits, flips when only the other side
 * has room, and is then nudged so it stays at least `padding` inside the
 * window on every edge.
 */
export function placeFloating(
  anchor: AnchorBox,
  size: FloatingSize,
  viewport: FloatingSize,
  {
    side = "bottom",
    align = "start",
    offset = 4,
    padding = VIEWPORT_PADDING,
  }: PlaceOptions = {},
): Placement {
  const below = anchor.top + anchor.height + offset;
  const above = anchor.top - offset - size.height;
  const roomBelow = viewport.height - padding - below;
  const roomAbove = anchor.top - offset - padding;
  let chosen = side;
  if (side === "bottom" && size.height > roomBelow && roomAbove > roomBelow) {
    chosen = "top";
  } else if (
    side === "top" &&
    size.height > roomAbove &&
    roomBelow > roomAbove
  ) {
    chosen = "bottom";
  }
  const top = clamp(
    chosen === "bottom" ? below : above,
    padding,
    viewport.height - padding - size.height,
  );
  const wanted =
    align === "start" ? anchor.left : anchor.left + anchor.width - size.width;
  const left = clamp(wanted, padding, viewport.width - padding - size.width);
  return { top, left, side: chosen };
}

function samePlacement(a: Placement | undefined, b: Placement): boolean {
  return (
    a !== undefined && a.top === b.top && a.left === b.left && a.side === b.side
  );
}

export interface FloatingPosition {
  /** Fixed position in the window; hidden until the box has been measured. */
  style: CSSProperties;
  /** The side the box ended up on. */
  side: FloatingSide;
}

/**
 * Keeps a fixed floating box (`ref`) next to its anchor while it is open. The
 * anchor is read every frame, so the box follows rows that glide, panels
 * that scroll and cursors that travel, and a resized window or a box that
 * grows is placed again. Nothing is written unless the placement changes.
 */
export function useFloatingPosition(
  ref: RefObject<HTMLElement | null>,
  open: boolean,
  anchor: () => AnchorBox | undefined,
  options: PlaceOptions = {},
): FloatingPosition {
  const [placement, setPlacement] = useState<Placement>();
  const anchorRef = useRef(anchor);
  anchorRef.current = anchor;
  const { side, align, offset, padding } = options;

  useLayoutEffect(() => {
    if (!open) {
      return undefined;
    }
    const update = () => {
      const box = ref.current;
      const at = anchorRef.current();
      if (box === null || at === undefined) {
        return;
      }
      const next = placeFloating(
        at,
        { width: box.offsetWidth, height: box.offsetHeight },
        { width: window.innerWidth, height: window.innerHeight },
        { side, align, offset, padding },
      );
      // Written straight away as well, so the box is placed and visible
      // before any effect runs: a menu moves focus into itself on mount,
      // and a hidden element can't take focus.
      box.style.top = `${next.top}px`;
      box.style.left = `${next.left}px`;
      box.style.visibility = "";
      setPlacement((previous) =>
        samePlacement(previous, next) ? previous : next,
      );
    };
    update();
    let frame = 0;
    const tick = () => {
      update();
      frame = window.requestAnimationFrame(tick);
    };
    frame = window.requestAnimationFrame(tick);
    return () => window.cancelAnimationFrame(frame);
  }, [ref, open, side, align, offset, padding]);

  return {
    style:
      open && placement !== undefined
        ? { position: "fixed", top: placement.top, left: placement.left }
        : { position: "fixed", top: 0, left: 0, visibility: "hidden" },
    side: placement?.side ?? side ?? "bottom",
  };
}

/** The bounds of an element, or undefined while it isn't mounted. */
export function boxOf(
  element: RefObject<HTMLElement | null>,
): () => AnchorBox | undefined {
  return () => element.current?.getBoundingClientRect();
}

/** A zero-size anchor at a point in the window, for menus opened by a click. */
export function pointBox(x: number, y: number): AnchorBox {
  return { top: y, left: x, width: 0, height: 0 };
}

/**
 * Whether the panel a floating box belongs to is showing. A box rendered
 * into <body> no longer hides along with its panel, so a panel that can
 * hide (an island) says so here, and its boxes close or stay out of sight.
 */
export const FloatingHostOpen = createContext(true);

/** Calls `close` when the panel the box belongs to hides. */
export function useCloseWithHost(close: () => void): void {
  const open = useContext(FloatingHostOpen);
  const closeRef = useRef(close);
  closeRef.current = close;
  useEffect(() => {
    if (!open) {
      closeRef.current();
    }
  }, [open]);
}

/**
 * Renders into <body>, above the editor shell, so nothing inside a panel
 * can clip the content or stack on top of it. The editor theme is a class
 * on <html>, so portalled content keeps the current theme. Nothing renders
 * while the panel the content belongs to is hidden.
 */
export function FloatingPortal({ children }: { children: ReactNode }) {
  const hostOpen = useContext(FloatingHostOpen);
  if (!hostOpen || typeof document === "undefined") {
    return null;
  }
  return createPortal(children, document.body);
}
