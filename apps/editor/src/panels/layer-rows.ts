import type { LayerNode } from "@/data/model";

export interface LayerRow {
  node: LayerNode;
  depth: number;
  parentId: string | null;
  hasChildren: boolean;
  expanded: boolean;
  posInSet: number;
  setSize: number;
}

function matches(node: LayerNode, query: string): boolean {
  return node.name.toLowerCase().includes(query);
}

function hasMatch(node: LayerNode, query: string): boolean {
  return (
    matches(node, query) ||
    (node.children ?? []).some((child) => hasMatch(child, query))
  );
}

/**
 * Flattens a layer tree into the rows that are visible. With a search
 * query only matching layers and the branches that lead to them are shown,
 * and those branches open by themselves; nothing else expands.
 */
export function visibleLayerRows(
  roots: readonly LayerNode[],
  expanded: ReadonlySet<string>,
  rawQuery = "",
): LayerRow[] {
  const query = rawQuery.trim().toLowerCase();
  const rows: LayerRow[] = [];

  const visit = (
    nodes: readonly LayerNode[],
    depth: number,
    parentId: string | null,
  ) => {
    const shown = query ? nodes.filter((n) => hasMatch(n, query)) : nodes;
    for (const [index, node] of shown.entries()) {
      const children = node.children ?? [];
      const relevantChildren = query
        ? children.filter((child) => hasMatch(child, query))
        : children;
      const hasChildren = relevantChildren.length > 0;
      const isOpen = hasChildren && (query ? true : expanded.has(node.id));
      rows.push({
        node,
        depth,
        parentId,
        hasChildren,
        expanded: isOpen,
        posInSet: index + 1,
        setSize: shown.length,
      });
      if (isOpen) visit(children, depth + 1, node.id);
    }
  };

  visit(roots, 0, null);
  return rows;
}
