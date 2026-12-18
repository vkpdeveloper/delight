// Steps: the person's writes as undo remembers them. Each write keeps the
// project as it was drawn just before it was sent and the records its
// patches brought back; a step is one write, or several from one drag or
// typing session.

import type {
  ArtboardId,
  Change,
  Op,
  OperationId,
  Patch,
} from "@delight/protocol";
import {
  artboardKey,
  asArtboard,
  changedFields,
  describe,
  lookup,
  nodeKey,
  pageKey,
} from "./records";
import type {
  EntityKey,
  EntityRecord,
  Touch,
  UndoWorld,
  WriteOutcome,
} from "./types";

/** Why a step that changed the library can't be undone here. */
export const LIBRARY_REFUSAL =
  "Token, component and asset changes can't be undone here yet. Restore a checkpoint to go back.";
export const PROJECT_REFUSAL =
  "Renaming the project can't be undone here. Rename it again instead.";

export type StepKind = "write" | "undo" | "redo";

export interface WriteRecord {
  operationId: OperationId;
  label: string;
  /** Milliseconds, when it was sent. */
  at: number;
  /** The project as drawn just before the write was sent. */
  before: UndoWorld;
  touches: Map<EntityKey, Touch>;
  status: "pending" | "accepted" | "failed";
  /** Why the step can't be undone, when something it changed wasn't seen. */
  refused?: string;
  done: Promise<WriteOutcome>;
}

export interface Step {
  id: number;
  kind: StepKind;
  /** The label of the original write, without "Undo: " or "Redo: ". */
  label?: string;
  /** Writes made with the same gesture ID join one step. */
  gesture?: string;
  /** What the writes act on, so a drag's writes join one step. */
  footprint: string;
  writes: WriteRecord[];
}

/** What a batch of ops acts on, by op name and target IDs. */
export function footprintOf(ops: readonly Op[]): string {
  const parts = ops.map((op) => {
    const ids: string[] = [];
    const item = op as Record<string, unknown>;
    for (const name of ["nodeId", "artboardId", "pageId", "variableId"]) {
      const value = item[name];
      if (typeof value === "string") ids.push(value);
    }
    const list = item.nodeIds;
    if (Array.isArray(list)) ids.push(...list.map(String));
    return `${op.op}(${ids.sort().join(",")})`;
  });
  return parts.sort().join(";");
}

function setTouch(
  write: WriteRecord,
  key: EntityKey,
  after: EntityRecord | undefined,
  hint?: ArtboardId,
): void {
  const existing = write.touches.get(key);
  if (existing) {
    existing.after = after;
    return;
  }
  write.touches.set(key, {
    key,
    before: lookup(write.before, key, hint),
    after,
  });
}

function removeArtboard(write: WriteRecord, id: ArtboardId): void {
  setTouch(write, artboardKey(id), undefined);
  const artboard = asArtboard(lookup(write.before, artboardKey(id)));
  if (!artboard) return;
  const nodes = write.before.nodes.get(id);
  if (!nodes) {
    write.refused ??= `Undo can't bring back ${describe({ kind: "artboard", value: artboard })}: its layers weren't loaded when it was deleted.`;
    return;
  }
  for (const node of nodes.values()) {
    if (!write.touches.has(nodeKey(node.id))) {
      setTouch(write, nodeKey(node.id), undefined, id);
    }
  }
}

/** Adds one change of a patch for this write. */
export function observeChange(write: WriteRecord, change: Change): void {
  switch (change.type) {
    case "pageUpserted":
      setTouch(write, pageKey(change.page.id), {
        kind: "page",
        value: change.page,
      });
      break;
    case "pageRemoved": {
      setTouch(write, pageKey(change.id), undefined);
      for (const artboard of write.before.artboards.values()) {
        if (artboard.pageId === change.id) removeArtboard(write, artboard.id);
      }
      break;
    }
    case "artboardUpserted":
      setTouch(write, artboardKey(change.artboard.id), {
        kind: "artboard",
        value: change.artboard,
      });
      break;
    case "artboardRemoved":
      removeArtboard(write, change.id);
      break;
    case "nodeUpserted":
      setTouch(
        write,
        nodeKey(change.node.id),
        { kind: "node", value: change.node },
        change.node.artboardId,
      );
      break;
    case "nodeRemoved":
      setTouch(write, nodeKey(change.id), undefined);
      break;
    case "projectUpdated":
      write.refused ??= PROJECT_REFUSAL;
      break;
    case "collectionUpserted":
    case "collectionRemoved":
    case "variableUpserted":
    case "variableRemoved":
    case "componentUpserted":
    case "componentRemoved":
    case "assetUpserted":
    case "assetRemoved":
    case "policyUpdated":
    case "exceptionUpserted":
    case "exceptionRemoved":
      write.refused ??= LIBRARY_REFUSAL;
      break;
    default:
      // Issues are found by checks after a write; undo leaves them alone.
      break;
  }
}

/** Adds a patch's changes, when the patch came from this write. */
export function observePatch(write: WriteRecord, patch: Patch): boolean {
  if (patch.operationId !== write.operationId) return false;
  for (const change of patch.changes) observeChange(write, change);
  return true;
}

/**
 * What a step changed, merged over its writes: each thing as it was
 * before the first write that touched it and after the last.
 */
export function touchesOf(step: Step): Touch[] {
  const merged = new Map<EntityKey, Touch>();
  for (const write of step.writes) {
    if (write.status === "failed") continue;
    for (const touch of write.touches.values()) {
      const existing = merged.get(touch.key);
      if (existing) existing.after = touch.after;
      else merged.set(touch.key, { ...touch });
    }
  }
  return [...merged.values()].filter((touch) => {
    if (!touch.before && !touch.after) return false;
    if (touch.before && touch.after) {
      return changedFields(touch.before, touch.after).length > 0;
    }
    return true;
  });
}

/** Why the step can't be undone at all, if it can't. */
export function refusalOf(step: Step): string | undefined {
  for (const write of step.writes) {
    if (write.status !== "failed" && write.refused) return write.refused;
  }
  return undefined;
}

/** The newest write of the step. */
export function lastWrite(step: Step): WriteRecord | undefined {
  return step.writes.at(-1);
}
