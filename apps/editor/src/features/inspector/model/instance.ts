// Linked instances: their definition, local overrides, declared properties,
// variants, slots and compatible swaps.

import {
  type ComponentDefinition,
  type ComponentProperty,
  DEFAULT_SLOT,
  type Library,
  type Node,
  type PropKey,
  propKeyBase,
  type ScalarValue,
  type SlotDefinition,
  type VariantAxis,
} from "@delight/protocol";
import { valuesEqual } from "./values";

export function componentOf(
  library: Library,
  node: Node,
): ComponentDefinition | undefined {
  const id = node.instance?.componentId;
  if (id === undefined) return undefined;
  return library.components.find((component) => component.id === id);
}

/** Why an instance may not set a key locally, or nothing when it may. */
export type OverrideBlock = "reserved" | "notAllowed";

export function overrideBlock(
  definition: ComponentDefinition,
  key: PropKey,
): OverrideBlock | undefined {
  const base = propKeyBase(key);
  const { allowed, reserved } = definition.overrideRules;
  if (reserved.includes(key) || reserved.includes(base)) return "reserved";
  if (allowed.includes(key) || allowed.includes(base)) return undefined;
  return "notAllowed";
}

/** The local overrides an instance carries. */
export function overrideKeys(node: Node): PropKey[] {
  if (node.kind !== "instance") return [];
  return Object.keys(node.props).sort();
}

export function variantValue(node: Node, axis: VariantAxis): string {
  return node.instance?.variants[axis.name] ?? axis.defaultOption;
}

/** The instance chose something other than the axis default. */
export function isVariantChanged(node: Node, axis: VariantAxis): boolean {
  const chosen = node.instance?.variants[axis.name];
  return chosen !== undefined && chosen !== axis.defaultOption;
}

export function propertyValue(
  node: Node,
  property: ComponentProperty,
): ScalarValue | undefined {
  return node.instance?.props[property.name] ?? property.defaultValue;
}

/** The instance set a declared property to something other than its default. */
export function isPropertyChanged(
  node: Node,
  property: ComponentProperty,
): boolean {
  const value = node.instance?.props[property.name];
  return value !== undefined && !valuesEqual(value, property.defaultValue);
}

/**
 * Components an instance can swap to without losing required input: every
 * required property of the target exists on the current component with the
 * same type, and every slot the instance fills exists on the target.
 */
export function compatibleComponents(
  library: Library,
  current: ComponentDefinition,
  filledSlots: readonly string[] = [],
): ComponentDefinition[] {
  return library.components.filter((candidate) => {
    if (candidate.id === current.id) return false;
    const requiredMet = candidate.properties
      .filter((property) => property.required)
      .every((property) =>
        current.properties.some(
          (own) => own.name === property.name && own.type === property.type,
        ),
      );
    if (!requiredMet) return false;
    return filledSlots.every(
      (slot) =>
        slot === DEFAULT_SLOT ||
        candidate.slots.some((definition) => definition.name === slot),
    );
  });
}

export interface SlotFill {
  slot: SlotDefinition;
  nodes: Node[];
}

/**
 * Each declared slot with the children filling it. Children with no slot
 * fill the default slot, listed when the definition does not declare it.
 */
export function slotFills(
  definition: ComponentDefinition,
  children: readonly Node[],
): SlotFill[] {
  const slots: SlotDefinition[] = [...definition.slots];
  const hasDefault = slots.some((slot) => slot.name === DEFAULT_SLOT);
  const usesDefault = children.some(
    (child) => (child.slot ?? DEFAULT_SLOT) === DEFAULT_SLOT,
  );
  if (!hasDefault && usesDefault) {
    slots.push({ name: DEFAULT_SLOT, required: false, allowedComponents: [] });
  }
  return slots.map((slot) => ({
    slot,
    nodes: children.filter(
      (child) => (child.slot ?? DEFAULT_SLOT) === slot.name,
    ),
  }));
}
