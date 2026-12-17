// Reading a property of the selection at the active breakpoint.
//
// A base key applies at every width and a prefixed key (`md:gap`) applies
// from its breakpoint up, as in Tailwind. So the value a node shows at `md`
// is its `md:` value, or else its `sm:` value, or else its base value.

import {
  BREAKPOINTS,
  type Node,
  type PropKey,
  type PropValue,
  propertySpec,
  propKeyBreakpoint,
} from "@delight/protocol";
import type { ActiveBreakpoint } from "../types";
import { valuesEqual } from "./values";

/** `base` then each breakpoint in ascending width. */
export const BREAKPOINT_ORDER: readonly ActiveBreakpoint[] = [
  "base",
  ...BREAKPOINTS.map(([name]) => name),
];

/** The key an edit writes for a base key at a breakpoint. */
export function keyAt(base: string, breakpoint: ActiveBreakpoint): PropKey {
  if (breakpoint === "base") return base;
  if (propertySpec(base)?.responsive !== true) return base;
  return `${breakpoint}:${base}`;
}

/** Which breakpoint a key belongs to. */
export function breakpointOf(key: PropKey): ActiveBreakpoint {
  const prefix = propKeyBreakpoint(key);
  const found = BREAKPOINT_ORDER.find((name) => name === prefix);
  return found ?? "base";
}

export interface NodeProp {
  value?: PropValue;
  /** The key the value was read from. */
  sourceKey?: PropKey;
}

/** The value one node shows for a base key at a breakpoint. */
export function readNodeProp(
  node: Node,
  base: string,
  breakpoint: ActiveBreakpoint,
): NodeProp {
  const responsive = propertySpec(base)?.responsive === true;
  const last = responsive ? BREAKPOINT_ORDER.indexOf(breakpoint) : 0;
  for (let index = last; index >= 0; index -= 1) {
    const key = keyAt(base, BREAKPOINT_ORDER[index]);
    const value = node.props[key];
    if (value !== undefined) return { value, sourceKey: key };
  }
  return {};
}

/** What a field shows for the whole selection. */
export interface FieldState {
  /** `empty` when no node sets it, `mixed` when nodes disagree. */
  state: "empty" | "same" | "mixed";
  value?: PropValue;
  /** Some node sets the key at the active breakpoint itself. */
  setHere: boolean;
  /**
   * When every node shows the same value read from a narrower breakpoint,
   * that breakpoint.
   */
  inheritedFrom?: ActiveBreakpoint;
}

export function readField(
  nodes: readonly Node[],
  base: string,
  breakpoint: ActiveBreakpoint,
): FieldState {
  const here = keyAt(base, breakpoint);
  const reads = nodes.map((node) => readNodeProp(node, base, breakpoint));
  const setHere = nodes.some((node) => node.props[here] !== undefined);
  const first = reads[0];
  if (first === undefined) return { state: "empty", setHere: false };
  const same = reads.every((read) => valuesEqual(read.value, first.value));
  if (!same) return { state: "mixed", setHere };
  if (first.value === undefined) return { state: "empty", setHere };
  const sources = new Set(reads.map((read) => read.sourceKey));
  const source = first.sourceKey;
  const inheritedFrom =
    sources.size === 1 && source !== undefined && source !== here
      ? breakpointOf(source)
      : undefined;
  return { state: "same", value: first.value, setHere, inheritedFrom };
}

/** Every key set on a node at one breakpoint, without its prefix. */
export function propsAtBreakpoint(
  node: Node,
  breakpoint: ActiveBreakpoint,
): Record<string, PropValue> {
  const result: Record<string, PropValue> = {};
  for (const [key, value] of Object.entries(node.props)) {
    if (breakpointOf(key) !== breakpoint) continue;
    const index = key.indexOf(":");
    result[index === -1 ? key : key.slice(index + 1)] = value;
  }
  return result;
}
