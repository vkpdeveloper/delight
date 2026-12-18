import { describe, expect, it } from "vitest";
import { invertOps } from "./history";
import { CanvasStore } from "./store";
import type { CanvasNode, CanvasOp, CanvasPageSnapshot } from "./types";

function node(
  id: string,
  parentId: string | null,
  children: string[] = [],
  extra: Partial<CanvasNode> = {},
): CanvasNode {
  return {
    id,
    kind: parentId === null ? "artboard" : "element",
    name: id,
    parentId,
    children,
    ...extra,
  };
}

/**
 * Two artboards:
 *   A (0,0 400x300): a1 (a1x, a1y), a2
 *   B (600,0 400x300): b1
 */
function sample(): CanvasPageSnapshot {
  return {
    pageId: "p",
    name: "Page",
    artboards: ["A", "B"],
    nodes: [
      node("A", null, ["a1", "a2"], {
        frame: { x: 0, y: 0, width: 400, height: 300 },
      }),
      node("a1", "A", ["a1x", "a1y"], { style: { padding: 8 } }),
      node("a1x", "a1", [], { kind: "text", text: "Hello" }),
      node("a1y", "a1"),
      node("a2", "A"),
      node("B", null, ["b1"], {
        frame: { x: 600, y: 0, width: 400, height: 300 },
      }),
      node("b1", "B"),
    ],
  };
}

/** The page as plain data, independent of map order. */
function normalize(snapshot: CanvasPageSnapshot) {
  const nodes = [...snapshot.nodes]
    .map((n) => JSON.parse(JSON.stringify(n)) as CanvasNode)
    .sort((a, b) => a.id.localeCompare(b.id));
  return { artboards: [...snapshot.artboards], nodes };
}

describe("CanvasStore", () => {
  it("loads a page and counts nodes per artboard", () => {
    const store = new CanvasStore(sample());
    expect(store.totalNodeCount()).toBe(7);
    expect(store.nodeCount("A")).toBe(5);
    expect(store.nodeCount("B")).toBe(2);
    expect(store.artboardOf("a1x")).toBe("A");
    expect(store.pathTo("a1y")).toEqual(["A", "a1", "a1y"]);
    expect(store.subtreeBreadthFirst("A")).toEqual([
      "A",
      "a1",
      "a2",
      "a1x",
      "a1y",
    ]);
    expect(store.index.query({ x: 700, y: 10, width: 1, height: 1 })).toEqual([
      "B",
    ]);
  });

  it("inserts, updates, moves and deletes", () => {
    const store = new CanvasStore(sample());
    const result = store.apply([
      { op: "insert", node: node("a3", "A"), index: 0 },
      { op: "update", id: "a2", patch: { name: "Footer" } },
      { op: "move", id: "a1y", parentId: "B", index: 0 },
      { op: "delete", id: "b1" },
    ]);
    expect(result).toEqual({ ok: true, skipped: 0 });
    expect(store.getNode("A")?.children).toEqual(["a3", "a1", "a2"]);
    expect(store.getNode("a2")?.name).toBe("Footer");
    expect(store.getNode("B")?.children).toEqual(["a1y"]);
    expect(store.getNode("a1")?.children).toEqual(["a1x"]);
    expect(store.artboardOf("a1y")).toBe("B");
    expect(store.has("b1")).toBe(false);
    expect(store.nodeCount("A")).toBe(5);
    expect(store.nodeCount("B")).toBe(2);
  });

  it("skips ops whose target is missing or invalid", () => {
    const store = new CanvasStore(sample());
    const result = store.apply([
      { op: "update", id: "nope", patch: { name: "x" } },
      { op: "move", id: "a1", parentId: "a1x" },
      { op: "move", id: "a1", parentId: null },
      { op: "insert", node: node("loose", null) },
    ]);
    expect(result).toEqual({ ok: false, skipped: 4 });
    expect(store.getNode("A")?.children).toEqual(["a1", "a2"]);
  });

  it("keeps a moved artboard findable by its new frame", () => {
    const store = new CanvasStore(sample());
    store.apply([
      {
        op: "update",
        id: "B",
        patch: { frame: { x: 5000, y: 5000, width: 400, height: 300 } },
      },
    ]);
    expect(store.index.query({ x: 700, y: 10, width: 1, height: 1 })).toEqual(
      [],
    );
    expect(
      store.index.query({ x: 5100, y: 5100, width: 1, height: 1 }),
    ).toEqual(["B"]);
  });

  it("tells listeners once per flush", async () => {
    const store = new CanvasStore(sample());
    // Loading queues a flush of its own; clear it first.
    store.flush();
    let a2Calls = 0;
    let structureCalls = 0;
    store.subscribeNode("a2", () => a2Calls++);
    store.subscribeStructure(() => structureCalls++);
    store.apply([{ op: "update", id: "a2", patch: { name: "One" } }]);
    store.apply([{ op: "update", id: "a2", patch: { name: "Two" } }]);
    expect(a2Calls).toBe(0);
    await Promise.resolve();
    expect(a2Calls).toBe(1);
    expect(structureCalls).toBe(0);
    store.apply([{ op: "delete", id: "B" }]);
    await Promise.resolve();
    expect(structureCalls).toBe(1);
  });

  it("reports changes synchronously with their origin", () => {
    const store = new CanvasStore(sample());
    const seen: string[] = [];
    store.onChange((change) => {
      seen.push(`${change.origin.kind}:${[...change.artboards].join(",")}`);
      expect(change.insertedRoots).toEqual(["n1"]);
    });
    store.apply(
      [
        { op: "insert", node: node("n1", "a1") },
        { op: "insert", node: node("n2", "n1") },
      ],
      { kind: "remote", agentId: "agent" },
    );
    expect(seen).toEqual(["remote:A"]);
  });

  it("copies a subtree under new ids", () => {
    const store = new CanvasStore(sample());
    let next = 0;
    const clone = store.cloneOps("a1", () => `c${next++}`);
    expect(clone).not.toBeNull();
    if (!clone) return;
    store.apply(clone.ops);
    expect(store.getNode("A")?.children).toEqual(["a1", clone.rootId, "a2"]);
    expect(store.getNode(clone.rootId)?.name).toBe("a1 copy");
    expect(store.subtreeBreadthFirst(clone.rootId)).toHaveLength(3);
    expect(store.nodeCount("A")).toBe(8);
  });
});

describe("invertOps", () => {
  const batches: [string, CanvasOp[]][] = [
    ["an insert", [{ op: "insert", node: node("new", "a1"), index: 1 }]],
    [
      "an update",
      [
        {
          op: "update",
          id: "a1",
          patch: { style: { padding: 24 }, name: "Card" },
        },
      ],
    ],
    [
      "a move within a parent",
      [{ op: "move", id: "a1", parentId: "A", index: 1 }],
    ],
    [
      "a move across artboards",
      [{ op: "move", id: "a1", parentId: "B", index: 0 }],
    ],
    ["a subtree delete", [{ op: "delete", id: "a1" }]],
    ["an artboard delete", [{ op: "delete", id: "A" }]],
    [
      "an artboard move and reorder",
      [
        {
          op: "update",
          id: "A",
          patch: { frame: { x: 0, y: 900, width: 400, height: 300 } },
        },
        { op: "move", id: "A", parentId: null, index: 1 },
      ],
    ],
    [
      "a mixed batch",
      [
        { op: "insert", node: node("n1", "a2") },
        { op: "insert", node: node("n2", "n1") },
        { op: "update", id: "n1", patch: { name: "made in the batch" } },
        { op: "move", id: "a1x", parentId: "a2", index: 0 },
        { op: "update", id: "a1x", patch: { text: "Bye" } },
        { op: "delete", id: "a1" },
        { op: "delete", id: "b1" },
      ],
    ],
  ];

  for (const [label, ops] of batches) {
    it(`undoes ${label}`, () => {
      const store = new CanvasStore(sample());
      const before = normalize(store.snapshot());
      const inverse = invertOps(store, ops);
      expect(store.apply(ops).ok).toBe(true);
      expect(normalize(store.snapshot())).not.toEqual(before);
      store.apply(inverse);
      expect(normalize(store.snapshot())).toEqual(before);
    });
  }
});
