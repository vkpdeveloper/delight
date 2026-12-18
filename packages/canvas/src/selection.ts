import type { NodeId } from "./types";

export interface SelectionModifiers {
  /** Shift: add to or remove from the selection. */
  toggle: boolean;
  /** Cmd or Ctrl: pick the deepest layer under the pointer. */
  deep: boolean;
}

export interface ClickResult {
  /** The node the click lands on. */
  target: NodeId | null;
  /** The new selection. */
  selection: NodeId[];
}

/**
 * Which node a click selects, given the path of nodes under the pointer
 * (artboard first, deepest last) and the current selection.
 *
 * - A plain click selects at the level the person is already working at:
 *   a sibling of the current selection, or the artboard's direct child when
 *   nothing inside this branch is selected. Clicking an already selected node
 *   keeps the selection so it can be dragged.
 * - Cmd or Ctrl selects the deepest node.
 * - Shift adds or removes the target.
 * - Clicking an artboard's empty area selects the artboard.
 */
export function resolveClick(
  path: readonly NodeId[],
  selection: readonly NodeId[],
  modifiers: SelectionModifiers,
  parentOf: (id: NodeId) => NodeId | null,
): ClickResult {
  if (path.length === 0) {
    return { target: null, selection: modifiers.toggle ? [...selection] : [] };
  }
  const target = pickTarget(path, selection, modifiers.deep, parentOf);
  if (modifiers.toggle) {
    const next = selection.includes(target)
      ? selection.filter((id) => id !== target)
      : [...withoutRelatives(selection, target, parentOf), target];
    return { target, selection: next };
  }
  if (selection.includes(target)) return { target, selection: [...selection] };
  return { target, selection: [target] };
}

function pickTarget(
  path: readonly NodeId[],
  selection: readonly NodeId[],
  deep: boolean,
  parentOf: (id: NodeId) => NodeId | null,
): NodeId {
  const last = path[path.length - 1] ?? "";
  if (deep) return last;
  // An already selected node on the path keeps its level.
  for (let i = path.length - 1; i >= 0; i--) {
    const id = path[i];
    if (id !== undefined && selection.includes(id)) return id;
  }
  // Work at the level of the current selection's parent when it's on the path.
  for (const selected of selection) {
    const parent = parentOf(selected);
    if (parent === null) continue;
    const depth = path.indexOf(parent);
    if (depth >= 0 && depth + 1 < path.length) {
      return path[depth + 1] ?? last;
    }
  }
  return path[1] ?? path[0] ?? last;
}

/** Drop selected ancestors or descendants of `id`; mixed levels confuse edits. */
function withoutRelatives(
  selection: readonly NodeId[],
  id: NodeId,
  parentOf: (id: NodeId) => NodeId | null,
): NodeId[] {
  const ancestors = new Set<NodeId>();
  let current = parentOf(id);
  while (current !== null) {
    ancestors.add(current);
    current = parentOf(current);
  }
  return selection.filter((s) => {
    if (ancestors.has(s)) return false;
    let p = parentOf(s);
    while (p !== null) {
      if (p === id) return false;
      p = parentOf(p);
    }
    return true;
  });
}

/** Double click: go one level deeper along the path under the pointer. */
export function resolveDrillIn(
  path: readonly NodeId[],
  selection: readonly NodeId[],
): NodeId | null {
  for (let i = path.length - 1; i >= 0; i--) {
    const id = path[i];
    if (id !== undefined && selection.includes(id)) {
      return path[i + 1] ?? null;
    }
  }
  return path[1] ?? path[0] ?? null;
}

export interface TraversalTree {
  parentOf(id: NodeId): NodeId | null;
  childrenOf(id: NodeId): readonly NodeId[];
  /** Siblings in paint order; artboards are siblings of each other. */
  siblingsOf(id: NodeId): readonly NodeId[];
  isSelectable(id: NodeId): boolean;
}

/** Enter: select the children of every selected node. */
export function selectChildren(
  selection: readonly NodeId[],
  tree: TraversalTree,
): NodeId[] {
  const next: NodeId[] = [];
  for (const id of selection) {
    for (const child of tree.childrenOf(id)) {
      if (tree.isSelectable(child)) next.push(child);
    }
  }
  return next.length > 0 ? next : [...selection];
}

/** Shift+Enter or Escape: select the parents. Artboards have no parent. */
export function selectParents(
  selection: readonly NodeId[],
  tree: TraversalTree,
): NodeId[] {
  const next: NodeId[] = [];
  for (const id of selection) {
    const parent = tree.parentOf(id);
    if (parent !== null && !next.includes(parent)) next.push(parent);
  }
  return next;
}

/**
 * Tab or Shift+Tab inside the canvas: the next or previous selectable
 * sibling, or null past the last (or before the first) one, so focus can
 * leave the canvas there instead of cycling forever (WCAG 2.1.2).
 */
export function nextSibling(
  selection: readonly NodeId[],
  tree: TraversalTree,
  direction: 1 | -1,
): NodeId[] | null {
  const anchor = selection[direction > 0 ? selection.length - 1 : 0];
  if (anchor === undefined) return null;
  const siblings = tree.siblingsOf(anchor);
  const start = siblings.indexOf(anchor);
  if (start < 0) return null;
  for (
    let i = start + direction;
    i >= 0 && i < siblings.length;
    i += direction
  ) {
    const candidate = siblings[i];
    if (candidate !== undefined && tree.isSelectable(candidate))
      return [candidate];
  }
  return null;
}
