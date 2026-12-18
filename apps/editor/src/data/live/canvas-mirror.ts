// Keeps the canvas store in step with the live project. The canvas owns its
// own node records; this works out what the current page should look like
// from the protocol state and sends the store only the differences, so an
// agent's one-property write repaints one node.

import type {
  CanvasNode,
  CanvasOp,
  CanvasPageSnapshot,
  CanvasStore,
  ChangeOrigin,
  NodeId,
} from "@delight/canvas";
import type { Artboard, ArtboardId, Library, Node } from "@delight/protocol";
import { compareOrder } from "@/features/preview/tree";
import {
  artboardModes,
  type StyleContext,
  toCanvasArtboard,
  toCanvasNode,
} from "./node-style";

type Record_ = Omit<CanvasNode, "children">;

/** The page the canvas should show. */
export interface MirrorPage {
  pageId: string;
  name: string;
  /** Artboards on the page, back to front, with pending edits applied. */
  artboards: readonly Artboard[];
  /** Each artboard's nodes, with pending edits applied. */
  nodes: (artboardId: ArtboardId) => ReadonlyMap<string, Node> | undefined;
  library: Library;
}

interface ArtboardPlan {
  artboard: Artboard;
  nodes: ReadonlyMap<string, Node> | undefined;
  library: Library;
  records: Map<NodeId, Record_>;
  children: Map<NodeId, NodeId[]>;
  /** Node ids in tree order, the artboard first. */
  order: NodeId[];
}

interface CachedRecord {
  key: string;
  library: Library;
  record: Record_;
}

function byOrder(a: Node, b: Node): number {
  const order = compareOrder(a.order, b.order);
  if (order !== 0) return order;
  return compareOrder(a.id, b.id);
}

function baseString(node: Node, key: string): string | undefined {
  const value = node.props[key];
  return value?.kind === "string" ? value.value : undefined;
}

function shallowEqual(
  a: Readonly<Record<string, unknown>> | undefined,
  b: Readonly<Record<string, unknown>> | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  for (const key of keys) {
    if (a[key] !== b[key]) return false;
  }
  return true;
}

function sameRect(a: CanvasNode["frame"], b: CanvasNode["frame"]): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height
  );
}

function sameProps(
  a: Readonly<Record<string, unknown>> | undefined,
  b: Readonly<Record<string, unknown>> | undefined,
): boolean {
  if (a === b) return true;
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

/** What changed between a record the store holds and the one it should. */
function diffRecord(
  current: CanvasNode,
  next: Record_,
): CanvasOp | null | "replace" {
  if (current.kind !== next.kind) return "replace";
  const patch: Record<string, unknown> = {};
  let changed = false;
  const set = (key: string, value: unknown) => {
    patch[key] = value;
    changed = true;
  };
  if (current.name !== next.name) set("name", next.name);
  if (current.tag !== next.tag) set("tag", next.tag);
  if (current.text !== next.text) set("text", next.text);
  if (Boolean(current.hidden) !== Boolean(next.hidden))
    set("hidden", next.hidden);
  if (Boolean(current.locked) !== Boolean(next.locked))
    set("locked", next.locked);
  if (current.componentId !== next.componentId)
    set("componentId", next.componentId);
  if (current.slot !== next.slot) set("slot", next.slot);
  if (current.className !== next.className) set("className", next.className);
  if (!shallowEqual(current.style, next.style)) set("style", next.style);
  if (!shallowEqual(current.attrs, next.attrs)) set("attrs", next.attrs);
  if (!sameRect(current.frame, next.frame)) set("frame", next.frame);
  if (!sameProps(current.props, next.props)) set("props", next.props);
  return changed ? { op: "update", id: current.id, patch } : null;
}

export class CanvasMirror {
  private plans = new Map<ArtboardId, ArtboardPlan>();
  private records = new WeakMap<Node, CachedRecord>();
  private pageId: string | null = null;

  constructor(readonly store: CanvasStore) {}

  /** Which page the store holds now. */
  get currentPageId(): string | null {
    return this.pageId;
  }

  /** Replaces the whole page, for a page switch or a resync. */
  load(page: MirrorPage): void {
    const snapshot = this.snapshot(page);
    this.pageId = page.pageId;
    this.store.load(snapshot);
  }

  /**
   * Sends the store what changed. `dirty` names the artboards whose nodes
   * may have changed; every artboard frame is checked regardless. Ids in
   * `keep` are left alone even if the page no longer has them (layers the
   * canvas made that the runtime hasn't confirmed yet).
   */
  sync(
    page: MirrorPage,
    dirty: ReadonlySet<ArtboardId> | "all",
    origin: ChangeOrigin,
    keep: ReadonlySet<NodeId> = new Set(),
  ): void {
    if (this.pageId !== page.pageId) {
      this.load(page);
      return;
    }
    const store = this.store;
    const ops: CanvasOp[] = [];
    const sim = new Simulation(store);
    const wanted = new Set(page.artboards.map((artboard) => artboard.id));
    const plans = new Map<ArtboardId, ArtboardPlan>();
    const planFor = (artboard: Artboard) => {
      let plan = plans.get(artboard.id);
      if (!plan) {
        plan = this.plan(artboard, page.nodes(artboard.id), page.library);
        plans.set(artboard.id, plan);
      }
      return plan;
    };
    const isDirty = (id: ArtboardId) =>
      dirty === "all" || dirty.has(id) || !store.has(id);

    // Artboards that left the page.
    for (const id of [...store.getArtboardIds()]) {
      if (!wanted.has(id) && !keep.has(id)) {
        ops.push({ op: "delete", id });
        sim.remove(id);
      }
    }

    // Nodes that left a changed artboard.
    for (const artboard of page.artboards) {
      if (!isDirty(artboard.id) || !store.has(artboard.id)) continue;
      const plan = planFor(artboard);
      for (const id of store.subtreeBreadthFirst(artboard.id)) {
        if (plan.records.has(id) || keep.has(id) || !sim.exists(id)) continue;
        ops.push({ op: "delete", id });
        sim.remove(id);
      }
    }

    // Artboards in order, then each changed artboard's tree in order.
    const artboardIds = page.artboards.map((artboard) => artboard.id);
    artboardIds.forEach((id, index) => {
      const artboard = page.artboards[index];
      if (!artboard) return;
      const plan = isDirty(id) ? planFor(artboard) : undefined;
      const record =
        plan?.records.get(id) ?? toCanvasArtboard(artboard, undefined);
      this.place(sim, ops, record, null, artboardIds[index - 1] ?? null);
      if (!plan) return;
      for (const parentId of plan.order) {
        const kids = plan.children.get(parentId) ?? [];
        kids.forEach((childId, childIndex) => {
          const child = plan.records.get(childId);
          if (!child) return;
          this.place(sim, ops, child, parentId, kids[childIndex - 1] ?? null);
        });
      }
    });

    if (ops.length === 0) return;
    const result = store.apply(ops, origin);
    if (!result.ok) {
      // The store disagreed with what we expected; start over from the page.
      this.load(page);
    }
  }

  /** Puts one record where it belongs, inserting, moving or updating it. */
  private place(
    sim: Simulation,
    ops: CanvasOp[],
    record: Record_,
    parentId: NodeId | null,
    previousId: NodeId | null,
  ): void {
    const id = record.id;
    if (sim.exists(id)) {
      const current = this.store.getNode(id);
      const change = current ? diffRecord(current, record) : "replace";
      if (change === "replace") {
        ops.push({ op: "delete", id });
        sim.remove(id);
      } else {
        const kids = sim.children(parentId);
        const at = previousId === null ? 0 : kids.indexOf(previousId) + 1;
        if (sim.parentOf(id) !== parentId || kids[at] !== id) {
          sim.detach(id);
          const after = sim.children(parentId);
          const index = previousId === null ? 0 : after.indexOf(previousId) + 1;
          ops.push({ op: "move", id, parentId, index });
          sim.attach(id, parentId, index);
        }
        if (change) ops.push(change);
        return;
      }
    }
    const kids = sim.children(parentId);
    const index = previousId === null ? 0 : kids.indexOf(previousId) + 1;
    ops.push({ op: "insert", node: { ...record, parentId }, index });
    sim.insert(id, parentId, index);
  }

  /** A full snapshot of the page for `store.load`. */
  snapshot(page: MirrorPage): CanvasPageSnapshot {
    const nodes: CanvasNode[] = [];
    for (const artboard of page.artboards) {
      const plan = this.plan(artboard, page.nodes(artboard.id), page.library);
      for (const id of plan.order) {
        const record = plan.records.get(id);
        if (!record) continue;
        nodes.push({ ...record, children: plan.children.get(id) ?? [] });
      }
    }
    return {
      pageId: page.pageId,
      name: page.name,
      artboards: page.artboards.map((artboard) => artboard.id),
      nodes,
    };
  }

  /** Works out one artboard's records, reusing what hasn't changed. */
  private plan(
    artboard: Artboard,
    nodes: ReadonlyMap<string, Node> | undefined,
    library: Library,
  ): ArtboardPlan {
    const cached = this.plans.get(artboard.id);
    if (
      cached &&
      cached.artboard === artboard &&
      cached.nodes === nodes &&
      cached.library === library
    ) {
      return cached;
    }

    const records = new Map<NodeId, Record_>();
    const children = new Map<NodeId, NodeId[]>();
    const order: NodeId[] = [];
    records.set(artboard.id, toCanvasArtboard(artboard, undefined));

    const byParent = new Map<NodeId, Node[]>();
    const list = nodes ? [...nodes.values()] : [];
    for (const node of list) {
      const parent =
        node.parentId !== undefined && nodes?.has(node.parentId)
          ? node.parentId
          : artboard.id;
      let siblings = byParent.get(parent);
      if (!siblings) {
        siblings = [];
        byParent.set(parent, siblings);
      }
      siblings.push(node);
    }
    for (const siblings of byParent.values()) siblings.sort(byOrder);

    const modes = artboardModes(library, artboard);
    const modesKey = JSON.stringify(modes);
    const nodeById = (id: NodeId) => nodes?.get(id);

    const walk = (parentId: NodeId) => {
      order.push(parentId);
      const kids = byParent.get(parentId) ?? [];
      children.set(
        parentId,
        kids.map((kid) => kid.id),
      );
      const parentNode = nodeById(parentId);
      const parentLayout = parentNode
        ? {
            layout: baseString(parentNode, "layout"),
            direction: baseString(parentNode, "direction"),
          }
        : undefined;
      for (const kid of kids) {
        const grandkids = byParent.get(kid.id) ?? [];
        const hasAbsoluteChild = grandkids.some(
          (item) => baseString(item, "position") === "absolute",
        );
        const inInstance = parentNode?.kind === "instance";
        const ctx: StyleContext = {
          library,
          modes,
          parent: parentLayout,
          hasAbsoluteChild,
          inInstance,
        };
        const key = `${modesKey}|${parentId}|${parentLayout?.layout ?? ""}|${parentLayout?.direction ?? ""}|${hasAbsoluteChild}|${inInstance}`;
        const hit = this.records.get(kid);
        let record: Record_;
        if (hit && hit.key === key && hit.library === library) {
          record = hit.record;
        } else {
          record = toCanvasNode(kid, parentId, ctx);
          this.records.set(kid, { key, library, record });
        }
        records.set(kid.id, record);
        walk(kid.id);
      }
    };
    walk(artboard.id);

    const plan: ArtboardPlan = {
      artboard,
      nodes,
      library,
      records,
      children,
      order,
    };
    this.plans.set(artboard.id, plan);
    return plan;
  }
}

/**
 * The store's tree as it will be once the ops so far apply, so later ops
 * get the right indices. Reads from the store until a node is touched.
 */
class Simulation {
  private removed = new Set<NodeId>();
  private added = new Map<NodeId, NodeId | null>();
  private kids = new Map<NodeId | null, NodeId[]>();
  private parents = new Map<NodeId, NodeId | null>();

  constructor(private readonly store: CanvasStore) {}

  exists(id: NodeId): boolean {
    if (this.removed.has(id)) return false;
    return this.added.has(id) || this.store.has(id);
  }

  parentOf(id: NodeId): NodeId | null | undefined {
    if (this.parents.has(id)) return this.parents.get(id);
    return this.store.getNode(id)?.parentId;
  }

  children(parentId: NodeId | null): NodeId[] {
    let list = this.kids.get(parentId);
    if (!list) {
      const source =
        parentId === null
          ? this.store.getArtboardIds()
          : (this.store.getNode(parentId)?.children ?? []);
      list = source.filter((id) => !this.removed.has(id));
      this.kids.set(parentId, list);
    }
    return list;
  }

  detach(id: NodeId): void {
    const parentId = this.parentOf(id);
    if (parentId === undefined) return;
    const list = this.children(parentId);
    const index = list.indexOf(id);
    if (index >= 0) list.splice(index, 1);
  }

  attach(id: NodeId, parentId: NodeId | null, index: number): void {
    const list = this.children(parentId);
    list.splice(Math.max(0, Math.min(index, list.length)), 0, id);
    this.parents.set(id, parentId);
  }

  insert(id: NodeId, parentId: NodeId | null, index: number): void {
    this.removed.delete(id);
    this.added.set(id, parentId);
    this.kids.set(id, []);
    this.attach(id, parentId, index);
  }

  remove(id: NodeId): void {
    if (!this.exists(id)) return;
    this.detach(id);
    const stack = [id];
    while (stack.length > 0) {
      const current = stack.pop() as NodeId;
      stack.push(...this.children(current));
      this.removed.add(current);
      this.added.delete(current);
      this.kids.delete(current);
    }
  }
}
