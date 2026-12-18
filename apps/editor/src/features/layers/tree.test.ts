import { describe, expect, test } from "vitest";
import { bigPage, smallArtboards, smallNodes } from "./fixtures";
import { dropOp, indentOp, outdentOp, reorderOp, wrapOp } from "./ops";
import {
  ancestorsOf,
  buildTree,
  dropPlacement,
  filterTree,
  flattenTree,
  parentsWithChildren,
} from "./tree";
import { scrollToReveal, visibleRange } from "./virtual";

const tree = buildTree(smallArtboards, smallNodes);

describe("buildTree", () => {
  test("orders artboards and siblings by their order keys", () => {
    expect(tree.roots).toEqual(["ab_desktop01", "ab_mobile001"]);
    expect(tree.children.get("ab_desktop01")).toEqual([
      "n_header01",
      "n_title001",
      "n_button01",
      "n_footer01",
    ]);
    expect(tree.children.get("n_header01")).toEqual([
      "n_logo0001",
      "n_navlinks1",
    ]);
    expect(ancestorsOf(tree, "n_logo0001")).toEqual([
      "n_header01",
      "ab_desktop01",
    ]);
  });

  test("flattens only the open branches", () => {
    const rows = flattenTree(tree, new Set(["ab_desktop01"]));
    expect(rows.map((row) => row.id)).toEqual([
      "ab_desktop01",
      "n_header01",
      "n_title001",
      "n_button01",
      "n_footer01",
      "ab_mobile001",
    ]);
    expect(rows[1]).toMatchObject({
      depth: 1,
      hasChildren: true,
      expanded: false,
    });
  });

  test("a filter shows matches and opens only the branches that hold them", () => {
    const filter = filterTree(tree, "logo");
    const rows = flattenTree(tree, new Set(), filter.visible);
    expect(rows.map((row) => row.id)).toEqual([
      "ab_desktop01",
      "n_header01",
      "n_logo0001",
    ]);
    expect([...filter.matches]).toEqual(["n_logo0001"]);
  });

  test("a filter matches text content too", () => {
    expect([...filterTree(tree, "welcome").matches]).toEqual(["n_title001"]);
  });
});

describe("layer ops", () => {
  test("dropping into a frame moves the layer to its end", () => {
    expect(dropOp(tree, ["n_title001"], "n_header01", "inside")).toEqual({
      op: "moveNodes",
      nodeIds: ["n_title001"],
      parent: { artboardId: "ab_desktop01", nodeId: "n_header01" },
      position: { kind: "end" },
    });
  });

  test("dropping before a sibling reorders within its parent", () => {
    expect(dropOp(tree, ["n_footer01"], "n_title001", "before")).toEqual({
      op: "moveNodes",
      nodeIds: ["n_footer01"],
      parent: { artboardId: "ab_desktop01" },
      position: { kind: "before", siblingId: "n_title001" },
    });
  });

  test("a layer cannot be dropped inside itself or a text layer", () => {
    expect(
      dropOp(tree, ["n_header01"], "n_navlinks1", "inside"),
    ).toBeUndefined();
    expect(
      dropOp(tree, ["n_header01"], "n_title001", "inside"),
    ).toBeUndefined();
  });

  test("drop placement nests in the middle of containers only", () => {
    const frame = tree.items.get("n_header01");
    const text = tree.items.get("n_title001");
    if (frame === undefined || text === undefined) {
      throw new Error("fixture missing");
    }
    expect(dropPlacement(frame, 0.1)).toBe("before");
    expect(dropPlacement(frame, 0.5)).toBe("inside");
    expect(dropPlacement(frame, 0.9)).toBe("after");
    expect(dropPlacement(text, 0.5)).toBe("after");
  });

  test("moves up and down among siblings", () => {
    expect(reorderOp(tree, ["n_title001"], 1)).toMatchObject({
      position: { kind: "after", siblingId: "n_button01" },
    });
    expect(reorderOp(tree, ["n_title001"], -1)).toMatchObject({
      position: { kind: "before", siblingId: "n_header01" },
    });
    expect(reorderOp(tree, ["n_header01"], -1)).toBeUndefined();
  });

  test("nests into the sibling above and moves back out", () => {
    expect(indentOp(tree, ["n_title001"])).toEqual({
      op: "moveNodes",
      nodeIds: ["n_title001"],
      parent: { artboardId: "ab_desktop01", nodeId: "n_header01" },
      position: { kind: "end" },
    });
    expect(outdentOp(tree, ["n_navlinks1"])).toEqual({
      op: "moveNodes",
      nodeIds: ["n_navlinks1"],
      parent: { artboardId: "ab_desktop01" },
      position: { kind: "after", siblingId: "n_header01" },
    });
    expect(outdentOp(tree, ["n_title001"])).toBeUndefined();
  });

  test("groups siblings in tree order", () => {
    expect(wrapOp(tree, ["n_button01", "n_title001"], "group")).toEqual({
      op: "wrapNodes",
      nodeIds: ["n_title001", "n_button01"],
      wrapper: { kind: "group", name: "Group", props: {} },
    });
  });
});

describe("windowing", () => {
  test("a 100,000-node page mounts fewer than 200 rows anywhere in the list", () => {
    const page = bigPage();
    expect(page.nodes).toHaveLength(100_000);
    const big = buildTree(page.artboards, page.nodes);
    const rows = flattenTree(big, parentsWithChildren(big));
    expect(rows).toHaveLength(100_010);
    for (const top of [0, 1_000_000, rows.length * 30]) {
      const { start, end } = visibleRange(top, 900, rows.length);
      expect(end - start).toBeGreaterThan(0);
      expect(end - start).toBeLessThan(200);
    }
  });

  test("reveals a row by scrolling as little as possible", () => {
    expect(scrollToReveal(5, 0, 300)).toBe(0);
    expect(scrollToReveal(20, 0, 300)).toBe(330);
    expect(scrollToReveal(2, 300, 300)).toBe(60);
  });
});
