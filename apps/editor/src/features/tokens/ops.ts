// Builders for the token ops the editor sends. Each returns ops in the
// contract's shape with every defaulted field present.

import {
  type CollectionId,
  type ModeId,
  type NodeId,
  newCollectionId,
  newModeId,
  newVariableId,
  type Op,
  type PropKey,
  type VariableCollection,
  type VariableId,
  type VariableTier,
  type VariableType,
  type VariableValue,
} from "@delight/protocol";
import type { BindTarget } from "./types";

export function setValueOp(
  variableId: VariableId,
  modeId: ModeId,
  value: VariableValue,
): Op {
  return { op: "updateVariable", variableId, values: { [modeId]: value } };
}

export function renameOp(
  variableId: VariableId,
  name: string,
  cssName: string,
): Op {
  return { op: "updateVariable", variableId, name, cssName, values: {} };
}

export function duplicateOp(variableId: VariableId, name: string): Op {
  return { op: "duplicateVariable", variableId, id: newVariableId(), name };
}

export function createVariableOp(input: {
  collection: VariableCollection;
  name: string;
  type: VariableType;
  tier: VariableTier;
  value: VariableValue;
}): Op {
  const values: Record<ModeId, VariableValue> = {};
  for (const mode of input.collection.modes) {
    values[mode.id] = input.value;
  }
  return {
    op: "createVariable",
    id: newVariableId(),
    collectionId: input.collection.id,
    name: input.name,
    type: input.type,
    tier: input.tier,
    values,
    description: "",
  };
}

/** A new token that aliases `source` in every mode of its collection. */
export function createAliasOp(input: {
  source: VariableId;
  collection: VariableCollection;
  name: string;
  type: VariableType;
  tier: VariableTier;
}): Op {
  return createVariableOp({
    ...input,
    value: { kind: "alias", variableId: input.source },
  });
}

export function deleteOp(variableId: VariableId, replacement?: VariableId): Op {
  return replacement
    ? { op: "deleteVariable", variableId, replacement }
    : { op: "deleteVariable", variableId };
}

export function replaceOp(from: VariableId, to: VariableId): Op {
  return { op: "replaceVariable", from, to, artboardIds: [] };
}

export function bindOp(target: BindTarget, variableId: VariableId): Op {
  return {
    op: "patchNode",
    nodeId: target.nodeId,
    set: { [target.propKey]: { kind: "token", variableId } },
    unset: [],
  };
}

/** Replaces a binding with its current resolved value. */
export function unbindOp(nodeId: NodeId, propKey: PropKey): Op {
  return { op: "unbindProps", nodeId, keys: [propKey] };
}

export function createCollectionOp(name: string, firstMode: string): Op {
  return {
    op: "createCollection",
    id: newCollectionId(),
    name,
    modes: [{ id: newModeId(), name: firstMode }],
  };
}

export function renameCollectionOp(
  collectionId: CollectionId,
  name: string,
): Op {
  return { op: "updateCollection", collectionId, name };
}

export function setDefaultModeOp(
  collectionId: CollectionId,
  defaultModeId: ModeId,
): Op {
  return { op: "updateCollection", collectionId, defaultModeId };
}

export function deleteCollectionOp(collectionId: CollectionId): Op {
  return { op: "deleteCollection", collectionId };
}

export function addModeOp(collectionId: CollectionId, name: string): Op {
  return { op: "addMode", collectionId, mode: { id: newModeId(), name } };
}

export function renameModeOp(
  collectionId: CollectionId,
  modeId: ModeId,
  name: string,
): Op {
  return { op: "renameMode", collectionId, modeId, name };
}

export function removeModeOp(collectionId: CollectionId, modeId: ModeId): Op {
  return { op: "removeMode", collectionId, modeId };
}
