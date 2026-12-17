// Building the ops an inspector edit sends.

import type {
  ComponentId,
  Node,
  NodeId,
  Op,
  PropKey,
  PropValue,
  ScalarValue,
} from "@delight/protocol";
import { clampLabel, propertyLabel } from "./values";

/** Sets and unsets properties on every node, one `patchNode` each. */
export function patchOps(
  nodes: readonly Node[],
  set: Record<PropKey, PropValue>,
  unset: readonly PropKey[] = [],
): Op[] {
  return nodes.map(
    (node): Op => ({
      op: "patchNode",
      nodeId: node.id,
      set: { ...set },
      unset: [...unset],
    }),
  );
}

/** Replaces token bindings with their resolved values. */
export function unbindOps(nodes: readonly Node[], keys: PropKey[]): Op[] {
  return nodes.map(
    (node): Op => ({ op: "unbindProps", nodeId: node.id, keys: [...keys] }),
  );
}

export interface InstanceChange {
  componentId?: ComponentId;
  variants?: Record<string, string>;
  props?: Record<string, ScalarValue>;
  reset?: PropKey[];
  resetAll?: boolean;
}

export function setInstanceOp(nodeId: NodeId, change: InstanceChange): Op {
  const op: Extract<Op, { op: "setInstance" }> = {
    op: "setInstance",
    nodeId,
    variants: change.variants ?? {},
    props: change.props ?? {},
    reset: change.reset ?? [],
    resetAll: change.resetAll ?? false,
  };
  if (change.componentId !== undefined) op.componentId = change.componentId;
  return op;
}

/** `Set gap`, or `Set gap on 3 layers` for a multiple selection. */
export function editLabel(verb: string, base: string, count: number): string {
  const what = propertyLabel(base).toLowerCase();
  const where = count > 1 ? ` on ${count} layers` : "";
  return clampLabel(`${verb} ${what}${where}`);
}
