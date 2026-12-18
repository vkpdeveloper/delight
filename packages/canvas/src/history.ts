import type { CanvasStore } from "./store";
import type { CanvasNode, CanvasOp, NodePatch } from "./types";

/**
 * The ops that undo `ops`, worked out from the page as it is before they
 * apply. Ops that target something the same batch creates are covered by
 * undoing the creation, so they are skipped.
 */
export function invertOps(
  store: CanvasStore,
  ops: readonly CanvasOp[],
): CanvasOp[] {
  // One group per op, each already in the order it must run.
  const groups: CanvasOp[][] = [];
  for (const op of ops) {
    switch (op.op) {
      case "insert":
        groups.push([{ op: "delete", id: op.node.id }]);
        break;
      case "update": {
        const node = store.getNode(op.id);
        if (!node) break;
        const patch: Record<string, unknown> = {};
        for (const key of Object.keys(op.patch)) {
          patch[key] = node[key as keyof CanvasNode];
        }
        groups.push([{ op: "update", id: op.id, patch: patch as NodePatch }]);
        break;
      }
      case "move": {
        const node = store.getNode(op.id);
        if (!node) break;
        const index = store.siblingsOf(op.id).indexOf(op.id);
        groups.push([
          {
            op: "move",
            id: op.id,
            parentId: node.parentId,
            index: index < 0 ? undefined : index,
          },
        ]);
        break;
      }
      case "delete": {
        if (!store.has(op.id)) break;
        const index = store.siblingsOf(op.id).indexOf(op.id);
        const restore: CanvasOp[] = [];
        // Breadth-first, so every parent is back before its children, and
        // each child is appended in its original order.
        for (const id of store.subtreeBreadthFirst(op.id)) {
          const n = store.getNode(id);
          if (!n) continue;
          const { children: _children, ...rest } = n;
          restore.push({
            op: "insert",
            node: rest,
            index: id === op.id && index >= 0 ? index : undefined,
          });
        }
        groups.push(restore);
        break;
      }
    }
  }
  return groups.reverse().flat();
}
