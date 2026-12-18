import { describe, expect, it } from "vitest";
import {
  createDrawQueue,
  FIT_PADDING,
  fitArtboard,
  PAGE_WIDTH,
} from "./thumbnail-layout";

describe("fitArtboard", () => {
  const box = { width: 320, height: 200 };

  it("fills the width with a page and shows its top", () => {
    const fit = fitArtboard({ width: 1440, height: 4000 }, box);
    expect(fit.scale).toBeCloseTo(320 / 1440);
    expect(fit.x).toBeCloseTo(0);
    expect(fit.y).toBe(0);
  });

  it("centres a short page vertically", () => {
    const fit = fitArtboard({ width: 1440, height: 400 }, box);
    const shown = 400 * (320 / 1440);
    expect(fit.y).toBeCloseTo((200 - shown) / 2);
  });

  it("shows a phone screen whole, centred, inside the padding", () => {
    const fit = fitArtboard({ width: 390, height: 844 }, box);
    const scale = (200 - FIT_PADDING * 2) / 844;
    expect(fit.scale).toBeCloseTo(scale);
    expect(fit.y).toBeCloseTo(FIT_PADDING);
    expect(fit.x).toBeCloseTo((320 - 390 * scale) / 2);
    expect(390 * fit.scale).toBeLessThan(320);
  });

  it("never scales up and survives an empty box", () => {
    expect(fitArtboard({ width: 100, height: 50 }, box).scale).toBe(1);
    expect(fitArtboard({ width: PAGE_WIDTH, height: 50 }, box).scale).toBe(
      320 / PAGE_WIDTH,
    );
    expect(
      fitArtboard({ width: 390, height: 844 }, { width: 0, height: 0 }),
    ).toEqual({ scale: 1, x: 0, y: 0 });
  });
});

describe("createDrawQueue", () => {
  it("draws a few at a time and starts the next as one finishes", () => {
    const queue = createDrawQueue(2);
    const started: string[] = [];
    const releases: Record<string, () => void> = {};
    for (const name of ["a", "b", "c", "d"]) {
      queue.enqueue((release) => {
        started.push(name);
        releases[name] = release;
      });
    }
    expect(started).toEqual(["a", "b"]);
    expect(queue.waiting).toBe(2);
    releases.a?.();
    expect(started).toEqual(["a", "b", "c"]);
    // Freeing the same slot twice frees it once.
    releases.a?.();
    expect(started).toEqual(["a", "b", "c"]);
    expect(queue.active).toBe(2);
  });

  it("lets a waiting drawing leave the line, and frees a running one", () => {
    const queue = createDrawQueue(1);
    const started: string[] = [];
    const cancelFirst = queue.enqueue(() => started.push("first"));
    const cancelSecond = queue.enqueue(() => started.push("second"));
    queue.enqueue(() => started.push("third"));
    cancelSecond();
    expect(queue.waiting).toBe(1);
    cancelFirst();
    expect(started).toEqual(["first", "third"]);
  });
});
