import { describe, expect, it } from "vitest";
import { createCoverCache } from "./cover-cache";
import type { CoverData } from "./types";

function cover(revision: string): CoverData {
  return {
    projectId: "prj_atom0000001",
    revision,
    artboard: { id: "ab_billing01" } as CoverData["artboard"],
    nodes: [],
    library: {
      revision: 1,
      collections: [],
      variables: [],
      components: [],
      assets: [],
    },
  };
}

describe("cover cache", () => {
  it("reads a cover once per file and revision, however many ask", async () => {
    const reads: string[] = [];
    const cache = createCoverCache(async (fileName) => {
      reads.push(fileName);
      return cover("1");
    });
    const [a, b] = await Promise.all([
      cache.load("atom.delight", "1"),
      cache.load("atom.delight", "1"),
    ]);
    expect(a).toBe(b);
    expect(await cache.load("atom.delight", "1")).toBe(a);
    expect(cache.get("atom.delight", "1")).toBe(a);
    expect(reads).toEqual(["atom.delight"]);
  });

  it("reads again at a new revision and lets the old one go", async () => {
    let revision = "1";
    const cache = createCoverCache(async () => cover(revision));
    await cache.load("atom.delight", "1");
    revision = "2";
    const next = await cache.load("atom.delight", "2");
    expect(next.revision).toBe("2");
    expect(cache.get("atom.delight", "1")).toBeUndefined();
    expect(cache.get("atom.delight", "2")).toBe(next);
  });

  it("asks again after a failed read", async () => {
    let fail = true;
    const cache = createCoverCache(async () => {
      if (fail) throw new Error("busy");
      return cover("1");
    });
    await expect(cache.load("atom.delight", "1")).rejects.toThrow("busy");
    fail = false;
    expect((await cache.load("atom.delight", "1")).revision).toBe("1");
  });

  it("keeps only the newest covers", async () => {
    const cache = createCoverCache(async (fileName) => cover(fileName), 2);
    await cache.load("a.delight", "1");
    await cache.load("b.delight", "1");
    await cache.load("c.delight", "1");
    expect(cache.get("a.delight", "1")).toBeUndefined();
    expect(cache.get("b.delight", "1")).toBeDefined();
    expect(cache.get("c.delight", "1")).toBeDefined();
  });
});
