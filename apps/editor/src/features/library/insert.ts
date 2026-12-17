import {
  type ComponentDefinition,
  type ComponentId,
  type Library,
  type NodeId,
  newNodeId,
  type Op,
  type ScalarValue,
} from "@delight/protocol";
import type { InsertTarget } from "./types";

/** The option each axis starts on, with any explicit choice applied. */
export function defaultVariants(
  definition: ComponentDefinition,
  chosen: Record<string, string> = {},
): Record<string, string> {
  const variants: Record<string, string> = {};
  for (const axis of definition.variants) {
    const pick = chosen[axis.name];
    const valid = axis.options.some((option) => option.name === pick);
    variants[axis.name] = valid && pick ? pick : axis.defaultOption;
  }
  return variants;
}

/**
 * Values for required properties, so a fresh instance is valid on its own.
 * Optional properties are left to the definition's defaults.
 */
export function requiredPropValues(
  definition: ComponentDefinition,
): Record<string, ScalarValue> {
  const props: Record<string, ScalarValue> = {};
  for (const property of definition.properties) {
    if (!property.required) {
      continue;
    }
    if (property.defaultValue !== undefined) {
      props[property.name] = property.defaultValue;
    } else if (property.type === "boolean") {
      props[property.name] = false;
    } else if (property.type === "number") {
      props[property.name] = 0;
    } else if (property.type === "enum") {
      props[property.name] = property.options[0] ?? "";
    } else {
      props[property.name] = property.name;
    }
  }
  return props;
}

/** Builds the `insertNodes` op that places one linked instance. */
export function instanceInsertOp(
  definition: ComponentDefinition,
  target: InsertTarget,
  options: { variants?: Record<string, string>; nodeId?: NodeId } = {},
): Op {
  return {
    op: "insertNodes",
    parent: target.parent,
    position: target.position,
    nodes: [
      {
        id: options.nodeId ?? newNodeId(),
        kind: "instance",
        name: definition.name,
        props: {},
        instance: {
          componentId: definition.id,
          variants: defaultVariants(definition, options.variants),
          props: requiredPropValues(definition),
        },
      },
    ],
  };
}

export function findComponent(
  library: Library,
  componentId: ComponentId,
): ComponentDefinition | undefined {
  return library.components.find((component) => component.id === componentId);
}
