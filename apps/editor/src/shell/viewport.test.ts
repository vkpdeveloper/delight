import { describe, expect, it } from "vitest";
import {
  boundsOf,
  fitView,
  interpolateView,
  keepCenter,
  visibleRect,
  zoomAt,
} from "@/shell/viewport";

const screen = { x: 0, y: 0, width: 1000, height: 800 };

describe("visibleRect", () => {
  it("leaves out the insets", () => {
    expect(
      visibleRect(
        { width: 1000, height: 800 },
        { top: 8, right: 280, bottom: 64, left: 264 },
      ),
    ).toEqual({ x: 264, y: 8, width: 456, height: 728 });
  });

  it("never returns an empty rect", () => {
    const rect = visibleRect(
      { width: 100, height: 100 },
      { top: 80, right: 80, bottom: 80, left: 80 },
    );
    expect(rect.width).toBe(1);
    expect(rect.height).toBe(1);
  });
});

describe("boundsOf", () => {
  it("returns null for nothing", () => {
    expect(boundsOf([])).toBeNull();
  });

  it("covers every rect", () => {
    expect(
      boundsOf([
        { x: 0, y: 0, width: 100, height: 50 },
        { x: 200, y: -20, width: 40, height: 40 },
      ]),
    ).toEqual({ x: 0, y: -20, width: 240, height: 70 });
  });
});

describe("fitView", () => {
  it("centres the rect in the visible area", () => {
    const view = fitView({ x: 0, y: 0, width: 400, height: 200 }, screen, 0);
    expect(view.zoom).toBe(1);
    expect(view.x).toBe(300);
    expect(view.y).toBe(300);
  });

  it("scales down to fit and keeps the padding", () => {
    const view = fitView({ x: 0, y: 0, width: 2000, height: 400 }, screen, 50);
    expect(view.zoom).toBeCloseTo(0.45);
    expect(view.x).toBeCloseTo(50);
  });

  it("caps the zoom", () => {
    const view = fitView({ x: 0, y: 0, width: 10, height: 10 }, screen, 0, 4);
    expect(view.zoom).toBe(4);
  });

  it("centres inside an offset visible area", () => {
    const visible = { x: 264, y: 8, width: 456, height: 728 };
    const rect = { x: 100, y: 100, width: 200, height: 100 };
    const view = fitView(rect, visible, 0, 1);
    const centreX = (rect.x + rect.width / 2) * view.zoom + view.x;
    expect(centreX).toBeCloseTo(visible.x + visible.width / 2);
  });
});

describe("zoomAt", () => {
  it("keeps the world point under the pointer", () => {
    const view = { x: 120, y: -40, zoom: 0.5 };
    const point = { x: 400, y: 300 };
    const worldX = (point.x - view.x) / view.zoom;
    const worldY = (point.y - view.y) / view.zoom;
    const next = zoomAt(view, point, 2);
    expect(next.zoom).toBe(2);
    expect(worldX * next.zoom + next.x).toBeCloseTo(point.x);
    expect(worldY * next.zoom + next.y).toBeCloseTo(point.y);
  });

  it("clamps the zoom", () => {
    expect(zoomAt({ x: 0, y: 0, zoom: 1 }, { x: 0, y: 0 }, 1000).zoom).toBe(64);
  });
});

describe("keepCenter", () => {
  it("moves the view with the visible centre", () => {
    const view = { x: 10, y: 20, zoom: 1 };
    const next = keepCenter(
      view,
      { x: 0, y: 0, width: 1000, height: 800 },
      { x: 0, y: 0, width: 600, height: 800 },
    );
    expect(next).toEqual({ x: -190, y: 20, zoom: 1 });
  });
});

describe("interpolateView", () => {
  const from = { x: 0, y: 0, zoom: 0.5 };
  const to = { x: -300, y: -100, zoom: 2 };

  it("starts and ends on the two views", () => {
    const start = interpolateView(from, to, screen, 0);
    const end = interpolateView(from, to, screen, 1);
    expect(start.zoom).toBeCloseTo(from.zoom);
    expect(start.x).toBeCloseTo(from.x);
    expect(end.zoom).toBeCloseTo(to.zoom);
    expect(end.x).toBeCloseTo(to.x);
    expect(end.y).toBeCloseTo(to.y);
  });

  it("zooms in log space", () => {
    const middle = interpolateView(
      { x: 0, y: 0, zoom: 1 },
      { x: 0, y: 0, zoom: 4 },
      screen,
      0.5,
    );
    expect(middle.zoom).toBeGreaterThan(1);
    expect(middle.zoom).toBeLessThan(4);
  });

  it("clamps progress", () => {
    expect(interpolateView(from, to, screen, 3).zoom).toBeCloseTo(to.zoom);
  });
});
