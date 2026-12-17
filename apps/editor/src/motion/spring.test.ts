import { describe, expect, it } from "vitest";
import { criticalOmegaFor, springProgress } from "./spring";

describe("spring maths", () => {
  it("solves a critically damped spring for its landing time", () => {
    for (const distance of [2, 50, 800, 3000]) {
      const omega = criticalOmegaFor(distance, 250, 0.25);
      const t = 0.25;
      const left = distance * (1 + omega * t) * Math.exp(-omega * t);
      expect(left).toBeCloseTo(0.25, 6);
    }
  });

  it("needs no travel for a distance already within reach", () => {
    expect(criticalOmegaFor(0.1, 250, 0.25)).toBe(Number.POSITIVE_INFINITY);
  });

  it("follows the textbook curves", () => {
    const critical = { stiffness: 100, damping: 20, mass: 1 };
    expect(springProgress(critical, 0)).toBe(0);
    expect(springProgress(critical, 0.1)).toBeCloseTo(1 - 2 * Math.exp(-1), 9);
    const bouncy = { stiffness: 100, damping: 2, mass: 1 };
    let highest = 0;
    for (let ms = 0; ms < 1000; ms += 5) {
      highest = Math.max(highest, springProgress(bouncy, ms / 1000));
    }
    expect(highest).toBeGreaterThan(1);
  });
});
