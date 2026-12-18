import { useEffect, useRef } from "react";
import type { CanvasInsets } from "@/shell/canvas-contract";
import { useEditor } from "@/shell/context";

/**
 * Keeps what the person is looking at in view while the space around the
 * canvas changes: the host app resizes its browser pane, a drawer opens
 * over the canvas, or the phone's bottom sheet rises. The selection stays
 * visible, or with nothing selected, the artboard that showed most before
 * the change. Zoom never changes here; the canvas only pans, and only when
 * the target would otherwise be hidden.
 */

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** How long a window resize must pause before the canvas follows it. */
export const RESIZE_SETTLE_MS = 120;

/** The part of the window the chrome leaves for the canvas. */
export function canvasArea(
  width: number,
  height: number,
  insets: CanvasInsets,
): Box {
  return {
    x: insets.left,
    y: insets.top,
    width: Math.max(0, width - insets.left - insets.right),
    height: Math.max(0, height - insets.top - insets.bottom),
  };
}

/** The share of `box` that lies inside `area`, from 0 to 1. */
export function visibleShare(box: Box, area: Box): number {
  const total = box.width * box.height;
  if (total <= 0) return 0;
  const width =
    Math.min(box.x + box.width, area.x + area.width) - Math.max(box.x, area.x);
  const height =
    Math.min(box.y + box.height, area.y + area.height) -
    Math.max(box.y, area.y);
  if (width <= 0 || height <= 0) return 0;
  return Math.min(1, (width * height) / total);
}

/** The id of the candidate with the most of itself shown in `area`. */
export function mostVisible(
  candidates: readonly { id: string; box: Box }[],
  area: Box,
): string | null {
  let best: string | null = null;
  let bestArea = 0;
  for (const { id, box } of candidates) {
    const shown = visibleShare(box, area) * box.width * box.height;
    if (shown > bestArea) {
      best = id;
      bestArea = shown;
    }
  }
  return best;
}

/**
 * What to keep in view after a change: the first selected layer, or the
 * artboard that showed most before it. Null when there is nothing to keep.
 */
export function keepTarget(
  selection: readonly string[],
  anchor: string | null,
): string | null {
  return selection[0] ?? anchor;
}

function escapeId(id: string): string {
  if (typeof CSS !== "undefined" && typeof CSS.escape === "function") {
    return CSS.escape(id);
  }
  return id.replace(/["\\]/g, "\\$&");
}

function toBox(rect: DOMRect): Box {
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
}

/** The element the canvas draws for a layer or artboard, if it is in the DOM. */
function elementFor(id: string): Element | null {
  const escaped = escapeId(id);
  return document.querySelector(
    `#canvas [data-node-id="${escaped}"], #canvas [data-artboard-id="${escaped}"]`,
  );
}

/** Artboards the canvas has drawn as HTML, with their boxes on screen. */
function artboardBoxes(): { id: string; box: Box }[] {
  const out: { id: string; box: Box }[] = [];
  const seen = new Set<string>();
  for (const element of document.querySelectorAll<HTMLElement>(
    "#canvas [data-artboard-id], #canvas .delight-artboard[data-node-id]",
  )) {
    const id = element.dataset.artboardId ?? element.dataset.nodeId;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, box: toBox(element.getBoundingClientRect()) });
  }
  return out;
}

function onNextFrame(run: () => void): () => void {
  if (typeof requestAnimationFrame === "function") {
    const frame = requestAnimationFrame(run);
    return () => cancelAnimationFrame(frame);
  }
  const timer = setTimeout(run, 0);
  return () => clearTimeout(timer);
}

/** A selected layer counts as in view once nearly all of it shows. */
const IN_VIEW = 0.98;

/**
 * Whether the canvas should pan to bring `box` back into `area`. A
 * selection must show almost whole. With nothing selected, the artboard the
 * person was looking at only needs to stay clearly on screen: half of it
 * showing, or half the canvas filled by it, since a large artboard can never
 * fit whole and recentring it on every drawer would jump around.
 */
export function needsReveal(box: Box, area: Box, selected: boolean): boolean {
  const share = visibleShare(box, area);
  if (selected) return share < IN_VIEW;
  const areaSize = area.width * area.height;
  const filled = areaSize > 0 ? (share * box.width * box.height) / areaSize : 0;
  return share < 0.5 && filled < 0.5;
}

export function useKeepInView(insets: CanvasInsets): void {
  const { store, canvas } = useEditor();
  const areaRef = useRef<Box | null>(null);
  const anchorRef = useRef<string | null>(null);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const insetsRef = useRef(insets);
  insetsRef.current = insets;

  useEffect(() => {
    const currentArea = () =>
      canvasArea(window.innerWidth, window.innerHeight, insetsRef.current);

    // Before anything moves: remember the artboard the person was looking
    // at, measured against the area as it was.
    const begin = () => {
      const before = areaRef.current ?? currentArea();
      anchorRef.current = mostVisible(artboardBoxes(), before);
    };

    const settle = () => {
      timerRef.current = null;
      const area = currentArea();
      areaRef.current = area;
      const state = store.get();
      if (state.following || state.presenting || state.mode === "preview") {
        return;
      }
      const target = keepTarget(state.selection, anchorRef.current);
      if (!target || area.width <= 0 || area.height <= 0) return;
      const element = elementFor(target);
      const selected = state.selection.length > 0;
      if (
        element &&
        !needsReveal(toBox(element.getBoundingClientRect()), area, selected)
      ) {
        return;
      }
      canvas.current?.reveal(target);
    };

    const onResize = () => {
      if (timerRef.current === null) begin();
      else clearTimeout(timerRef.current);
      timerRef.current = setTimeout(settle, RESIZE_SETTLE_MS);
    };

    areaRef.current = currentArea();
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      if (timerRef.current !== null) clearTimeout(timerRef.current);
      timerRef.current = null;
    };
  }, [store, canvas]);

  // A drawer or the sheet changed the space: keep the target clear of it
  // on the next frame, so the canvas glides while the drawer slides.
  const { top, right, bottom, left } = insets;
  useEffect(() => {
    const before = areaRef.current;
    const after = canvasArea(window.innerWidth, window.innerHeight, {
      top,
      right,
      bottom,
      left,
    });
    if (
      before &&
      before.x === after.x &&
      before.y === after.y &&
      before.width === after.width &&
      before.height === after.height
    ) {
      return;
    }
    // A window resize in progress settles on its own.
    if (timerRef.current !== null) return;
    anchorRef.current = before ? mostVisible(artboardBoxes(), before) : null;
    areaRef.current = after;
    return onNextFrame(() => {
      const state = store.get();
      if (state.following || state.presenting || state.mode === "preview") {
        return;
      }
      const target = keepTarget(state.selection, anchorRef.current);
      if (!target) return;
      const element = elementFor(target);
      const selected = state.selection.length > 0;
      if (
        element &&
        !needsReveal(toBox(element.getBoundingClientRect()), after, selected)
      ) {
        return;
      }
      canvas.current?.reveal(target);
    });
  }, [top, right, bottom, left, store, canvas]);
}
