import { rectsEqual } from "./geometry";
import { SpatialIndex } from "./spatial-index";
import type {
  CanvasNode,
  CanvasOp,
  CanvasPageSnapshot,
  ChangeOrigin,
  NodeId,
  Rect,
} from "./types";

export interface StoreChange {
  origin: ChangeOrigin;
  ops: readonly CanvasOp[];
  /** Nodes whose own data changed (including inserted and deleted ones). */
  nodes: ReadonlySet<NodeId>;
  /** Artboards whose content or frame changed. */
  artboards: ReadonlySet<NodeId>;
  /** Ids inserted by this batch whose parent wasn't also inserted by it. */
  insertedRoots: readonly NodeId[];
  /** Artboards added, removed, reordered or moved. */
  structure: boolean;
}

export interface ApplyResult {
  ok: boolean;
  /** Ops skipped because their target was missing or invalid. */
  skipped: number;
}

type Listener = () => void;

/**
 * The page the canvas shows, kept as a flat map of immutable nodes.
 *
 * Writes apply at once (so the next read sees them), but listeners are told
 * once per frame through `flush`, so a burst of patches causes one paint.
 */
export class CanvasStore {
  readonly index = new SpatialIndex();
  private nodes = new Map<NodeId, CanvasNode>();
  private artboardIds: NodeId[] = [];
  private zOrder = new Map<NodeId, number>();
  private artboardOfNode = new Map<NodeId, NodeId>();
  private nodeCounts = new Map<NodeId, number>();
  private pageId = "";
  private pageName = "";
  private versionCounter = 0;
  private artboardVersions = new Map<NodeId, number>();

  private nodeListeners = new Map<NodeId, Set<Listener>>();
  private structureListeners = new Set<Listener>();
  private changeListeners = new Set<(change: StoreChange) => void>();
  private beforeApplyListeners = new Set<
    (ops: readonly CanvasOp[], origin: ChangeOrigin) => void
  >();
  private pendingNodes = new Set<NodeId>();
  private pendingStructure = false;
  private flushScheduler: (() => void) | null = null;
  private flushRequested = false;

  constructor(snapshot?: CanvasPageSnapshot) {
    if (snapshot) this.load(snapshot);
  }

  /** Called by the engine so notifications land on frame boundaries. */
  setFlushScheduler(schedule: (() => void) | null): void {
    this.flushScheduler = schedule;
  }

  load(snapshot: CanvasPageSnapshot): void {
    const previous = [...this.nodes.keys()];
    this.nodes = new Map();
    this.artboardOfNode = new Map();
    this.nodeCounts = new Map();
    this.artboardVersions = new Map();
    this.index.clear();
    this.pageId = snapshot.pageId;
    this.pageName = snapshot.name;
    for (const node of snapshot.nodes) this.nodes.set(node.id, node);
    this.artboardIds = snapshot.artboards.filter((id) => this.nodes.has(id));
    this.rebuildZOrder();
    for (const id of this.artboardIds) {
      const node = this.nodes.get(id);
      if (node?.frame) this.index.set(id, node.frame);
      this.nodeCounts.set(id, this.indexSubtree(id, id));
      this.artboardVersions.set(id, 0);
    }
    this.versionCounter++;
    for (const id of previous) this.pendingNodes.add(id);
    for (const id of this.nodes.keys()) this.pendingNodes.add(id);
    this.pendingStructure = true;
    this.emitChange({
      origin: { kind: "local" },
      ops: [],
      nodes: new Set(this.nodes.keys()),
      artboards: new Set(this.artboardIds),
      insertedRoots: [],
      structure: true,
    });
    this.requestFlush();
  }

  get page(): { id: string; name: string } {
    return { id: this.pageId, name: this.pageName };
  }

  /** Increments on every applied batch. */
  get version(): number {
    return this.versionCounter;
  }

  getNode = (id: NodeId): CanvasNode | undefined => this.nodes.get(id);

  has(id: NodeId): boolean {
    return this.nodes.has(id);
  }

  getArtboardIds = (): readonly NodeId[] => this.artboardIds;

  /** Back-to-front position of an artboard, or -1. */
  zIndexOf(id: NodeId): number {
    return this.zOrder.get(id) ?? -1;
  }

  /** The artboard that holds a node (an artboard holds itself). */
  artboardOf(id: NodeId): NodeId | undefined {
    return this.artboardOfNode.get(id);
  }

  /** Nodes in an artboard, the artboard included. */
  nodeCount(artboardId: NodeId): number {
    return this.nodeCounts.get(artboardId) ?? 0;
  }

  totalNodeCount(): number {
    return this.nodes.size;
  }

  /** Changes whenever anything inside the artboard changes. */
  artboardVersion(artboardId: NodeId): number {
    return this.artboardVersions.get(artboardId) ?? -1;
  }

  getFrame(id: NodeId): Rect | undefined {
    return this.nodes.get(id)?.frame;
  }

  /** Path from the artboard down to the node, both included. */
  pathTo(id: NodeId): NodeId[] {
    const path: NodeId[] = [];
    let current = this.nodes.get(id);
    while (current) {
      path.push(current.id);
      current = current.parentId ? this.nodes.get(current.parentId) : undefined;
    }
    return path.reverse();
  }

  /** Siblings of a node in paint order; artboards are siblings of each other. */
  siblingsOf(id: NodeId): readonly NodeId[] {
    const node = this.nodes.get(id);
    if (!node) return [];
    if (node.parentId === null) return this.artboardIds;
    return this.nodes.get(node.parentId)?.children ?? [];
  }

  isAncestor(ancestorId: NodeId, id: NodeId): boolean {
    let current = this.nodes.get(id);
    while (current?.parentId) {
      if (current.parentId === ancestorId) return true;
      current = this.nodes.get(current.parentId);
    }
    return false;
  }

  /** Every node of the subtree in breadth-first order, root first. */
  subtreeBreadthFirst(rootId: NodeId): NodeId[] {
    const out: NodeId[] = [rootId];
    for (let i = 0; i < out.length; i++) {
      const id = out[i];
      if (id === undefined) break;
      const node = this.nodes.get(id);
      if (node) for (const child of node.children) out.push(child);
    }
    return out;
  }

  subscribeNode = (id: NodeId, listener: Listener): (() => void) => {
    let set = this.nodeListeners.get(id);
    if (!set) {
      set = new Set();
      this.nodeListeners.set(id, set);
    }
    set.add(listener);
    return () => {
      const current = this.nodeListeners.get(id);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.nodeListeners.delete(id);
    };
  };

  subscribeStructure = (listener: Listener): (() => void) => {
    this.structureListeners.add(listener);
    return () => this.structureListeners.delete(listener);
  };

  /** Told synchronously after every applied batch, before listeners flush. */
  onChange(listener: (change: StoreChange) => void): () => void {
    this.changeListeners.add(listener);
    return () => this.changeListeners.delete(listener);
  }

  /** Told synchronously before a batch applies, while the old DOM is live. */
  onBeforeApply(
    listener: (ops: readonly CanvasOp[], origin: ChangeOrigin) => void,
  ): () => void {
    this.beforeApplyListeners.add(listener);
    return () => this.beforeApplyListeners.delete(listener);
  }

  apply(
    ops: readonly CanvasOp[],
    origin: ChangeOrigin = { kind: "local" },
  ): ApplyResult {
    if (ops.length === 0) return { ok: true, skipped: 0 };
    for (const listener of this.beforeApplyListeners) listener(ops, origin);
    const nodes = new Set<NodeId>();
    const artboards = new Set<NodeId>();
    const inserted = new Set<NodeId>();
    const insertedRoots: NodeId[] = [];
    let structure = false;
    let skipped = 0;

    const touchArtboardOf = (id: NodeId) => {
      const artboardId = this.artboardOfNode.get(id);
      if (artboardId) artboards.add(artboardId);
    };

    for (const op of ops) {
      switch (op.op) {
        case "insert": {
          const done = this.insert(op.node, op.index);
          if (!done) {
            skipped++;
            break;
          }
          nodes.add(op.node.id);
          inserted.add(op.node.id);
          if (op.node.parentId === null) {
            structure = true;
            artboards.add(op.node.id);
          } else {
            nodes.add(op.node.parentId);
            touchArtboardOf(op.node.id);
          }
          if (!op.node.parentId || !inserted.has(op.node.parentId)) {
            insertedRoots.push(op.node.id);
          }
          break;
        }
        case "update": {
          const node = this.nodes.get(op.id);
          if (!node) {
            skipped++;
            break;
          }
          const next: CanvasNode = { ...node, ...op.patch };
          this.nodes.set(op.id, next);
          nodes.add(op.id);
          touchArtboardOf(op.id);
          if (node.parentId === null && !rectsEqual(node.frame, next.frame)) {
            if (next.frame) this.index.set(op.id, next.frame);
            structure = true;
          }
          break;
        }
        case "move": {
          const node = this.nodes.get(op.id);
          if (!node) {
            skipped++;
            break;
          }
          touchArtboardOf(op.id);
          const oldParent = node.parentId;
          if (!this.move(node, op.parentId, op.index)) {
            skipped++;
            break;
          }
          nodes.add(op.id);
          if (oldParent) nodes.add(oldParent);
          if (op.parentId) nodes.add(op.parentId);
          touchArtboardOf(op.id);
          if (oldParent === null || op.parentId === null) structure = true;
          break;
        }
        case "delete": {
          const node = this.nodes.get(op.id);
          if (!node) {
            skipped++;
            break;
          }
          touchArtboardOf(op.id);
          if (node.parentId) nodes.add(node.parentId);
          if (node.parentId === null) structure = true;
          for (const id of this.remove(node)) nodes.add(id);
          break;
        }
      }
    }

    this.versionCounter++;
    for (const id of artboards) {
      if (this.nodes.has(id))
        this.artboardVersions.set(id, this.versionCounter);
    }
    if (structure) this.rebuildZOrder();
    for (const id of nodes) this.pendingNodes.add(id);
    if (structure) this.pendingStructure = true;
    this.emitChange({
      origin,
      ops,
      nodes,
      artboards,
      insertedRoots,
      structure,
    });
    this.requestFlush();
    return { ok: skipped === 0, skipped };
  }

  /** Tell listeners about everything applied since the last flush. */
  flush = (): void => {
    this.flushRequested = false;
    if (this.pendingNodes.size === 0 && !this.pendingStructure) return;
    const ids = [...this.pendingNodes];
    const structure = this.pendingStructure;
    this.pendingNodes.clear();
    this.pendingStructure = false;
    for (const id of ids) {
      const set = this.nodeListeners.get(id);
      if (set) for (const listener of [...set]) listener();
    }
    if (structure)
      for (const listener of [...this.structureListeners]) listener();
  };

  /** A snapshot of the page, for saving or tests. */
  snapshot(): CanvasPageSnapshot {
    return {
      pageId: this.pageId,
      name: this.pageName,
      artboards: [...this.artboardIds],
      nodes: [...this.nodes.values()],
    };
  }

  /**
   * Insert ops that copy a subtree under fresh ids. The copy is placed after
   * the original (artboards are offset by `offset`).
   */
  cloneOps(
    rootId: NodeId,
    createId: () => NodeId,
    offset: { x: number; y: number } = { x: 0, y: 0 },
  ): { ops: CanvasOp[]; rootId: NodeId } | null {
    const root = this.nodes.get(rootId);
    if (!root) return null;
    const idMap = new Map<NodeId, NodeId>();
    const order = this.subtreeBreadthFirst(rootId);
    for (const id of order) idMap.set(id, createId());
    const ops: CanvasOp[] = [];
    for (const id of order) {
      const node = this.nodes.get(id);
      if (!node) continue;
      const newId = idMap.get(id) ?? createId();
      const parentId =
        id === rootId
          ? node.parentId
          : (idMap.get(node.parentId ?? "") ?? null);
      const copy: CanvasNode = {
        ...node,
        id: newId,
        parentId,
        children: [],
        name: id === rootId ? `${node.name} copy` : node.name,
      };
      if (id === rootId && node.frame) {
        copy.frame = {
          ...node.frame,
          x: node.frame.x + offset.x,
          y: node.frame.y + offset.y,
        };
      }
      let index: number | undefined;
      if (id === rootId) {
        const siblings = this.siblingsOf(rootId);
        index = siblings.indexOf(rootId) + 1;
      }
      ops.push({ op: "insert", node: copy, index });
    }
    return { ops, rootId: idMap.get(rootId) ?? rootId };
  }

  private requestFlush(): void {
    if (this.flushRequested) return;
    this.flushRequested = true;
    if (this.flushScheduler) this.flushScheduler();
    else queueMicrotask(this.flush);
  }

  private emitChange(change: StoreChange): void {
    for (const listener of this.changeListeners) listener(change);
  }

  private rebuildZOrder(): void {
    this.zOrder = new Map();
    this.artboardIds.forEach((id, i) => {
      this.zOrder.set(id, i);
    });
  }

  /** Records artboard membership for a subtree and returns its size. */
  private indexSubtree(rootId: NodeId, artboardId: NodeId): number {
    let count = 0;
    const stack = [rootId];
    while (stack.length > 0) {
      const id = stack.pop();
      if (id === undefined) break;
      const node = this.nodes.get(id);
      if (!node) continue;
      count++;
      this.artboardOfNode.set(id, artboardId);
      for (const child of node.children) stack.push(child);
    }
    return count;
  }

  private insert(
    input: Omit<CanvasNode, "children"> & { children?: readonly NodeId[] },
    index: number | undefined,
  ): boolean {
    if (this.nodes.has(input.id)) return false;
    const node: CanvasNode = { ...input, children: [] };
    if (node.parentId === null) {
      if (node.kind !== "artboard" || !node.frame) return false;
      this.nodes.set(node.id, node);
      this.artboardIds = insertAt(this.artboardIds, node.id, index);
      this.index.set(node.id, node.frame);
      this.artboardOfNode.set(node.id, node.id);
      this.nodeCounts.set(node.id, 1);
      return true;
    }
    const parent = this.nodes.get(node.parentId);
    if (!parent) return false;
    this.nodes.set(node.id, node);
    this.nodes.set(parent.id, {
      ...parent,
      children: insertAt(parent.children, node.id, index),
    });
    const artboardId = this.artboardOfNode.get(parent.id);
    if (artboardId) {
      this.artboardOfNode.set(node.id, artboardId);
      this.nodeCounts.set(
        artboardId,
        (this.nodeCounts.get(artboardId) ?? 0) + 1,
      );
    }
    return true;
  }

  private move(
    node: CanvasNode,
    parentId: NodeId | null,
    index: number | undefined,
  ): boolean {
    if (parentId === node.id) return false;
    if (parentId !== null && this.isAncestor(node.id, parentId)) return false;
    if (parentId !== null && !this.nodes.has(parentId)) return false;
    if ((parentId === null) !== (node.parentId === null)) {
      // Turning a layer into an artboard (or back) needs the write engine.
      return false;
    }
    if (parentId === null) {
      const without = this.artboardIds.filter((id) => id !== node.id);
      this.artboardIds = insertAt(without, node.id, index);
      return true;
    }
    const oldParent = node.parentId ? this.nodes.get(node.parentId) : undefined;
    if (oldParent) {
      this.nodes.set(oldParent.id, {
        ...oldParent,
        children: oldParent.children.filter((id) => id !== node.id),
      });
    }
    const newParent = this.nodes.get(parentId);
    if (!newParent) return false;
    this.nodes.set(parentId, {
      ...newParent,
      children: insertAt(newParent.children, node.id, index),
    });
    this.nodes.set(node.id, { ...node, parentId });
    const fromArtboard = this.artboardOfNode.get(node.id);
    const toArtboard = this.artboardOfNode.get(parentId);
    if (fromArtboard && toArtboard && fromArtboard !== toArtboard) {
      const count = this.indexSubtree(node.id, toArtboard);
      this.nodeCounts.set(
        fromArtboard,
        (this.nodeCounts.get(fromArtboard) ?? count) - count,
      );
      this.nodeCounts.set(
        toArtboard,
        (this.nodeCounts.get(toArtboard) ?? 0) + count,
      );
    }
    return true;
  }

  /** Removes a subtree and returns every removed id. */
  private remove(node: CanvasNode): NodeId[] {
    const removed = this.subtreeBreadthFirst(node.id);
    const artboardId = this.artboardOfNode.get(node.id);
    if (node.parentId === null) {
      this.artboardIds = this.artboardIds.filter((id) => id !== node.id);
      this.index.remove(node.id);
      this.nodeCounts.delete(node.id);
      this.artboardVersions.delete(node.id);
    } else {
      const parent = this.nodes.get(node.parentId);
      if (parent) {
        this.nodes.set(parent.id, {
          ...parent,
          children: parent.children.filter((id) => id !== node.id),
        });
      }
      if (artboardId) {
        this.nodeCounts.set(
          artboardId,
          Math.max(0, (this.nodeCounts.get(artboardId) ?? 0) - removed.length),
        );
      }
    }
    for (const id of removed) {
      this.nodes.delete(id);
      this.artboardOfNode.delete(id);
    }
    return removed;
  }
}

function insertAt<T>(
  list: readonly T[],
  item: T,
  index: number | undefined,
): T[] {
  const next = list.slice();
  if (index === undefined || index < 0 || index >= next.length) next.push(item);
  else next.splice(index, 0, item);
  return next;
}

export function createCanvasStore(snapshot?: CanvasPageSnapshot): CanvasStore {
  return new CanvasStore(snapshot);
}
