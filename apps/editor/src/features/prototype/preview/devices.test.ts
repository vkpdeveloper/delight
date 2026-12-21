import { describe, expect, it } from "vitest";
import {
  designHeight,
  frameMetrics,
  nextScaleMode,
  stageLayout,
} from "./devices";

const room = { width: 1200, height: 800 };

describe("stageLayout", () => {
  it("plays a phone design at its own width in a phone frame", () => {
    const layout = stageLayout({
      device: { kind: "design" },
      screen: { width: 390, height: 2400 },
      room,
      scaleMode: "fit",
      showFrame: true,
      landscape: false,
    });
    expect(layout.viewport).toEqual({ width: 390, height: 956 });
    expect(layout.frame.style).toBe("phone");
    expect(layout.outer.width).toBe(390 + 24);
    // A tall phone is shrunk to fit the room's height.
    expect(layout.scale).toBeCloseTo(800 / (956 + 24));
  });

  it("never enlarges past actual size when fitting", () => {
    const layout = stageLayout({
      device: { kind: "design" },
      screen: { width: 390, height: 600 },
      room: { width: 3000, height: 3000 },
      scaleMode: "fit",
      showFrame: false,
      landscape: false,
    });
    expect(layout.scale).toBe(1);
    expect(layout.frame.style).toBe("none");
  });

  it("fills the screen when asked, even past actual size", () => {
    const layout = stageLayout({
      device: { kind: "design" },
      screen: { width: 390, height: 600 },
      room: { width: 3000, height: 1200 },
      scaleMode: "fill",
      showFrame: false,
      landscape: false,
    });
    expect(layout.scale).toBe(2);
  });

  it("turns a device on its side and drops its island", () => {
    const layout = stageLayout({
      device: { kind: "preset", id: "iphone-16" },
      screen: { width: 390, height: 600 },
      room,
      scaleMode: "actual",
      showFrame: true,
      landscape: true,
    });
    expect(layout.viewport).toEqual({ width: 852, height: 393 });
    expect(layout.frame.style).toBe("phone");
    expect(layout.canRotate).toBe(true);
    expect(layout.scale).toBe(1);
  });

  it("puts a desktop in a browser window that can't turn", () => {
    const layout = stageLayout({
      device: { kind: "preset", id: "laptop" },
      screen: { width: 390, height: 600 },
      room,
      scaleMode: "fit",
      showFrame: true,
      landscape: true,
    });
    expect(layout.viewport).toEqual({ width: 1440, height: 900 });
    expect(layout.frame.style).toBe("browser");
    expect(layout.canRotate).toBe(false);
  });

  it("fills the room in Responsive, within the width people drag to", () => {
    const wide = stageLayout({
      device: { kind: "responsive" },
      screen: { width: 390, height: 600 },
      room,
      scaleMode: "fit",
      showFrame: true,
      landscape: false,
    });
    expect(wide.viewport).toEqual({ width: 1200, height: 800 });
    expect(wide.resizable).toBe(true);
    const dragged = stageLayout({
      device: { kind: "responsive" },
      screen: { width: 390, height: 600 },
      room,
      scaleMode: "fit",
      showFrame: true,
      landscape: false,
      responsiveWidth: 5000,
    });
    expect(dragged.viewport.width).toBe(1200);
  });

  it("keeps a custom size within limits", () => {
    const layout = stageLayout({
      device: { kind: "custom", width: 10, height: 99999 },
      screen: { width: 390, height: 600 },
      room,
      scaleMode: "actual",
      showFrame: false,
      landscape: false,
    });
    expect(layout.viewport).toEqual({ width: 240, height: 4320 });
  });
});

describe("devices", () => {
  it("caps a design's height at a real device of its width", () => {
    expect(designHeight(390, 600)).toBe(600);
    expect(designHeight(1440, 5000)).toBe(900);
    expect(designHeight(800, 5000)).toBe(1366);
  });

  it("leaves room past a phone screen's end for its rounded corners", () => {
    const layout = stageLayout({
      device: { kind: "preset", id: "iphone-16" },
      screen: { width: 390, height: 600 },
      room,
      scaleMode: "fit",
      showFrame: true,
      landscape: false,
    });
    expect(layout.safeBottom).toBe(layout.frame.screenRadius);
    expect(layout.touch).toBe(true);
    const laptop = stageLayout({
      device: { kind: "preset", id: "laptop" },
      screen: { width: 390, height: 600 },
      room,
      scaleMode: "fit",
      showFrame: true,
      landscape: false,
    });
    expect(laptop.safeBottom).toBe(0);
    expect(laptop.touch).toBe(false);
  });

  it("clips a phone's screen inside its bezel", () => {
    const frame = frameMetrics("phone-island");
    expect(frame.screenRadius).toBe(frame.radius - frame.left);
  });

  it("steps through the sizes and back to the start", () => {
    expect(nextScaleMode("fit")).toBe("fitWidth");
    expect(nextScaleMode("actual")).toBe("fit");
  });
});
