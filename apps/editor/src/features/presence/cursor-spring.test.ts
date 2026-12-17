import { describe, expect, test } from "vitest";
import { CursorSpring } from "./cursor-spring";
import type { Point } from "./types";

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

describe("CursorSpring", () => {
  test("reaches a new target within 300 ms without overshoot", () => {
    const spring = new CursorSpring({ x: 0, y: 0 }, 0);
    spring.setTarget({ x: 600, y: -240 }, 0);
    let previous: Point = { x: 0, y: 0 };
    let landedAt: number | undefined;
    for (let time = 16; time <= 400; time += 16) {
      const { position, landed } = spring.sample(time);
      expect(position.x).toBeGreaterThanOrEqual(previous.x);
      expect(position.x).toBeLessThanOrEqual(600);
      expect(position.y).toBeLessThanOrEqual(previous.y);
      expect(position.y).toBeGreaterThanOrEqual(-240);
      previous = position;
      if (landed && landedAt === undefined) {
        landedAt = time;
      }
    }
    expect(landedAt).toBeDefined();
    expect(landedAt ?? Number.POSITIVE_INFINITY).toBeLessThanOrEqual(300);
    expect(previous).toEqual({ x: 600, y: -240 });
  });

  test("a new target mid-flight carries on from where the cursor is", () => {
    const spring = new CursorSpring({ x: 0, y: 0 }, 0);
    spring.setTarget({ x: 500, y: 0 }, 0);
    let previous = spring.sample(64).position;
    spring.setTarget({ x: 100, y: 400 }, 64);
    for (let time = 80; time <= 500; time += 16) {
      const { position } = spring.sample(time);
      // No frame moves the cursor more than a fraction of the trip.
      expect(distance(position, previous)).toBeLessThan(150);
      previous = position;
    }
    expect(previous).toEqual({ x: 100, y: 400 });
    expect(spring.landed).toBe(true);
  });

  test("the same target again does not restart the move", () => {
    const spring = new CursorSpring({ x: 10, y: 10 }, 0);
    spring.setTarget({ x: 10, y: 10 }, 50);
    expect(spring.landed).toBe(true);
    expect(spring.sample(60).position).toEqual({ x: 10, y: 10 });
  });

  test("jumpTo places the cursor at once", () => {
    const spring = new CursorSpring({ x: 0, y: 0 }, 0);
    spring.setTarget({ x: 300, y: 300 }, 0);
    spring.jumpTo({ x: 40, y: 50 }, 10);
    expect(spring.sample(11)).toMatchObject({
      position: { x: 40, y: 50 },
      landed: true,
    });
  });
});
