import { DEFAULT_SLOT, type Node, type NodeId } from "@delight/protocol";

/** A node with its visible children, sorted, ready to render. */
export interface TreeNode {
  node: Node;
  children: TreeNode[];
}

/** Compares order keys as byte strings, as the runtime does. */
export function compareOrder(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function byOrder(a: Node, b: Node): number {
  const order = compareOrder(a.order, b.order);
  if (order !== 0) return order;
  return compareOrder(a.id, b.id);
}

/**
 * Builds the artboard's tree from the flat node list. Hidden nodes and their
 * subtrees are left out, so the preview shows what the design shows. Nodes
 * whose parent is missing are dropped rather than guessed at.
 */
export function buildTree(nodes: readonly Node[]): TreeNode[] {
  const byParent = new Map<NodeId | undefined, Node[]>();
  const ids = new Set<NodeId>();
  for (const node of nodes) ids.add(node.id);
  for (const node of nodes) {
    if (node.parentId !== undefined && !ids.has(node.parentId)) continue;
    const siblings = byParent.get(node.parentId);
    if (siblings) siblings.push(node);
    else byParent.set(node.parentId, [node]);
  }
  const seen = new Set<NodeId>();
  const build = (parentId: NodeId | undefined): TreeNode[] => {
    const siblings = byParent.get(parentId) ?? [];
    const result: TreeNode[] = [];
    for (const node of [...siblings].sort(byOrder)) {
      if (!node.visible || seen.has(node.id)) continue;
      seen.add(node.id);
      result.push({ node, children: build(node.id) });
    }
    return result;
  };
  return build(undefined);
}

/** Groups an instance's children by the slot they fill. */
export function childrenBySlot(
  children: readonly TreeNode[],
): Map<string, TreeNode[]> {
  const slots = new Map<string, TreeNode[]>();
  for (const child of children) {
    const slot = child.node.slot ?? DEFAULT_SLOT;
    const list = slots.get(slot);
    if (list) list.push(child);
    else slots.set(slot, [child]);
  }
  return slots;
}

/** Every node in a tree, depth first. */
export function flattenTree(tree: readonly TreeNode[]): Node[] {
  const result: Node[] = [];
  const visit = (items: readonly TreeNode[]) => {
    for (const item of items) {
      result.push(item.node);
      visit(item.children);
    }
  };
  visit(tree);
  return result;
}
