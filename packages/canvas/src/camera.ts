import { clamp } from "./geometry";
import type { Insets, Point, Rect, Size } from "./types";

/**
 * The view onto the page. A page point p appears on screen at
 * `p * zoom + (x, y)`, in CSS pixels relative to the canvas element.
 */
export interface Camera {
  x: number;
  y: number;
  zoom: number;
}

export const MIN_ZOOM = 0.02;
export const MAX_ZOOM = 64;

/** Stops used by zoom in and zoom out, like other design tools. */
export const ZOOM_STEPS = [
  0.02, 0.03, 0.05, 0.0625, 0.1, 0.125, 0.25, 0.33, 0.5, 0.75, 1, 1.5, 2, 3, 4,
  6, 8, 12, 16, 24, 32, 48, 64,
] as const;

export function clampZoom(zoom: number): number {
  return clamp(zoom, MIN_ZOOM, MAX_ZOOM);
}

export function pageToScreen(camera: Camera, p: Point): Point {
  return { x: p.x * camera.zoom + camera.x, y: p.y * camera.zoom + camera.y };
}

export function screenToPage(camera: Camera, p: Point): Point {
  return {
    x: (p.x - camera.x) / camera.zoom,
    y: (p.y - camera.y) / camera.zoom,
  };
}

export function pageRectToScreen(camera: Camera, r: Rect): Rect {
  return {
    x: r.x * camera.zoom + camera.x,
    y: r.y * camera.zoom + camera.y,
    width: r.width * camera.zoom,
    height: r.height * camera.zoom,
  };
}

export function screenRectToPage(camera: Camera, r: Rect): Rect {
  return {
    x: (r.x - camera.x) / camera.zoom,
    y: (r.y - camera.y) / camera.zoom,
    width: r.width / camera.zoom,
    height: r.height / camera.zoom,
  };
}

/** The part of the page the viewport shows. */
export function viewportPageRect(camera: Camera, viewport: Size): Rect {
  return screenRectToPage(camera, {
    x: 0,
    y: 0,
    width: viewport.width,
    height: viewport.height,
  });
}

/** Zoom so that the page point under `screenPoint` stays under it. */
export function zoomAtPoint(
  camera: Camera,
  screenPoint: Point,
  nextZoom: number,
): Camera {
  const zoom = clampZoom(nextZoom);
  const k = zoom / camera.zoom;
  return {
    zoom,
    x: screenPoint.x - (screenPoint.x - camera.x) * k,
    y: screenPoint.y - (screenPoint.y - camera.y) * k,
  };
}

export function panCamera(camera: Camera, dx: number, dy: number): Camera {
  return { zoom: camera.zoom, x: camera.x + dx, y: camera.y + dy };
}

export function nextZoomStep(zoom: number, direction: 1 | -1): number {
  const eps = 1e-4;
  if (direction > 0) {
    for (const step of ZOOM_STEPS) if (step > zoom + eps) return step;
    return MAX_ZOOM;
  }
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) {
    const step = ZOOM_STEPS[i];
    if (step !== undefined && step < zoom - eps) return step;
  }
  return MIN_ZOOM;
}

/** The visible part of the viewport once floating panels are taken out. */
export function visibleArea(viewport: Size, insets: Insets): Rect {
  const width = Math.max(1, viewport.width - insets.left - insets.right);
  const height = Math.max(1, viewport.height - insets.top - insets.bottom);
  return { x: insets.left, y: insets.top, width, height };
}

/**
 * The camera that shows `target` centered in the visible area with `padding`
 * screen pixels around it. Zoom is capped at `maxZoom`.
 */
export function fitRect(
  target: Rect,
  viewport: Size,
  insets: Insets,
  padding: number,
  maxZoom: number = MAX_ZOOM,
): Camera {
  const area = visibleArea(viewport, insets);
  const availW = Math.max(1, area.width - padding * 2);
  const availH = Math.max(1, area.height - padding * 2);
  const w = Math.max(1, target.width);
  const h = Math.max(1, target.height);
  const zoom = clampZoom(Math.min(availW / w, availH / h, maxZoom));
  const cx = target.x + target.width / 2;
  const cy = target.y + target.height / 2;
  return {
    zoom,
    x: area.x + area.width / 2 - cx * zoom,
    y: area.y + area.height / 2 - cy * zoom,
  };
}

/**
 * The smallest pan that brings `target` into the visible area. If it can't
 * fit at the current zoom, it is centered instead.
 */
export function revealRect(
  camera: Camera,
  target: Rect,
  viewport: Size,
  insets: Insets,
  margin = 40,
): Camera {
  const area = visibleArea(viewport, insets);
  const s = {
    x: target.x * camera.zoom + camera.x,
    y: target.y * camera.zoom + camera.y,
    width: target.width * camera.zoom,
    height: target.height * camera.zoom,
  };
  let dx = 0;
  let dy = 0;
  if (s.width + margin * 2 > area.width) {
    dx = area.x + area.width / 2 - (s.x + s.width / 2);
  } else if (s.x < area.x + margin) {
    dx = area.x + margin - s.x;
  } else if (s.x + s.width > area.x + area.width - margin) {
    dx = area.x + area.width - margin - (s.x + s.width);
  }
  if (s.height + margin * 2 > area.height) {
    dy = area.y + area.height / 2 - (s.y + s.height / 2);
  } else if (s.y < area.y + margin) {
    dy = area.y + margin - s.y;
  } else if (s.y + s.height > area.y + area.height - margin) {
    dy = area.y + area.height - margin - (s.y + s.height);
  }
  if (dx === 0 && dy === 0) return camera;
  return panCamera(camera, dx, dy);
}

/** Wheel delta in pixels, whatever unit the browser reported it in. */
export function normalizeWheelDelta(
  delta: number,
  deltaMode: number,
  pageSize: number,
): number {
  if (deltaMode === 1) return delta * 16;
  if (deltaMode === 2) return delta * pageSize;
  return delta;
}

/**
 * Zoom factor for one wheel event. Trackpad pinch arrives as ctrl+wheel with
 * small deltas; a mouse wheel with a modifier arrives in large steps.
 */
export function wheelZoomFactor(deltaY: number, pinch: boolean): number {
  const k = pinch ? 0.01 : 0.002;
  const d = clamp(deltaY, -100, 100);
  return Math.exp(-d * k);
}

export function camerasEqual(a: Camera, b: Camera): boolean {
  return a.x === b.x && a.y === b.y && a.zoom === b.zoom;
}
