import { describe, expect, it } from "vitest";
import { SpatialIndex } from "./spatial-index";

describe("SpatialIndex", () => {
  it("finds rects that intersect an area", () => {
    const index = new SpatialIndex(100);
    index.set("a", { x: 0, y: 0, width: 50, height: 50 });
    index.set("b", { x: 500, y: 500, width: 50, height: 50 });
    index.set("c", { x: -300, y: 40, width: 1000, height: 20 });
    const hits = index.query({ x: 10, y: 10, width: 20, height: 20 }).sort();
    expect(hits).toEqual(["a"]);
    expect(
      index.query({ x: 400, y: 0, width: 10, height: 100 }).sort(),
    ).toEqual(["c"]);
    expect(index.query({ x: 520, y: 520, width: 5, height: 5 })).toEqual(["b"]);
  });

  it("returns each id once however many cells it covers", () => {
    const index = new SpatialIndex(10);
    index.set("wide", { x: 0, y: 0, width: 95, height: 95 });
    expect(index.query({ x: 0, y: 0, width: 50, height: 50 })).toEqual([
      "wide",
    ]);
  });

  it("scans every rect when the area spans more cells than exist", () => {
    const index = new SpatialIndex(10);
    index.set("a", { x: 0, y: 0, width: 5, height: 5 });
    index.set("b", { x: 9000, y: 9000, width: 5, height: 5 });
    const hits = index
      .query({ x: -1e6, y: -1e6, width: 2e6, height: 2e6 })
      .sort();
    expect(hits).toEqual(["a", "b"]);
  });

  it("moves and removes rects", () => {
    const index = new SpatialIndex(100);
    index.set("a", { x: 0, y: 0, width: 10, height: 10 });
    index.set("a", { x: 1000, y: 1000, width: 10, height: 10 });
    expect(index.query({ x: 0, y: 0, width: 50, height: 50 })).toEqual([]);
    expect(index.query({ x: 990, y: 990, width: 50, height: 50 })).toEqual([
      "a",
    ]);
    index.remove("a");
    expect(index.size).toBe(0);
    expect(index.query({ x: 990, y: 990, width: 50, height: 50 })).toEqual([]);
  });

  it("keeps the union of all rects", () => {
    const index = new SpatialIndex();
    expect(index.bounds()).toBeNull();
    index.set("a", { x: -10, y: 5, width: 10, height: 10 });
    index.set("b", { x: 100, y: 100, width: 50, height: 25 });
    expect(index.bounds()).toEqual({ x: -10, y: 5, width: 160, height: 120 });
    index.remove("b");
    expect(index.bounds()).toEqual({ x: -10, y: 5, width: 10, height: 10 });
  });
});
