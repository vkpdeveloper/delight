import { NodeSchema } from "@delight/protocol";
import { describe, expect, it } from "vitest";
import { billingNodes, IDS } from "./fixtures";
import { buildTree, childrenBySlot, compareOrder, flattenTree } from "./tree";

describe("buildTree", () => {
  it("nests nodes under their parents in order", () => {
    const tree = buildTree(billingNodes());
    expect(tree.map((item) => item.node.id)).toEqual([IDS.page]);
    const page = tree[0];
    expect(page?.children.map((item) => item.node.id)).toEqual([
      IDS.heading,
      IDS.form,
      IDS.dialog,
    ]);
  });

  it("leaves hidden nodes and nodes with a missing parent out", () => {
    const nodes = billingNodes();
    const orphan = NodeSchema.parse({
      id: "n_orphan001",
      artboardId: "ab_billing01",
      parentId: "n_missing01",
      order: "a0",
      kind: "frame",
      name: "Orphan",
      lastEditedRevision: 1,
    });
    const ids = flattenTree(buildTree([...nodes, orphan])).map(
      (node) => node.id,
    );
    expect(ids).not.toContain(IDS.hidden);
    expect(ids).not.toContain("n_orphan001");
  });

  it("orders siblings by their order key, then by ID", () => {
    expect(compareOrder("a0", "a1")).toBeLessThan(0);
    expect(compareOrder("a1", "a0")).toBeGreaterThan(0);
    expect(compareOrder("B", "a")).toBeLessThan(0);
  });

  it("groups an instance's children by slot", () => {
    const tree = buildTree(billingNodes());
    const dialog = tree[0]?.children.find(
      (item) => item.node.id === IDS.dialog,
    );
    const slots = childrenBySlot(dialog?.children ?? []);
    expect(slots.get("trigger")?.map((item) => item.node.id)).toEqual([
      IDS.dialogTrigger,
    ]);
    expect(slots.get("children")?.map((item) => item.node.id)).toEqual([
      IDS.dialogBody,
      IDS.cancel,
    ]);
  });
});
