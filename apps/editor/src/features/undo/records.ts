// Pages, artboards and layers as undo compares them: by field, leaving out
// bookkeeping (revisions and who edited last) that every write changes.

import type {
  Artboard,
  ArtboardId,
  Node,
  NodeId,
  Page,
  PageId,
} from "@delight/protocol";
import { PROPERTY_LABELS } from "@/features/inspector/model/values";
import type { EntityKey, EntityRecord, UndoWorld } from "./types";

export function pageKey(id: PageId): EntityKey {
  return `page:${id}`;
}

export function artboardKey(id: ArtboardId): EntityKey {
  return `artboard:${id}`;
}

export function nodeKey(id: NodeId): EntityKey {
  return `node:${id}`;
}

export function keyOf(record: EntityRecord): EntityKey {
  switch (record.kind) {
    case "page":
      return pageKey(record.value.id);
    case "artboard":
      return artboardKey(record.value.id);
    case "node":
      return nodeKey(record.value.id);
  }
}

/** The ID part of a key. */
export function idOf(key: EntityKey): string {
  return key.slice(key.indexOf(":") + 1);
}

/** JSON with object keys sorted, so equal values print the same. */
export function stable(value: unknown): string {
  if (value === undefined) return "undefined";
  return JSON.stringify(value, (_key, item: unknown) => {
    if (item && typeof item === "object" && !Array.isArray(item)) {
      const sorted: Record<string, unknown> = {};
      for (const name of Object.keys(item).sort()) {
        sorted[name] = (item as Record<string, unknown>)[name];
      }
      return sorted;
    }
    return item;
  });
}

export function same(a: unknown, b: unknown): boolean {
  return a === b || stable(a) === stable(b);
}

/**
 * The fields undo restores, by name. Layer properties are `props.<key>`;
 * `place` is where a thing sits (parent and order).
 */
export function fieldsOf(record: EntityRecord): Map<string, unknown> {
  const fields = new Map<string, unknown>();
  switch (record.kind) {
    case "page": {
      const page = record.value;
      fields.set("name", page.name);
      fields.set("place", { order: page.order });
      break;
    }
    case "artboard": {
      const artboard = record.value;
      fields.set("name", artboard.name);
      fields.set("place", { pageId: artboard.pageId, order: artboard.order });
      fields.set("x", artboard.x);
      fields.set("y", artboard.y);
      fields.set("width", artboard.width);
      fields.set("height", artboard.height);
      fields.set("modes", artboard.modes ?? {});
      fields.set("locked", artboard.locked ?? false);
      break;
    }
    case "node": {
      const node = record.value;
      fields.set("place", {
        artboardId: node.artboardId,
        parentId: node.parentId ?? null,
        order: node.order,
      });
      fields.set("kind", node.kind);
      fields.set("name", node.name);
      fields.set("visible", node.visible ?? true);
      fields.set("locked", node.locked ?? false);
      fields.set("instance", node.instance ?? null);
      fields.set("slot", node.slot ?? null);
      for (const [key, value] of Object.entries(node.props ?? {})) {
        fields.set(`props.${key}`, value);
      }
      break;
    }
  }
  return fields;
}

/** Field names whose values differ between two records of one thing. */
export function changedFields(a: EntityRecord, b: EntityRecord): string[] {
  const left = fieldsOf(a);
  const right = fieldsOf(b);
  const names = new Set([...left.keys(), ...right.keys()]);
  return [...names].filter((name) => !same(left.get(name), right.get(name)));
}

/** A field's value on a record; absent props read as `undefined`. */
export function fieldOf(record: EntityRecord, name: string): unknown {
  return fieldsOf(record).get(name);
}

/** "the layer Card", "the artboard Desktop", "the page Settings". */
export function nameOf(record: EntityRecord): string {
  const word =
    record.kind === "node"
      ? "layer"
      : record.kind === "artboard"
        ? "artboard"
        : "page";
  return `the ${word} ${record.value.name}`;
}

/** A field name as a person reads it. */
export function describeField(name: string): string {
  if (name.startsWith("props.")) return name.slice("props.".length);
  switch (name) {
    case "place":
      return "its position in the list";
    case "visible":
      return "visibility";
    case "locked":
      return "the lock";
    case "x":
    case "y":
      return "the position";
    case "width":
    case "height":
      return "the size";
    case "instance":
      return "the component settings";
    default:
      // A style key such as paddingTop reads as the inspector names it.
      return PROPERTY_LABELS[name]?.toLowerCase() ?? name;
  }
}

/** Finds a layer in a world, looking on `hint` first. */
export function findNode(
  world: UndoWorld,
  id: NodeId,
  hint?: ArtboardId,
): Node | undefined {
  if (hint !== undefined) {
    const node = world.nodes.get(hint)?.get(id);
    if (node) return node;
  }
  for (const nodes of world.nodes.values()) {
    const node = nodes.get(id);
    if (node) return node;
  }
  return undefined;
}

/** A thing's record in a world, if it exists there. */
export function lookup(
  world: UndoWorld,
  key: EntityKey,
  hint?: ArtboardId,
): EntityRecord | undefined {
  const id = idOf(key);
  if (key.startsWith("page:")) {
    const page = world.pages.find((item) => item.id === id);
    return page ? { kind: "page", value: page } : undefined;
  }
  if (key.startsWith("artboard:")) {
    const artboard = world.artboards.get(id);
    return artboard ? { kind: "artboard", value: artboard } : undefined;
  }
  const node = findNode(world, id, hint);
  return node ? { kind: "node", value: node } : undefined;
}

export function asPage(record: EntityRecord | undefined): Page | undefined {
  return record?.kind === "page" ? record.value : undefined;
}

export function asArtboard(
  record: EntityRecord | undefined,
): Artboard | undefined {
  return record?.kind === "artboard" ? record.value : undefined;
}

export function asNode(record: EntityRecord | undefined): Node | undefined {
  return record?.kind === "node" ? record.value : undefined;
}
