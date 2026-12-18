import { describe, expect, it } from "vitest";
import {
  clampZoom,
  nextZoomStep,
  ZOOM_MAX,
  ZOOM_MIN,
} from "@/shell/canvas-contract";

describe("zoom steps", () => {
  it("steps up and down through the presets", () => {
    expect(nextZoomStep(1, 1)).toBe(1.5);
    expect(nextZoomStep(1, -1)).toBe(0.75);
    expect(nextZoomStep(0.8, 1)).toBe(1);
    expect(nextZoomStep(0.8, -1)).toBe(0.75);
  });

  it("stops at the ends", () => {
    expect(nextZoomStep(ZOOM_MAX, 1)).toBe(ZOOM_MAX);
    expect(nextZoomStep(ZOOM_MIN, -1)).toBe(ZOOM_MIN);
  });

  it("clamps", () => {
    expect(clampZoom(0)).toBe(ZOOM_MIN);
    expect(clampZoom(1000)).toBe(ZOOM_MAX);
    expect(clampZoom(2)).toBe(2);
  });
});
