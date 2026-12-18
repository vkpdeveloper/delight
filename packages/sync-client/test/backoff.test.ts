import { describe, expect, it } from "vitest";
import { backoffDelay } from "../src";

const options = { initialMs: 100, maxMs: 1000, factor: 2, jitter: 0 };

describe("backoffDelay", () => {
  it("doubles from the first delay up to the cap", () => {
    const delays = [0, 1, 2, 3, 4, 10].map((attempt) =>
      backoffDelay(attempt, options, () => 0),
    );
    expect(delays).toEqual([100, 200, 400, 800, 1000, 1000]);
  });

  it("takes up to the jitter fraction off", () => {
    const jittered = { ...options, jitter: 0.5 };
    expect(backoffDelay(0, jittered, () => 0)).toBe(100);
    expect(backoffDelay(0, jittered, () => 0.5)).toBe(75);
    expect(backoffDelay(3, jittered, () => 0.999)).toBe(400);
  });
});
