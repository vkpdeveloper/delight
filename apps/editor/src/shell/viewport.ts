import { type CanvasInsets, clampZoom } from "@/shell/canvas-contract";

/** Screen = world × zoom + (x, y), in CSS pixels of the canvas element. */
export interface View {
  x: number;
  y: number;
  zoom: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Size {
  width: number;
  height: number;
}

/** The part of the canvas not covered by islands, drawers or the sheet. */
export function visibleRect(size: Size, insets: CanvasInsets): Rect {
  return {
    x: insets.left,
    y: insets.top,
    width: Math.max(1, size.width - insets.left - insets.right),
    height: Math.max(1, size.height - insets.top - insets.bottom),
  };
}

export function boundsOf(rects: readonly Rect[]): Rect | null {
  if (rects.length === 0) return null;
  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  for (const r of rects) {
    minX = Math.min(minX, r.x);
    minY = Math.min(minY, r.y);
    maxX = Math.max(maxX, r.x + r.width);
    maxY = Math.max(maxY, r.y + r.height);
  }
  return { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
}

/** The view that fits a world rect inside the visible area. */
export function fitView(
  rect: Rect,
  visible: Rect,
  padding: number,
  maxZoom = 1,
): View {
  const zoom = clampZoom(
    Math.min(
      (visible.width - padding * 2) / Math.max(rect.width, 1),
      (visible.height - padding * 2) / Math.max(rect.height, 1),
      maxZoom,
    ),
  );
  return {
    zoom,
    x: visible.x + (visible.width - rect.width * zoom) / 2 - rect.x * zoom,
    y: visible.y + (visible.height - rect.height * zoom) / 2 - rect.y * zoom,
  };
}

/** Zooms so the world point under `point` stays under it. */
export function zoomAt(
  view: View,
  point: { x: number; y: number },
  zoom: number,
): View {
  const next = clampZoom(zoom);
  const worldX = (point.x - view.x) / view.zoom;
  const worldY = (point.y - view.y) / view.zoom;
  return { zoom: next, x: point.x - worldX * next, y: point.y - worldY * next };
}

export function centerOf(rect: Rect): { x: number; y: number } {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

/** Keeps the same world point at the centre of the visible area. */
export function keepCenter(view: View, before: Rect, after: Rect): View {
  const from = centerOf(before);
  const to = centerOf(after);
  return { ...view, x: view.x + (to.x - from.x), y: view.y + (to.y - from.y) };
}

const easeOut = (t: number) => 1 - (1 - t) ** 4;

/**
 * The view part way between two views. It moves the visible centre in a
 * straight line and zooms in log space, so the motion reads as one glide.
 */
export function interpolateView(
  from: View,
  to: View,
  visible: Rect,
  progress: number,
): View {
  const t = easeOut(Math.min(1, Math.max(0, progress)));
  const center = centerOf(visible);
  const fromWorld = {
    x: (center.x - from.x) / from.zoom,
    y: (center.y - from.y) / from.zoom,
  };
  const toWorld = {
    x: (center.x - to.x) / to.zoom,
    y: (center.y - to.y) / to.zoom,
  };
  const zoom = Math.exp(
    Math.log(from.zoom) + (Math.log(to.zoom) - Math.log(from.zoom)) * t,
  );
  const worldX = fromWorld.x + (toWorld.x - fromWorld.x) * t;
  const worldY = fromWorld.y + (toWorld.y - fromWorld.y) * t;
  return { zoom, x: center.x - worldX * zoom, y: center.y - worldY * zoom };
}
