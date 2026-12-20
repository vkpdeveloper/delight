// The layer tree built from the flat document model, and the rows the
// virtualized list shows. Everything here is pure so it can be tested and
// rebuilt cheaply when a patch arrives.

import type { Artboard, Node } from "@delight/protocol";

/** Height of one layer row, in pixels. */
export const ROW_HEIGHT = 30;

/** An artboard or a node, as the tree sees it. */
export type TreeItem =
  | { kind: "artboard"; id: string; artboard: Artboard }
  | { kind: "node"; id: string; node: Node };

/** Artboards and their nodes, indexed for quick traversal. */
export interface LayerTree {
  /** Artboard IDs in page order. */
  roots: string[];
  items: Map<string, TreeItem>;
  /** Child node IDs in order, keyed by an artboard or node ID. */
  children: Map<string, string[]>;
  /** The parent of each node: a node ID, or its artboard ID. */
  parent: Map<string, string>;
}

/** One visible row of the tree. */
export interface Row {
  id: string;
  depth: number;
  hasChildren: boolean;
  expanded: boolean;
}

const NO_CHILDREN: readonly string[] = [];

interface Ordered {
  id: string;
  order: string;
}

/** Siblings sort by `order` as byte strings, then by ID to break ties. */
export function compareOrder(a: Ordered, b: Ordered): number {
  if (a.order !== b.order) {
    return a.order < b.order ? -1 : 1;
  }
  if (a.id === b.id) {
    return 0;
  }
  return a.id < b.id ? -1 : 1;
}

/** Indexes artboards and their flat nodes into a tree. */
export function buildTree(
  artboards: readonly Artboard[],
  nodes: readonly Node[],
): LayerTree {
  const items = new Map<string, TreeItem>();
  const children = new Map<string, string[]>();
  const parent = new Map<string, string>();

  const sortedArtboards = [...artboards].sort(compareOrder);
  for (const artboard of sortedArtboards) {
    items.set(artboard.id, { kind: "artboard", id: artboard.id, artboard });
  }
  for (const node of nodes) {
    if (items.has(node.artboardId)) {
      items.set(node.id, { kind: "node", id: node.id, node });
    }
  }

  const grouped = new Map<string, Node[]>();
  for (const node of nodes) {
    if (!items.has(node.artboardId)) {
      continue;
    }
    // A node whose parent is missing is shown directly in its artboard.
    const parentId =
      node.parentId !== undefined && items.has(node.parentId)
        ? node.parentId
        : node.artboardId;
    parent.set(node.id, parentId);
    const siblings = grouped.get(parentId);
    if (siblings === undefined) {
      grouped.set(parentId, [node]);
    } else {
      siblings.push(node);
    }
  }
  for (const [parentId, siblings] of grouped) {
    siblings.sort(compareOrder);
    children.set(
      parentId,
      siblings.map((node) => node.id),
    );
  }

  return {
    roots: sortedArtboards.map((artboard) => artboard.id),
    items,
    children,
    parent,
  };
}

/** The ordered child node IDs of an artboard or node. */
export function childrenOf(tree: LayerTree, id: string): readonly string[] {
  return tree.children.get(id) ?? NO_CHILDREN;
}

/** The artboard or node IDs above `id`, nearest first. */
export function ancestorsOf(tree: LayerTree, id: string): string[] {
  const result: string[] = [];
  let current = tree.parent.get(id);
  while (current !== undefined) {
    result.push(current);
    current = tree.parent.get(current);
  }
  return result;
}

/** The siblings of `id`, including itself, in order. */
export function siblingsOf(tree: LayerTree, id: string): readonly string[] {
  const parentId = tree.parent.get(id);
  if (parentId === undefined) {
    return tree.items.has(id) ? tree.roots : NO_CHILDREN;
  }
  return childrenOf(tree, parentId);
}

/** True when `id` is `ancestorId` or lies anywhere below it. */
export function isWithin(
  tree: LayerTree,
  id: string,
  ancestorId: string,
): boolean {
  let current: string | undefined = id;
  while (current !== undefined) {
    if (current === ancestorId) {
      return true;
    }
    current = tree.parent.get(current);
  }
  return false;
}

/** Whether the item can hold child layers. */
export function canContain(item: TreeItem): boolean {
  if (item.kind === "artboard") {
    return true;
  }
  const kind = item.node.kind;
  return kind === "frame" || kind === "group" || kind === "instance";
}

/** The text a text layer shows, or an empty string. */
export function textOf(node: Node): string {
  const content = node.props.content;
  return content !== undefined && content.kind === "string"
    ? content.value
    : "";
}

/** The label a row shows. */
export function labelOf(item: TreeItem): string {
  if (item.kind === "artboard") {
    return item.artboard.name;
  }
  if (item.node.name !== "") {
    return item.node.name;
  }
  return textOf(item.node) || KIND_WORDS[item.node.kind];
}

/** What an unnamed layer is called in the tree. */
const KIND_WORDS: Record<Node["kind"], string> = {
  frame: "Frame",
  group: "Group",
  text: "Text",
  shape: "Shape",
  image: "Image",
  instance: "Instance",
};

/** Every artboard and node that has children: "expand all". */
export function parentsWithChildren(tree: LayerTree): Set<string> {
  const result = new Set<string>();
  for (const [id, kids] of tree.children) {
    if (kids.length > 0) {
      result.add(id);
    }
  }
  return result;
}

/**
 * The visible rows, depth first. With a filter, only the listed IDs show and
 * every branch that holds one is open, so search expands only the relevant
 * branches.
 */
export function flattenTree(
  tree: LayerTree,
  expanded: ReadonlySet<string>,
  filter?: ReadonlySet<string>,
): Row[] {
  const rows: Row[] = [];
  const stack: Array<[string, number]> = [];
  for (let i = tree.roots.length - 1; i >= 0; i--) {
    stack.push([tree.roots[i], 0]);
  }
  for (let entry = stack.pop(); entry !== undefined; entry = stack.pop()) {
    const [id, depth] = entry;
    if (filter !== undefined && !filter.has(id)) {
      continue;
    }
    const kids = childrenOf(tree, id);
    const hasChildren =
      filter === undefined
        ? kids.length > 0
        : kids.some((kid) => filter.has(kid));
    const open = hasChildren && (filter !== undefined || expanded.has(id));
    rows.push({ id, depth, hasChildren, expanded: open });
    if (open) {
      for (let i = kids.length - 1; i >= 0; i--) {
        stack.push([kids[i], depth + 1]);
      }
    }
  }
  return rows;
}

/** Layers whose name or text contains the query, and their ancestors. */
export interface TreeFilter {
  matches: Set<string>;
  visible: Set<string>;
}

/** Finds layers by name or text content, case-insensitively. */
export function filterTree(tree: LayerTree, query: string): TreeFilter {
  const needle = query.trim().toLowerCase();
  const matches = new Set<string>();
  const visible = new Set<string>();
  if (needle === "") {
    return { matches, visible };
  }
  for (const item of tree.items.values()) {
    const haystack =
      item.kind === "artboard"
        ? item.artboard.name
        : `${item.node.name}\n${textOf(item.node)}`;
    if (!haystack.toLowerCase().includes(needle)) {
      continue;
    }
    matches.add(item.id);
    visible.add(item.id);
    for (const ancestor of ancestorsOf(tree, item.id)) {
      if (visible.has(ancestor)) {
        break;
      }
      visible.add(ancestor);
    }
  }
  return { matches, visible };
}

/** Where a dragged layer lands relative to the row under the pointer. */
export type DropPlacement = "before" | "after" | "inside";

/**
 * Picks the placement from where the pointer sits in the row, as a fraction
 * of its height: the middle half of a container nests, the edges reorder.
 */
export function dropPlacement(item: TreeItem, fraction: number): DropPlacement {
  if (item.kind === "artboard") {
    return "inside";
  }
  if (canContain(item)) {
    if (fraction < 0.25) {
      return "before";
    }
    return fraction > 0.75 ? "after" : "inside";
  }
  return fraction < 0.5 ? "before" : "after";
}

/** Drops IDs that sit inside another listed ID, keeping tree order. */
export function topLevelOnly(
  tree: LayerTree,
  ids: readonly string[],
): string[] {
  const set = new Set(ids);
  return ids.filter((id) =>
    ancestorsOf(tree, id).every((ancestor) => !set.has(ancestor)),
  );
}
