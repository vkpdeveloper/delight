import type { Point, Rect } from "@delight/protocol";
import { describe, expect, it } from "vitest";
import { createManualClock } from "./clock";
import { CursorSpring, cursorTravelMs } from "./cursor-spring";
import { cursorTravel } from "./tokens";

function setup(options: { reduced?: boolean } = {}) {
  const clock = createManualClock();
  const frames: { at: number; point: Point }[] = [];
  const landings: number[] = [];
  const spring = new CursorSpring({
    clock,
    reduced: () => options.reduced ?? false,
    onFrame: (point) => frames.push({ at: clock.now(), point }),
    onLand: () => landings.push(clock.now()),
  });
  return { clock, frames, landings, spring };
}

/** How far along the line from `from` to `to` a point is: 0 to 1. */
function along(from: Point, to: Point, point: Point): number {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dot = (point.x - from.x) * dx + (point.y - from.y) * dy;
  return dot / (dx * dx + dy * dy);
}

describe("useCursorSpring", () => {
  it("jumps to its first target, since it has nowhere to come from", () => {
    const { frames, landings, spring } = setup();
    spring.moveTo({ x: 40, y: 60 });
    expect(frames).toEqual([{ at: 0, point: { x: 40, y: 60 } }]);
    expect(landings).toEqual([0]);
    expect(spring.landed).toBe(true);
  });

  for (const distance of [3, 120, 600, 1000, 2400]) {
    it(`lands within 300 ms without overshoot over ${distance} px`, () => {
      const { clock, frames, landings, spring } = setup();
      const from = { x: 100, y: 100 };
      const to = { x: 100 + distance * 0.8, y: 100 + distance * 0.6 };
      spring.moveTo(from);
      clock.advance(50);
      const start = clock.now();
      frames.length = 0;
      landings.length = 0;
      spring.moveTo(to);
      clock.advance(400);
      expect(landings).toHaveLength(1);
      const landedAfter = (landings[0] ?? Number.POSITIVE_INFINITY) - start;
      expect(landedAfter).toBeLessThan(300);
      let previous = 0;
      for (const frame of frames) {
        const progress = along(from, to, frame.point);
        expect(progress).toBeLessThanOrEqual(1 + 1e-9);
        expect(progress).toBeGreaterThanOrEqual(previous - 1e-9);
        previous = progress;
      }
      expect(spring.current).toEqual(to);
    });
  }

  it("moves on every frame while it travels", () => {
    const { clock, frames, spring } = setup();
    spring.moveTo({ x: 0, y: 0 });
    frames.length = 0;
    spring.moveTo({ x: 800, y: 0 });
    clock.advance(cursorTravel.maxMs + 20);
    expect(frames.length).toBeGreaterThanOrEqual(14);
  });

  it("never overshoots when turned towards a new target mid-flight", () => {
    const { clock, frames, landings, spring } = setup();
    spring.moveTo({ x: 0, y: 0 });
    spring.moveTo({ x: 1000, y: 0 });
    clock.advance(60);
    // Turn back to a point behind where it is now: the velocity that
    // carried it right must not throw it past the new target.
    const back = { x: 120, y: 0 };
    spring.moveTo(back);
    frames.length = 0;
    clock.advance(400);
    expect(landings.length).toBeGreaterThanOrEqual(2);
    for (const frame of frames) {
      expect(frame.point.x).toBeGreaterThanOrEqual(back.x);
    }
    expect(spring.current).toEqual(back);
  });

  it("stays inside the artboard all the way", () => {
    const { clock, frames, spring } = setup();
    const artboard: Rect = { x: 0, y: 0, width: 400, height: 300 };
    spring.moveTo({ x: 20, y: 20 }, artboard);
    spring.moveTo({ x: 390, y: 290 }, artboard);
    clock.advance(30);
    spring.moveTo({ x: 900, y: -50 }, artboard);
    clock.advance(400);
    for (const { point } of frames) {
      expect(point.x).toBeGreaterThanOrEqual(0);
      expect(point.x).toBeLessThanOrEqual(400);
      expect(point.y).toBeGreaterThanOrEqual(0);
      expect(point.y).toBeLessThanOrEqual(300);
    }
    expect(spring.current).toEqual({ x: 400, y: 0 });
  });

  it("jumps instead of travelling when motion is reduced", () => {
    const { frames, landings, spring } = setup({ reduced: true });
    spring.moveTo({ x: 0, y: 0 });
    spring.moveTo({ x: 500, y: 500 });
    expect(frames.at(-1)).toEqual({ at: 0, point: { x: 500, y: 500 } });
    expect(landings).toEqual([0, 0]);
  });

  it("takes longer for longer moves, within the travel tokens", () => {
    expect(cursorTravelMs(0)).toBe(cursorTravel.minMs);
    expect(cursorTravelMs(400)).toBeGreaterThan(cursorTravel.minMs);
    expect(cursorTravelMs(400)).toBeLessThan(cursorTravel.maxMs);
    expect(cursorTravelMs(10_000)).toBe(cursorTravel.maxMs);
  });
});
