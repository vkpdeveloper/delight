import { describe, expect, it } from "vitest";
import {
  canvasArea,
  keepTarget,
  mostVisible,
  needsReveal,
  visibleShare,
} from "@/shell/keep-in-view";

const area = { x: 0, y: 0, width: 480, height: 800 };

describe("canvasArea", () => {
  it("takes the chrome off each edge", () => {
    expect(
      canvasArea(480, 800, { top: 56, right: 0, bottom: 64, left: 0 }),
    ).toEqual({ x: 0, y: 56, width: 480, height: 680 });
  });

  it("never goes negative", () => {
    expect(
      canvasArea(300, 200, { top: 150, right: 200, bottom: 150, left: 200 }),
    ).toEqual({ x: 200, y: 150, width: 0, height: 0 });
  });
});

describe("visibleShare", () => {
  it("is 1 inside, 0 outside, and the overlap between", () => {
    expect(visibleShare({ x: 10, y: 10, width: 100, height: 100 }, area)).toBe(
      1,
    );
    expect(visibleShare({ x: 600, y: 10, width: 100, height: 100 }, area)).toBe(
      0,
    );
    expect(
      visibleShare({ x: 430, y: 10, width: 100, height: 100 }, area),
    ).toBeCloseTo(0.5);
  });

  it("is 0 for an empty box", () => {
    expect(visibleShare({ x: 10, y: 10, width: 0, height: 100 }, area)).toBe(0);
  });
});

describe("mostVisible", () => {
  it("picks the artboard with the most of itself on screen", () => {
    const offscreen = {
      id: "c",
      box: { x: 900, y: 0, width: 400, height: 400 },
    };
    const candidates = [
      { id: "a", box: { x: -300, y: 0, width: 400, height: 400 } },
      { id: "b", box: { x: 200, y: 0, width: 400, height: 400 } },
      offscreen,
    ];
    expect(mostVisible(candidates, area)).toBe("b");
    expect(mostVisible([offscreen], area)).toBeNull();
  });
});

describe("keepTarget", () => {
  it("prefers the selection over the artboard in view", () => {
    expect(keepTarget(["n1", "n2"], "ab")).toBe("n1");
    expect(keepTarget([], "ab")).toBe("ab");
    expect(keepTarget([], null)).toBeNull();
  });
});

describe("needsReveal", () => {
  it("brings a selection back unless almost all of it shows", () => {
    const shown = { x: 10, y: 10, width: 100, height: 40 };
    const clipped = { x: 420, y: 10, width: 100, height: 40 };
    expect(needsReveal(shown, area, true)).toBe(false);
    expect(needsReveal(clipped, area, true)).toBe(true);
  });

  it("leaves a large artboard alone while it fills the canvas", () => {
    const large = { x: -200, y: -200, width: 1440, height: 2000 };
    expect(needsReveal(large, area, false)).toBe(false);
  });

  it("brings an artboard back once it has mostly gone", () => {
    const gone = { x: 400, y: 0, width: 400, height: 400 };
    expect(needsReveal(gone, area, false)).toBe(true);
  });
});
