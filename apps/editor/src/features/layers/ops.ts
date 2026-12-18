// Layer edits as `write` ops. The panel never changes data itself: it emits
// ops and the runtime's committed patch comes back as new props.

import type { Op, Parent } from "@delight/protocol";
import {
  canContain,
  childrenOf,
  type DropPlacement,
  isWithin,
  type LayerTree,
  siblingsOf,
  topLevelOnly,
} from "./tree";

/** The parent reference for children placed in an artboard or node. */
export function parentRef(tree: LayerTree, id: string): Parent | undefined {
  const item = tree.items.get(id);
  if (item === undefined) {
    return undefined;
  }
  if (item.kind === "artboard") {
    return { artboardId: item.id };
  }
  return { artboardId: item.node.artboardId, nodeId: item.id };
}

/** The node IDs among `ids`, skipping artboards. */
export function nodeIdsOnly(tree: LayerTree, ids: readonly string[]): string[] {
  return ids.filter((id) => tree.items.get(id)?.kind === "node");
}

export function renameOp(nodeId: string, name: string): Op {
  return { op: "patchNode", nodeId, name, set: {}, unset: [] };
}

export function setVisibleOps(nodeIds: readonly string[], visible: boolean) {
  return nodeIds.map(
    (nodeId): Op => ({ op: "patchNode", nodeId, visible, set: {}, unset: [] }),
  );
}

export function setLockedOps(nodeIds: readonly string[], locked: boolean) {
  return nodeIds.map(
    (nodeId): Op => ({ op: "patchNode", nodeId, locked, set: {}, unset: [] }),
  );
}

export function deleteOp(tree: LayerTree, nodeIds: readonly string[]): Op {
  return { op: "deleteNodes", nodeIds: topLevelOnly(tree, nodeIds) };
}

export function duplicateOp(tree: LayerTree, nodeIds: readonly string[]): Op {
  return { op: "duplicateNodes", nodeIds: topLevelOnly(tree, nodeIds) };
}

/**
 * Wraps sibling layers in a new group or frame placed where the first was.
 * Layers that do not share the first one's parent are left out.
 */
export function wrapOp(
  tree: LayerTree,
  nodeIds: readonly string[],
  kind: "group" | "frame",
): Op | undefined {
  const ids = topLevelOnly(tree, nodeIds);
  if (ids.length === 0) {
    return undefined;
  }
  const siblings = siblingsOf(tree, ids[0]);
  const chosen = new Set(ids);
  const ordered = siblings.filter((id) => chosen.has(id));
  if (ordered.length === 0) {
    return undefined;
  }
  return {
    op: "wrapNodes",
    nodeIds: ordered,
    wrapper: { kind, name: kind === "group" ? "Group" : "Frame", props: {} },
  };
}

/** Moves dragged layers to a drop target, or nothing if the drop is invalid. */
export function dropOp(
  tree: LayerTree,
  draggedIds: readonly string[],
  targetId: string,
  placement: DropPlacement,
): Op | undefined {
  const nodeIds = topLevelOnly(tree, nodeIdsOnly(tree, draggedIds));
  const target = tree.items.get(targetId);
  if (nodeIds.length === 0 || target === undefined) {
    return undefined;
  }
  if (nodeIds.some((id) => isWithin(tree, targetId, id))) {
    return undefined;
  }
  if (placement === "inside") {
    if (!canContain(target)) {
      return undefined;
    }
    const parent = parentRef(tree, targetId);
    return parent === undefined
      ? undefined
      : { op: "moveNodes", nodeIds, parent, position: { kind: "end" } };
  }
  const parentId = tree.parent.get(targetId);
  const parent = parentId === undefined ? undefined : parentRef(tree, parentId);
  if (parent === undefined) {
    return undefined;
  }
  return {
    op: "moveNodes",
    nodeIds,
    parent,
    position: { kind: placement, siblingId: targetId },
  };
}

/** The layers to move as one block: siblings of the first, in order. */
function siblingBlock(tree: LayerTree, nodeIds: readonly string[]) {
  const ids = topLevelOnly(tree, nodeIdsOnly(tree, nodeIds));
  if (ids.length === 0) {
    return undefined;
  }
  const parentId = tree.parent.get(ids[0]);
  if (parentId === undefined) {
    return undefined;
  }
  const chosen = new Set(ids.filter((id) => tree.parent.get(id) === parentId));
  const siblings = childrenOf(tree, parentId);
  const block = siblings.filter((id) => chosen.has(id));
  return { parentId, siblings, block, chosen };
}

/** Moves layers one step up (`-1`) or down (`1`) among their siblings. */
export function reorderOp(
  tree: LayerTree,
  nodeIds: readonly string[],
  delta: -1 | 1,
): Op | undefined {
  const found = siblingBlock(tree, nodeIds);
  if (found === undefined) {
    return undefined;
  }
  const { parentId, siblings, block, chosen } = found;
  const parent = parentRef(tree, parentId);
  if (parent === undefined) {
    return undefined;
  }
  const others = siblings.filter((id) => !chosen.has(id));
  if (delta < 0) {
    const firstIndex = siblings.indexOf(block[0]);
    const before = siblings
      .slice(0, firstIndex)
      .filter((id) => !chosen.has(id));
    const anchor = before[before.length - 1];
    return anchor === undefined
      ? undefined
      : {
          op: "moveNodes",
          nodeIds: block,
          parent,
          position: { kind: "before", siblingId: anchor },
        };
  }
  const lastIndex = siblings.indexOf(block[block.length - 1]);
  const anchor = siblings
    .slice(lastIndex + 1)
    .find((id) => others.includes(id));
  return anchor === undefined
    ? undefined
    : {
        op: "moveNodes",
        nodeIds: block,
        parent,
        position: { kind: "after", siblingId: anchor },
      };
}

/** Nests layers into the sibling just above them, at its end. */
export function indentOp(
  tree: LayerTree,
  nodeIds: readonly string[],
): Op | undefined {
  const found = siblingBlock(tree, nodeIds);
  if (found === undefined) {
    return undefined;
  }
  const { siblings, block, chosen } = found;
  const firstIndex = siblings.indexOf(block[0]);
  const above = siblings.slice(0, firstIndex).filter((id) => !chosen.has(id));
  const target = above[above.length - 1];
  const targetItem = target === undefined ? undefined : tree.items.get(target);
  if (target === undefined || targetItem === undefined) {
    return undefined;
  }
  if (!canContain(targetItem)) {
    return undefined;
  }
  const parent = parentRef(tree, target);
  return parent === undefined
    ? undefined
    : { op: "moveNodes", nodeIds: block, parent, position: { kind: "end" } };
}

/** Moves layers out of their parent, placing them just after it. */
export function outdentOp(
  tree: LayerTree,
  nodeIds: readonly string[],
): Op | undefined {
  const found = siblingBlock(tree, nodeIds);
  if (found === undefined) {
    return undefined;
  }
  const { parentId, block } = found;
  if (tree.items.get(parentId)?.kind !== "node") {
    return undefined;
  }
  const grandparentId = tree.parent.get(parentId);
  const parent =
    grandparentId === undefined ? undefined : parentRef(tree, grandparentId);
  return parent === undefined
    ? undefined
    : {
        op: "moveNodes",
        nodeIds: block,
        parent,
        position: { kind: "after", siblingId: parentId },
      };
}
