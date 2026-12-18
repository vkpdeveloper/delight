import { describe, expect, it } from "vitest";
import {
  nextSibling,
  resolveClick,
  resolveDrillIn,
  selectChildren,
  selectParents,
  type TraversalTree,
} from "./selection";

/**
 * A: card1 (title1, body1), card2 (title2)
 * B: hero
 */
const parents: Record<string, string | null> = {
  A: null,
  B: null,
  card1: "A",
  card2: "A",
  title1: "card1",
  body1: "card1",
  title2: "card2",
  hero: "B",
};
const children: Record<string, string[]> = {
  A: ["card1", "card2"],
  B: ["hero"],
  card1: ["title1", "body1"],
  card2: ["title2"],
};
const parentOf = (id: string) => parents[id] ?? null;
const plain = { toggle: false, deep: false };

const tree: TraversalTree = {
  parentOf,
  childrenOf: (id) => children[id] ?? [],
  siblingsOf: (id) => {
    const parent = parentOf(id);
    return parent === null ? ["A", "B"] : (children[parent] ?? []);
  },
  isSelectable: (id) => id !== "card2",
};

describe("resolveClick", () => {
  it("selects the artboard's direct child first", () => {
    const r = resolveClick(["A", "card1", "title1"], [], plain, parentOf);
    expect(r.selection).toEqual(["card1"]);
  });

  it("selects the artboard when its empty area is clicked", () => {
    expect(resolveClick(["A"], ["card1"], plain, parentOf).selection).toEqual([
      "A",
    ]);
  });

  it("stays at the level the person is working at", () => {
    const r = resolveClick(
      ["A", "card1", "body1"],
      ["title1"],
      plain,
      parentOf,
    );
    expect(r.selection).toEqual(["body1"]);
  });

  it("keeps a selected node selected so it can be dragged", () => {
    const r = resolveClick(
      ["A", "card1", "title1"],
      ["card1", "card2"],
      plain,
      parentOf,
    );
    expect(r.target).toBe("card1");
    expect(r.selection).toEqual(["card1", "card2"]);
  });

  it("picks the deepest node with Cmd or Ctrl", () => {
    const r = resolveClick(
      ["A", "card1", "title1"],
      [],
      { toggle: false, deep: true },
      parentOf,
    );
    expect(r.selection).toEqual(["title1"]);
  });

  it("adds and removes with Shift, dropping ancestors and descendants", () => {
    const shift = { toggle: true, deep: false };
    const added = resolveClick(
      ["A", "card2", "title2"],
      ["card1"],
      shift,
      parentOf,
    );
    expect(added.selection).toEqual(["card1", "card2"]);
    const removed = resolveClick(
      ["A", "card2"],
      added.selection,
      shift,
      parentOf,
    );
    expect(removed.selection).toEqual(["card1"]);
    const deep = resolveClick(
      ["A", "card1", "title1"],
      ["card1"],
      { toggle: true, deep: true },
      parentOf,
    );
    expect(deep.selection).toEqual(["title1"]);
  });

  it("clears the selection on empty canvas unless Shift is held", () => {
    expect(resolveClick([], ["card1"], plain, parentOf).selection).toEqual([]);
    expect(
      resolveClick([], ["card1"], { toggle: true, deep: false }, parentOf)
        .selection,
    ).toEqual(["card1"]);
  });
});

describe("resolveDrillIn", () => {
  it("goes one level deeper under the pointer", () => {
    expect(resolveDrillIn(["A", "card1", "title1"], ["card1"])).toBe("title1");
    expect(resolveDrillIn(["A", "card1", "title1"], [])).toBe("card1");
    expect(resolveDrillIn(["A", "card1", "title1"], ["title1"])).toBeNull();
  });
});

describe("keyboard traversal", () => {
  it("moves to children and back to parents", () => {
    expect(selectChildren(["card1"], tree)).toEqual(["title1", "body1"]);
    expect(selectChildren(["title1"], tree)).toEqual(["title1"]);
    expect(selectParents(["title1", "body1"], tree)).toEqual(["card1"]);
    expect(selectParents(["A"], tree)).toEqual([]);
  });

  it("moves between siblings, skipping locked ones, and stops at the ends", () => {
    expect(nextSibling(["title1"], tree, 1)).toEqual(["body1"]);
    expect(nextSibling(["body1"], tree, -1)).toEqual(["title1"]);
    // Past the last or before the first, Tab leaves the canvas instead of
    // wrapping round.
    expect(nextSibling(["body1"], tree, 1)).toBeNull();
    expect(nextSibling(["title1"], tree, -1)).toBeNull();
    expect(nextSibling(["card1"], tree, 1)).toBeNull();
    expect(nextSibling(["A"], tree, 1)).toEqual(["B"]);
    expect(nextSibling(["B"], tree, 1)).toBeNull();
    expect(nextSibling([], tree, 1)).toBeNull();
  });
});
