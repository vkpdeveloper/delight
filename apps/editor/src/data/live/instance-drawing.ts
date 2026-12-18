// How a linked instance draws on the canvas. The canvas keeps one element
// per instance as the layer it measures, selects and moves; the component's
// real rendering goes inside that element's shadow root. The element takes
// the instance's place in the layout (position, size, rotation, opacity),
// and the component's own root takes every other style, the way Preview
// draws it. Responsive classes are left out, as the canvas shows the base
// design.

import {
  type ComponentDefinition,
  type Library,
  type Node,
  type PropValue,
  propKeyBreakpoint,
} from "@delight/protocol";
import { nodeClasses } from "@/features/preview/classes";
import { componentKind } from "@/features/preview/components";
import { definitionClasses } from "@/features/preview/render";
import { cn } from "@/lib/utils";

/** Properties the instance's own element carries on the canvas. */
const HOST_PROPS = new Set([
  "position",
  "x",
  "y",
  "width",
  "height",
  "widthMode",
  "heightMode",
  "minWidth",
  "maxWidth",
  "minHeight",
  "maxHeight",
  "rotation",
  "opacity",
]);

/** Inline styles of the instance's element that place it in the layout. */
export const HOST_STYLE_KEYS = [
  "boxSizing",
  "position",
  "left",
  "top",
  "width",
  "height",
  "flex",
  "alignSelf",
  "minWidth",
  "maxWidth",
  "minHeight",
  "maxHeight",
  "opacity",
  "transform",
] as const;

/** A variant that applies at some widths only: `md:`, `max-lg:`, `@sm:`. */
const RESPONSIVE_VARIANT = /^(?:sm|md|lg|xl|2xl|min-.+|max-.+|@.*)$/;

const DISPLAY: Readonly<Record<string, boolean>> = {
  block: false,
  flex: false,
  grid: false,
  table: false,
  "flow-root": false,
  "list-item": false,
  contents: false,
  hidden: false,
  inline: true,
  "inline-block": true,
  "inline-flex": true,
  "inline-grid": true,
  "inline-table": true,
};

function stringOf(value: PropValue | undefined): string | undefined {
  return value?.kind === "string" ? value.value : undefined;
}

/** The component an instance links to, if the library has it. */
export function instanceDefinition(
  library: Library,
  node: Node,
): ComponentDefinition | undefined {
  const componentId = node.instance?.componentId;
  if (!componentId) return undefined;
  return library.components.find((item) => item.id === componentId);
}

/** The classes without those that apply at some widths only. */
export function baseDesignClasses(className: string): string {
  return className
    .split(/\s+/)
    .filter((name) => {
      if (!name) return false;
      const variants = name.split(":").slice(0, -1);
      return !variants.some((variant) => RESPONSIVE_VARIANT.test(variant));
    })
    .join(" ");
}

/**
 * The classes for the component's root inside the instance's element: the
 * definition's base and chosen variants, then the instance's own styles.
 * Placement stays with the element, and the root fills it, fits its content
 * or keeps the definition's size the way the instance's sizing says.
 */
export function instanceClassName(
  definition: ComponentDefinition,
  node: Node,
  library: Library,
  hasAbsoluteChild: boolean,
): string {
  // A dialog's classes style its panel, which sits outside the element's
  // box, so its sizing stays as Preview gives it.
  const keepSize = componentKind(definition) === "dialog";
  const own: Record<string, PropValue> = {};
  for (const [key, value] of Object.entries(node.props)) {
    if (propKeyBreakpoint(key)) continue;
    if (HOST_PROPS.has(key) && !(keepSize && /width|height/i.test(key))) {
      continue;
    }
    own[key] = value;
  }
  const sizing: string[] = [];
  if (!keepSize) {
    const widthMode = stringOf(node.props.widthMode);
    if (widthMode === "hug") sizing.push("w-fit");
    else if (widthMode === "fill" || node.props.width) sizing.push("w-full");
    const heightMode = stringOf(node.props.heightMode);
    if (heightMode === "hug") sizing.push("h-fit");
    else if (heightMode === "fill" || node.props.height) sizing.push("h-full");
  }
  return cn(
    baseDesignClasses(
      definitionClasses(definition, node.instance?.variants ?? {}),
    ),
    nodeClasses({ ...node, props: own }, { library, hasAbsoluteChild }),
    sizing,
  );
}

/** The display a class list sets, as whether it is inline-level. */
function inlineFromClasses(className: string): boolean | undefined {
  let inline: boolean | undefined;
  for (const name of className.split(/\s+/)) {
    const value = DISPLAY[name];
    if (value !== undefined) inline = value;
  }
  return inline;
}

/**
 * Whether the component's root sits in a line of text, like a button, or
 * takes a line of its own, like a card. The instance's element follows it,
 * so instances flow on the canvas the way they do in Preview.
 */
export function instanceIsInline(
  definition: ComponentDefinition,
  className: string,
): boolean {
  switch (componentKind(definition)) {
    case "button":
      return inlineFromClasses(className) ?? true;
    case "checkbox":
    case "dialog":
      return true;
    case "input":
    case "textarea":
      return false;
    default:
      return inlineFromClasses(className) ?? false;
  }
}
