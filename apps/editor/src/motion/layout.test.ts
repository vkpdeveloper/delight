import type { Rect } from "@delight/protocol";
import { describe, expect, it, vi } from "vitest";
import { animateLayout, flipDelta, glideElement } from "./layout";

function fakeElement(now: Rect) {
  const animation = { finished: Promise.resolve(), cancel: vi.fn() };
  const animate = vi.fn(() => animation);
  const element = {
    animate,
    getBoundingClientRect: () => ({
      left: now.x,
      top: now.y,
      width: now.width,
      height: now.height,
    }),
  } as unknown as Element;
  return { element, animate, animation };
}

describe("animateLayout", () => {
  it("moves position only by default, so text never stretches", () => {
    const first = { x: 10, y: 20, width: 100, height: 40 };
    const last = { x: 110, y: 0, width: 200, height: 40 };
    expect(flipDelta(first, last)).toEqual({
      x: -100,
      y: 20,
      scaleX: 1,
      scaleY: 1,
    });
  });

  it("scales about the centre when asked to ease size too", () => {
    const first = { x: 0, y: 0, width: 100, height: 50 };
    const last = { x: 0, y: 0, width: 200, height: 100 };
    expect(flipDelta(first, last, { mode: "both" })).toEqual({
      x: -50,
      y: -25,
      scaleX: 0.5,
      scaleY: 0.5,
    });
  });

  it("works in the zoomed canvas's own units", () => {
    const first = { x: 0, y: 0, width: 10, height: 10 };
    const last = { x: 100, y: 50, width: 10, height: 10 };
    expect(flipDelta(first, last, { zoom: 2 })).toMatchObject({
      x: -50,
      y: -25,
    });
  });

  it("animates transform only, added to the element's own", () => {
    const { element, animate } = fakeElement({
      x: 300,
      y: 200,
      width: 50,
      height: 20,
    });
    const playing = animateLayout(
      element,
      { x: 100, y: 200, width: 50, height: 20 },
      { reduced: false },
    );
    expect(playing).not.toBeNull();
    expect(animate).toHaveBeenCalledTimes(1);
    const [keyframes, timing] = animate.mock.calls[0] as unknown as [
      Keyframe[],
      KeyframeAnimationOptions,
    ];
    expect(keyframes).toEqual([
      { transform: "translate(-200px, 0px)" },
      { transform: "translate(0px, 0px)" },
    ]);
    expect(timing.composite).toBe("add");
    expect(timing.duration).toBeGreaterThan(0);
  });

  it("does nothing when nothing moved", () => {
    const rect = { x: 5, y: 5, width: 50, height: 20 };
    const { element, animate } = fakeElement(rect);
    expect(animateLayout(element, rect, { reduced: false })).toBeNull();
    expect(animate).not.toHaveBeenCalled();
  });

  it("glides a node someone else moved without measuring it", () => {
    const origin = { x: 0, y: 0, width: 0, height: 0 };
    const { element, animate } = fakeElement(origin);
    const from = { x: 0, y: 0, width: 80, height: 24 };
    const to = { x: 40, y: 120, width: 80, height: 24 };
    expect(glideElement(element, from, to, { reduced: false })).not.toBeNull();
    const [keyframes] = animate.mock.calls[0] as unknown as [Keyframe[]];
    expect(keyframes[0]).toEqual({ transform: "translate(-40px, -120px)" });
  });
});
