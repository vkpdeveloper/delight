// Planning an undo: the ops that put back what a step changed, checked
// field by field against the project as it is now. A field someone else
// changed since stops the undo; fields nobody touched since go back;
// everything else is left as it is.

import type {
  ActorId,
  Artboard,
  ArtboardId,
  Node,
  NodeId,
  Op,
  Page,
  PageId,
} from "@delight/protocol";
import { compareOrder } from "@/features/preview/tree";
import {
  artboardKey,
  asArtboard,
  asNode,
  asPage,
  changedFields,
  describe,
  fieldOf,
  findNode,
  lookup,
  nodeKey,
  pageKey,
  same,
} from "./records";
import type {
  Blocked,
  EntityKey,
  EntityRecord,
  Touch,
  UndoWorld,
} from "./types";

export type Plan = { ok: true; ops: Op[] } | { ok: false; blocked: Blocked };

/** Who last changed a record, when the record says. */
function editorOf(record: EntityRecord): ActorId | undefined {
  return record.kind === "page" ? undefined : record.value.lastEditedBy;
}

function artboardOfRecord(
  record: EntityRecord | undefined,
): ArtboardId | undefined {
  return asNode(record)?.artboardId;
}

interface Item {
  id: string;
  order: string;
}

/** Sibling lists as they will be while the plan's ops run. */
class Lists {
  private lists = new Map<string, Item[]>();

  constructor(private world: UndoWorld) {}

  private sorted(items: Item[]): Item[] {
    return items.sort(
      (a, b) => compareOrder(a.order, b.order) || compareOrder(a.id, b.id),
    );
  }

  private load(slot: string): Item[] {
    const existing = this.lists.get(slot);
    if (existing) return existing;
    let items: Item[] = [];
    if (slot === "pages") {
      items = this.world.pages.map((page) => ({
        id: page.id,
        order: page.order,
      }));
    } else if (slot.startsWith("page:")) {
      const pageId = slot.slice("page:".length);
      for (const artboard of this.world.artboards.values()) {
        if (artboard.pageId === pageId) {
          items.push({ id: artboard.id, order: artboard.order });
        }
      }
    } else {
      const [, artboardId = "", parentId] = slot.split(":");
      for (const node of this.world.nodes.get(artboardId)?.values() ?? []) {
        if ((node.parentId ?? "") === (parentId ?? "")) {
          items.push({ id: node.id, order: node.order });
        }
      }
    }
    const list = this.sorted(items);
    this.lists.set(slot, list);
    return list;
  }

  /** Takes an item out of a list, as a move or delete does. */
  remove(slot: string, id: string): void {
    const list = this.load(slot);
    const at = list.findIndex((item) => item.id === id);
    if (at >= 0) list.splice(at, 1);
  }

  /**
   * The index that puts `id` back where its old order key sorts among
   * the others, and records it there.
   */
  place(slot: string, id: string, order: string): number {
    this.remove(slot, id);
    const list = this.load(slot);
    let index = 0;
    while (index < list.length) {
      const item = list[index];
      if (!item || compareOrder(item.order, order) > 0) break;
      index += 1;
    }
    list.splice(index, 0, { id, order });
    return index;
  }
}

function nodeSlot(node: Pick<Node, "artboardId" | "parentId">): string {
  return `nodes:${node.artboardId}:${node.parentId ?? ""}`;
}

function artboardSlot(pageId: PageId): string {
  return `page:${pageId}`;
}

const position = (index: number) => ({ kind: "index" as const, index });

/** Builds the undo of `touches` against `world`. */
export function plan(touches: readonly Touch[], world: UndoWorld): Plan {
  const created = new Set<EntityKey>();
  const deleted = new Set<EntityKey>();
  for (const touch of touches) {
    if (!touch.before) created.add(touch.key);
    else if (!touch.after) deleted.add(touch.key);
  }

  const current = (touch: Touch): EntityRecord | undefined => {
    const hint =
      artboardOfRecord(touch.after) ?? artboardOfRecord(touch.before);
    return lookup(world, touch.key, hint);
  };

  /** Whether the layers of an artboard can be read now. */
  const loaded = (artboardId: ArtboardId) => world.nodes.has(artboardId);
  const exists = (key: EntityKey) =>
    lookup(world, key) !== undefined || deleted.has(key);

  // ---- checks

  for (const touch of touches) {
    const now = current(touch);
    const record = (touch.after ?? touch.before) as EntityRecord;
    const what = describe(record);
    const node = asNode(record);
    if (
      node &&
      world.artboards.has(node.artboardId) &&
      !loaded(node.artboardId)
    ) {
      return { ok: false, blocked: { reason: "notLoaded", what } };
    }
    if (!touch.before && touch.after) {
      if (!now) continue;
      const fields = changedFields(touch.after, now);
      const [field] = fields;
      if (field !== undefined) {
        return {
          ok: false,
          blocked: { reason: "changedLater", what, field, by: editorOf(now) },
        };
      }
      const foreign = foreignChild(touch.after, world, created);
      if (foreign) return { ok: false, blocked: foreign };
    } else if (touch.before && !touch.after) {
      if (now) return { ok: false, blocked: { reason: "restored", what } };
      if (!parentExists(touch.before, exists)) {
        return { ok: false, blocked: { reason: "parentGone", what } };
      }
    } else if (touch.before && touch.after) {
      if (!now) return { ok: false, blocked: { reason: "deletedLater", what } };
      for (const field of changedFields(touch.before, touch.after)) {
        const value = fieldOf(now, field);
        if (same(value, fieldOf(touch.after, field))) {
          if (field === "kind" || field === "slot") {
            return {
              ok: false,
              blocked: { reason: "unsupported", what, change: field },
            };
          }
          if (field === "instance" && !instanceRevertible(touch)) {
            return {
              ok: false,
              blocked: { reason: "unsupported", what, change: field },
            };
          }
          if (field === "place" && !parentExists(touch.before, exists)) {
            return { ok: false, blocked: { reason: "parentGone", what } };
          }
          continue;
        }
        if (same(value, fieldOf(touch.before, field))) continue;
        return {
          ok: false,
          blocked: { reason: "changedLater", what, field, by: editorOf(now) },
        };
      }
    }
  }

  return { ok: true, ops: build(touches, world, created, deleted, current) };
}

/** Whether what a deleted or moved thing sat in still exists. */
function parentExists(
  record: EntityRecord,
  exists: (key: EntityKey) => boolean,
): boolean {
  if (record.kind === "page") return true;
  if (record.kind === "artboard") return exists(pageKey(record.value.pageId));
  const node = record.value;
  if (!exists(artboardKey(node.artboardId))) return false;
  return node.parentId === undefined || exists(nodeKey(node.parentId));
}

/** Something someone else put inside a thing the step created. */
function foreignChild(
  record: EntityRecord,
  world: UndoWorld,
  created: Set<EntityKey>,
): Blocked | undefined {
  const what = describe(record);
  const found = (child: EntityRecord): Blocked => ({
    reason: "addedInside",
    what,
    child: describe(child),
    by: editorOf(child),
  });
  if (record.kind === "page") {
    for (const artboard of world.artboards.values()) {
      if (
        artboard.pageId === record.value.id &&
        !created.has(artboardKey(artboard.id))
      ) {
        return found({ kind: "artboard", value: artboard });
      }
    }
    return undefined;
  }
  if (record.kind === "artboard") {
    const nodes = world.nodes.get(record.value.id);
    if (!nodes) return { reason: "notLoaded", what };
    for (const node of nodes.values()) {
      if (!created.has(nodeKey(node.id))) {
        return found({ kind: "node", value: node });
      }
    }
    return undefined;
  }
  for (const node of world.nodes.get(record.value.artboardId)?.values() ?? []) {
    if (node.parentId === record.value.id && !created.has(nodeKey(node.id))) {
      return found({ kind: "node", value: node });
    }
  }
  return undefined;
}

/** A component change undo can put back with `setInstance`. */
function instanceRevertible(touch: Touch): boolean {
  const before = asNode(touch.before)?.instance;
  const after = asNode(touch.after)?.instance;
  if (!before || !after) return false;
  const covers = (a: Record<string, unknown>, b: Record<string, unknown>) =>
    Object.keys(b).every((key) => key in a);
  return (
    covers(before.variants ?? {}, after.variants ?? {}) &&
    covers(before.props ?? {}, after.props ?? {})
  );
}

function depth(node: Node, find: (id: NodeId) => Node | undefined): number {
  let count = 0;
  let parent = node.parentId;
  const seen = new Set<string>();
  while (parent !== undefined && !seen.has(parent)) {
    seen.add(parent);
    count += 1;
    parent = find(parent)?.parentId;
  }
  return count;
}

function build(
  touches: readonly Touch[],
  world: UndoWorld,
  created: Set<EntityKey>,
  deleted: Set<EntityKey>,
  current: (touch: Touch) => EntityRecord | undefined,
): Op[] {
  const lists = new Lists(world);
  const ops = {
    open: [] as Op[],
    pages: [] as Op[],
    artboards: [] as Op[],
    inserts: [] as Op[],
    hidden: [] as Op[],
    moves: [] as Op[],
    patches: [] as Op[],
    deletes: [] as Op[],
    close: [] as Op[],
  };

  // Artboards and layers that ops below edit; locked ones open first.
  const editedArtboards = new Set<ArtboardId>();
  const editedNodes = new Map<NodeId, Node>();
  // Final lock state wanted for things the plan touches.
  const lockNodes = new Map<NodeId, boolean>();
  const lockArtboards = new Map<ArtboardId, boolean>();

  const beforeNodes = new Map<NodeId, Node>();
  for (const touch of touches) {
    const node = asNode(touch.before);
    if (node) beforeNodes.set(node.id, node);
  }
  const findAny = (id: NodeId) => beforeNodes.get(id) ?? findNode(world, id);

  // ---- pages and artboards the step deleted come back first

  const deletedPages = touches
    .map((touch) => (deleted.has(touch.key) ? asPage(touch.before) : undefined))
    .filter((page): page is Page => page !== undefined)
    .sort((a, b) => compareOrder(a.order, b.order));
  for (const page of deletedPages) {
    const index = lists.place("pages", page.id, page.order);
    ops.pages.push({
      op: "createPage",
      id: page.id,
      name: page.name,
      position: position(index),
    });
  }

  const deletedArtboards = touches
    .map((touch) =>
      deleted.has(touch.key) ? asArtboard(touch.before) : undefined,
    )
    .filter((artboard): artboard is Artboard => artboard !== undefined)
    .sort((a, b) => compareOrder(a.order, b.order));
  for (const artboard of deletedArtboards) {
    ops.artboards.push({
      op: "createArtboard",
      id: artboard.id,
      pageId: artboard.pageId,
      name: artboard.name,
      x: artboard.x,
      y: artboard.y,
      width: artboard.width,
      height: artboard.height,
      modes: artboard.modes ?? {},
    });
    const index = lists.place(
      artboardSlot(artboard.pageId),
      artboard.id,
      artboard.order,
    );
    ops.artboards.push({
      op: "moveArtboard",
      artboardId: artboard.id,
      pageId: artboard.pageId,
      position: position(index),
    });
    if (artboard.locked) lockArtboards.set(artboard.id, true);
  }

  // ---- changed pages and artboards

  for (const touch of touches) {
    if (!touch.before || !touch.after) continue;
    const now = current(touch);
    if (!now) continue;
    const revert = changedFields(touch.before, touch.after).filter((field) =>
      same(fieldOf(now, field), fieldOf(touch.after as EntityRecord, field)),
    );
    if (revert.length === 0) continue;
    const page = asPage(touch.before);
    if (page) {
      if (revert.includes("name")) {
        ops.pages.push({ op: "renamePage", pageId: page.id, name: page.name });
      }
      if (revert.includes("place")) {
        const index = lists.place("pages", page.id, page.order);
        ops.pages.push({
          op: "movePage",
          pageId: page.id,
          position: position(index),
        });
      }
      continue;
    }
    const artboard = asArtboard(touch.before);
    if (artboard) {
      const update: Extract<Op, { op: "updateArtboard" }> = {
        op: "updateArtboard",
        artboardId: artboard.id,
      };
      let changed = false;
      for (const field of revert) {
        if (field === "name") update.name = artboard.name;
        else if (field === "x") update.x = artboard.x;
        else if (field === "y") update.y = artboard.y;
        else if (field === "width") update.width = artboard.width;
        else if (field === "height") update.height = artboard.height;
        else if (field === "modes") update.modes = artboard.modes ?? {};
        else continue;
        changed = true;
      }
      if (changed) {
        ops.artboards.push(update);
        editedArtboards.add(artboard.id);
      }
      if (revert.includes("locked")) {
        lockArtboards.set(artboard.id, artboard.locked ?? false);
      }
      if (revert.includes("place")) {
        const was = asArtboard(now);
        if (was) lists.remove(artboardSlot(was.pageId), was.id);
        const index = lists.place(
          artboardSlot(artboard.pageId),
          artboard.id,
          artboard.order,
        );
        ops.artboards.push({
          op: "moveArtboard",
          artboardId: artboard.id,
          pageId: artboard.pageId,
          position: position(index),
        });
      }
    }
  }

  // ---- layers the step deleted, each subtree in one insert

  const deletedNodes = new Map<NodeId, Node>();
  for (const touch of touches) {
    const node = deleted.has(touch.key) ? asNode(touch.before) : undefined;
    if (node) deletedNodes.set(node.id, node);
  }
  const childrenOf = new Map<string, Node[]>();
  for (const node of deletedNodes.values()) {
    const parent = node.parentId ?? "";
    const list = childrenOf.get(parent) ?? [];
    list.push(node);
    childrenOf.set(parent, list);
  }
  for (const list of childrenOf.values()) {
    list.sort((a, b) => compareOrder(a.order, b.order));
  }
  const roots = [...deletedNodes.values()]
    .filter(
      (node) => node.parentId === undefined || !deletedNodes.has(node.parentId),
    )
    .sort(
      (a, b) =>
        depth(a, findAny) - depth(b, findAny) || compareOrder(a.order, b.order),
    );
  for (const root of roots) {
    const nodes: Extract<Op, { op: "insertNodes" }>["nodes"] = [];
    const visit = (node: Node, isRoot: boolean) => {
      nodes.push({
        id: node.id,
        parentId: isRoot ? undefined : node.parentId,
        kind: node.kind,
        name: node.name,
        props: node.props ?? {},
        instance: node.instance,
        slot: node.slot,
      });
      if (node.visible === false) {
        ops.hidden.push(patchOp(node.id, { visible: false }));
      }
      if (node.locked) lockNodes.set(node.id, true);
      for (const child of childrenOf.get(node.id) ?? []) visit(child, false);
    };
    visit(root, true);
    const index = lists.place(nodeSlot(root), root.id, root.order);
    ops.inserts.push({
      op: "insertNodes",
      parent: { artboardId: root.artboardId, nodeId: root.parentId },
      position: position(index),
      nodes,
    });
    editedArtboards.add(root.artboardId);
  }

  // ---- changed layers: moves (parents first), then fields

  const changedNodes: { before: Node; now: Node; revert: string[] }[] = [];
  for (const touch of touches) {
    const before = asNode(touch.before);
    const after = asNode(touch.after);
    if (!before || !after) continue;
    const now = asNode(current(touch));
    if (!now) continue;
    const revert = changedFields(
      touch.before as EntityRecord,
      touch.after as EntityRecord,
    ).filter((field) =>
      same(
        fieldOf({ kind: "node", value: now }, field),
        fieldOf({ kind: "node", value: after }, field),
      ),
    );
    if (revert.length > 0) changedNodes.push({ before, now, revert });
  }
  changedNodes.sort(
    (a, b) => depth(a.before, findAny) - depth(b.before, findAny),
  );
  for (const { before, now, revert } of changedNodes) {
    if (revert.includes("place")) {
      lists.remove(nodeSlot(now), now.id);
      const index = lists.place(nodeSlot(before), before.id, before.order);
      ops.moves.push({
        op: "moveNodes",
        nodeIds: [before.id],
        parent: { artboardId: before.artboardId, nodeId: before.parentId },
        position: position(index),
      });
      editedArtboards.add(now.artboardId);
      editedArtboards.add(before.artboardId);
      editedNodes.set(now.id, now);
    }
    const patch: { name?: string; visible?: boolean } = {};
    const set: Record<string, unknown> = {};
    const unset: string[] = [];
    for (const field of revert) {
      if (field === "name") patch.name = before.name;
      else if (field === "visible") patch.visible = before.visible ?? true;
      else if (field === "locked")
        lockNodes.set(before.id, before.locked ?? false);
      else if (field.startsWith("props.")) {
        const key = field.slice("props.".length);
        const value = before.props?.[key];
        if (value === undefined) unset.push(key);
        else set[key] = value;
      }
    }
    if (
      patch.name !== undefined ||
      patch.visible !== undefined ||
      unset.length > 0 ||
      Object.keys(set).length > 0
    ) {
      ops.patches.push({
        op: "patchNode",
        nodeId: before.id,
        ...patch,
        set: set as Extract<Op, { op: "patchNode" }>["set"],
        unset,
      });
      editedArtboards.add(now.artboardId);
      editedNodes.set(now.id, now);
    }
    if (revert.includes("instance") && before.instance) {
      const nowInstance = now.instance;
      ops.patches.push({
        op: "setInstance",
        nodeId: before.id,
        componentId:
          nowInstance?.componentId !== before.instance.componentId
            ? before.instance.componentId
            : undefined,
        variants: before.instance.variants ?? {},
        props: before.instance.props ?? {},
        reset: [],
        resetAll: false,
      });
      editedArtboards.add(now.artboardId);
      editedNodes.set(now.id, now);
    }
    if (lockNodes.has(before.id)) editedArtboards.add(now.artboardId);
  }

  // ---- what the step created goes last

  const createdRoots: NodeId[] = [];
  for (const touch of touches) {
    if (!created.has(touch.key)) continue;
    const now = current(touch);
    if (!now) continue;
    if (now.kind === "node") {
      const node = now.value;
      if (created.has(artboardKey(node.artboardId))) continue;
      if (node.parentId !== undefined && created.has(nodeKey(node.parentId))) {
        continue;
      }
      createdRoots.push(node.id);
      editedArtboards.add(node.artboardId);
      // Locked layers inside it would stop the delete.
      for (const inside of subtree(node, world)) {
        if (inside.locked) editedNodes.set(inside.id, inside);
      }
    } else if (now.kind === "artboard") {
      if (created.has(pageKey(now.value.pageId))) continue;
      ops.deletes.push({ op: "deleteArtboard", artboardId: now.value.id });
    } else {
      ops.deletes.push({ op: "deletePage", pageId: now.value.id });
    }
  }
  if (createdRoots.length > 0) {
    ops.deletes.unshift({ op: "deleteNodes", nodeIds: createdRoots });
  }

  // ---- locks: open what the ops edit, then lock again what should be

  const deletedByPlan = new Set<NodeId>();
  for (const id of createdRoots) {
    const node = findNode(world, id);
    if (node)
      for (const inside of subtree(node, world)) deletedByPlan.add(inside.id);
  }
  for (const [id] of lockNodes) {
    const node = findNode(world, id);
    if (node) editedArtboards.add(node.artboardId);
  }
  for (const artboardId of editedArtboards) {
    const artboard = world.artboards.get(artboardId);
    if (artboard?.locked) {
      ops.open.push({
        op: "updateArtboard",
        artboardId,
        locked: false,
      });
      if (!lockArtboards.has(artboardId)) lockArtboards.set(artboardId, true);
    }
  }
  for (const node of editedNodes.values()) {
    if (!node.locked) continue;
    ops.open.push(patchOp(node.id, { locked: false }));
    if (!lockNodes.has(node.id) && !deletedByPlan.has(node.id)) {
      lockNodes.set(node.id, true);
    }
  }
  const opened = new Set(
    [...editedNodes.values()]
      .filter((node) => node.locked)
      .map((node) => node.id),
  );
  for (const [id, locked] of lockNodes) {
    if (deletedByPlan.has(id)) continue;
    const now = findNode(world, id);
    const isNow = opened.has(id) ? false : (now?.locked ?? false);
    if (isNow !== locked) ops.close.push(patchOp(id, { locked }));
  }
  const openedArtboards = new Set(
    [...editedArtboards].filter((id) => world.artboards.get(id)?.locked),
  );
  for (const [id, locked] of lockArtboards) {
    if (deleted.has(artboardKey(id)) && !locked) continue;
    const now = world.artboards.get(id);
    const isNow = openedArtboards.has(id) ? false : (now?.locked ?? false);
    if (isNow !== locked) {
      ops.close.push({ op: "updateArtboard", artboardId: id, locked });
    }
  }

  return [
    ...ops.open,
    ...ops.pages,
    ...ops.artboards,
    ...ops.inserts,
    ...ops.hidden,
    ...ops.moves,
    ...ops.patches,
    ...ops.deletes,
    ...ops.close,
  ];
}

function patchOp(
  nodeId: NodeId,
  fields: { visible?: boolean; locked?: boolean },
): Op {
  return { op: "patchNode", nodeId, ...fields, set: {}, unset: [] };
}

/** A layer and everything inside it, as the world has it now. */
function subtree(root: Node, world: UndoWorld): Node[] {
  const nodes = world.nodes.get(root.artboardId);
  if (!nodes) return [root];
  const out: Node[] = [root];
  const ids = new Set([root.id]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const node of nodes.values()) {
      if (
        node.parentId !== undefined &&
        ids.has(node.parentId) &&
        !ids.has(node.id)
      ) {
        ids.add(node.id);
        out.push(node);
        grew = true;
      }
    }
  }
  return out;
}
