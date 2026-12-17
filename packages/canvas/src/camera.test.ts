import { describe, expect, it } from "vitest";
import {
  type Camera,
  fitRect,
  MAX_ZOOM,
  MIN_ZOOM,
  nextZoomStep,
  pageToScreen,
  revealRect,
  screenToPage,
  viewportPageRect,
  wheelZoomFactor,
  zoomAtPoint,
} from "./camera";
import { ZERO_INSETS } from "./geometry";

const viewport = { width: 1000, height: 800 };

describe("camera", () => {
  it("round-trips points between page and screen", () => {
    const camera: Camera = { x: 120, y: -40, zoom: 0.37 };
    const p = { x: 512.5, y: -88 };
    const back = screenToPage(camera, pageToScreen(camera, p));
    expect(back.x).toBeCloseTo(p.x, 9);
    expect(back.y).toBeCloseTo(p.y, 9);
  });

  it("keeps the page point under the pointer fixed while zooming", () => {
    const camera: Camera = { x: 30, y: 60, zoom: 0.5 };
    const pointer = { x: 400, y: 300 };
    const before = screenToPage(camera, pointer);
    const next = zoomAtPoint(camera, pointer, 2);
    const after = screenToPage(next, pointer);
    expect(next.zoom).toBe(2);
    expect(after.x).toBeCloseTo(before.x, 9);
    expect(after.y).toBeCloseTo(before.y, 9);
  });

  it("clamps zoom to its range", () => {
    const camera: Camera = { x: 0, y: 0, zoom: 1 };
    expect(zoomAtPoint(camera, { x: 0, y: 0 }, 1000).zoom).toBe(MAX_ZOOM);
    expect(zoomAtPoint(camera, { x: 0, y: 0 }, 0).zoom).toBe(MIN_ZOOM);
  });

  it("steps through the zoom stops", () => {
    expect(nextZoomStep(1, 1)).toBe(1.5);
    expect(nextZoomStep(1, -1)).toBe(0.75);
    expect(nextZoomStep(0.8, -1)).toBe(0.75);
    expect(nextZoomStep(0.8, 1)).toBe(1);
    expect(nextZoomStep(MAX_ZOOM, 1)).toBe(MAX_ZOOM);
    expect(nextZoomStep(MIN_ZOOM, -1)).toBe(MIN_ZOOM);
  });

  it("fits a rect centered in the visible area", () => {
    const target = { x: 1000, y: 2000, width: 400, height: 200 };
    const insets = { top: 40, right: 200, bottom: 0, left: 0 };
    const camera = fitRect(target, viewport, insets, 20);
    const area = { x: 0, y: 40, width: 800, height: 760 };
    expect(camera.zoom).toBeCloseTo((800 - 40) / 400, 9);
    const center = pageToScreen(camera, { x: 1200, y: 2100 });
    expect(center.x).toBeCloseTo(area.x + area.width / 2, 9);
    expect(center.y).toBeCloseTo(area.y + area.height / 2, 9);
  });

  it("caps zoom when fitting a small rect", () => {
    const camera = fitRect(
      { x: 0, y: 0, width: 10, height: 10 },
      viewport,
      ZERO_INSETS,
      0,
      1,
    );
    expect(camera.zoom).toBe(1);
  });

  it("pans just enough to reveal a rect", () => {
    const camera: Camera = { x: 0, y: 0, zoom: 1 };
    const target = { x: 1100, y: 100, width: 100, height: 100 };
    const next = revealRect(camera, target, viewport, ZERO_INSETS, 40);
    expect(next.zoom).toBe(1);
    const screen = pageToScreen(next, { x: 1200, y: 200 });
    expect(screen.x).toBeCloseTo(viewport.width - 40, 9);
    expect(next.y).toBe(0);
    expect(revealRect(next, target, viewport, ZERO_INSETS, 40)).toBe(next);
  });

  it("reports the page area the viewport shows", () => {
    const r = viewportPageRect({ x: -100, y: -50, zoom: 2 }, viewport);
    expect(r).toEqual({ x: 50, y: 25, width: 500, height: 400 });
  });

  it("zooms in on negative wheel deltas", () => {
    expect(wheelZoomFactor(-10, true)).toBeGreaterThan(1);
    expect(wheelZoomFactor(10, false)).toBeLessThan(1);
    expect(wheelZoomFactor(10_000, true)).toBeCloseTo(Math.exp(-1), 9);
  });
});
