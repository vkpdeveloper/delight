// Generated from crates/protocol/src/props.rs (PROPERTIES, BREAKPOINTS, ALLOWED_TAGS).
// Keep in step with the Rust registry: the fixture test compares both with
// crates/protocol/fixtures/properties.json.

import type { PropGroup, ValueKind, VariableType } from "./props";

/** A registered property. */
export interface PropertySpec {
  readonly key: string;
  readonly group: PropGroup;
  /** The literal kind this key accepts. A token binding is accepted too when `tokens` is not empty. */
  readonly value: ValueKind;
  /** For string keys with a fixed set of values, the allowed values. */
  readonly allowed: readonly string[];
  /** Variable types that may be bound to this key. */
  readonly tokens: readonly VariableType[];
  /** Whether the key may carry a breakpoint prefix. */
  readonly responsive: boolean;
}

/** Responsive breakpoints, Tailwind's defaults, in ascending order (min width in px). */
export const BREAKPOINTS = [
  ["sm", 640],
  ["md", 768],
  ["lg", 1024],
  ["xl", 1280],
  ["2xl", 1536],
] as const satisfies readonly (readonly [string, number])[];

export type Breakpoint = (typeof BREAKPOINTS)[number][0];

/** Every property a node may carry, in inspector order. */
export const PROPERTIES: readonly PropertySpec[] = [
  {
    key: "x",
    group: "geometry",
    value: "number",
    allowed: [],
    tokens: [],
    responsive: true,
  },
  {
    key: "y",
    group: "geometry",
    value: "number",
    allowed: [],
    tokens: [],
    responsive: true,
  },
  {
    key: "width",
    group: "geometry",
    value: "number",
    allowed: [],
    tokens: ["dimension"],
    responsive: true,
  },
  {
    key: "height",
    group: "geometry",
    value: "number",
    allowed: [],
    tokens: ["dimension"],
    responsive: true,
  },
  {
    key: "minWidth",
    group: "geometry",
    value: "number",
    allowed: [],
    tokens: ["dimension"],
    responsive: true,
  },
  {
    key: "maxWidth",
    group: "geometry",
    value: "number",
    allowed: [],
    tokens: ["dimension"],
    responsive: true,
  },
  {
    key: "minHeight",
    group: "geometry",
    value: "number",
    allowed: [],
    tokens: ["dimension"],
    responsive: true,
  },
  {
    key: "maxHeight",
    group: "geometry",
    value: "number",
    allowed: [],
    tokens: ["dimension"],
    responsive: true,
  },
  {
    key: "widthMode",
    group: "geometry",
    value: "string",
    allowed: ["fixed", "hug", "fill"],
    tokens: [],
    responsive: true,
  },
  {
    key: "heightMode",
    group: "geometry",
    value: "string",
    allowed: ["fixed", "hug", "fill"],
    tokens: [],
    responsive: true,
  },
  {
    key: "rotation",
    group: "geometry",
    value: "number",
    allowed: [],
    tokens: [],
    responsive: false,
  },
  {
    key: "position",
    group: "layout",
    value: "string",
    allowed: ["flow", "absolute"],
    tokens: [],
    responsive: true,
  },
  {
    key: "layout",
    group: "layout",
    value: "string",
    allowed: ["none", "flex", "grid"],
    tokens: [],
    responsive: true,
  },
  {
    key: "direction",
    group: "layout",
    value: "string",
    allowed: ["row", "column"],
    tokens: [],
    responsive: true,
  },
  {
    key: "wrap",
    group: "layout",
    value: "bool",
    allowed: [],
    tokens: [],
    responsive: true,
  },
  {
    key: "gap",
    group: "layout",
    value: "number",
    allowed: [],
    tokens: ["dimension"],
    responsive: true,
  },
  {
    key: "rowGap",
    group: "layout",
    value: "number",
    allowed: [],
    tokens: ["dimension"],
    responsive: true,
  },
  {
    key: "columnGap",
    group: "layout",
    value: "number",
    allowed: [],
    tokens: ["dimension"],
    responsive: true,
  },
  {
    key: "paddingTop",
    group: "layout",
    value: "number",
    allowed: [],
    tokens: ["dimension"],
    responsive: true,
  },
  {
    key: "paddingRight",
    group: "layout",
    value: "number",
    allowed: [],
    tokens: ["dimension"],
    responsive: true,
  },
  {
    key: "paddingBottom",
    group: "layout",
    value: "number",
    allowed: [],
    tokens: ["dimension"],
    responsive: true,
  },
  {
    key: "paddingLeft",
    group: "layout",
    value: "number",
    allowed: [],
    tokens: ["dimension"],
    responsive: true,
  },
  {
    key: "alignItems",
    group: "layout",
    value: "string",
    allowed: ["start", "center", "end", "stretch", "baseline"],
    tokens: [],
    responsive: true,
  },
  {
    key: "justifyContent",
    group: "layout",
    value: "string",
    allowed: ["start", "center", "end", "between", "around", "evenly"],
    tokens: [],
    responsive: true,
  },
  {
    key: "gridColumns",
    group: "layout",
    value: "number",
    allowed: [],
    tokens: ["number"],
    responsive: true,
  },
  {
    key: "gridRows",
    group: "layout",
    value: "number",
    allowed: [],
    tokens: ["number"],
    responsive: true,
  },
  {
    key: "clip",
    group: "layout",
    value: "bool",
    allowed: [],
    tokens: [],
    responsive: false,
  },
  {
    key: "fill",
    group: "appearance",
    value: "color",
    allowed: [],
    tokens: ["color"],
    responsive: true,
  },
  {
    key: "stroke",
    group: "appearance",
    value: "color",
    allowed: [],
    tokens: ["color"],
    responsive: true,
  },
  {
    key: "strokeWidth",
    group: "appearance",
    value: "number",
    allowed: [],
    tokens: ["dimension"],
    responsive: true,
  },
  {
    key: "radius",
    group: "appearance",
    value: "number",
    allowed: [],
    tokens: ["dimension"],
    responsive: true,
  },
  {
    key: "opacity",
    group: "appearance",
    value: "number",
    allowed: [],
    tokens: ["number"],
    responsive: true,
  },
  {
    key: "shadow",
    group: "appearance",
    value: "shadows",
    allowed: [],
    tokens: ["shadow"],
    responsive: true,
  },
  {
    key: "content",
    group: "text",
    value: "string",
    allowed: [],
    tokens: ["string"],
    responsive: false,
  },
  {
    key: "color",
    group: "text",
    value: "color",
    allowed: [],
    tokens: ["color"],
    responsive: true,
  },
  {
    key: "fontFamily",
    group: "text",
    value: "string",
    allowed: [],
    tokens: ["fontFamily", "string"],
    responsive: false,
  },
  {
    key: "fontWeight",
    group: "text",
    value: "number",
    allowed: [],
    tokens: ["fontWeight", "number"],
    responsive: true,
  },
  {
    key: "fontSize",
    group: "text",
    value: "number",
    allowed: [],
    tokens: ["dimension"],
    responsive: true,
  },
  {
    key: "lineHeight",
    group: "text",
    value: "number",
    allowed: [],
    tokens: ["number", "dimension"],
    responsive: true,
  },
  {
    key: "letterSpacing",
    group: "text",
    value: "number",
    allowed: [],
    tokens: ["dimension"],
    responsive: true,
  },
  {
    key: "textAlign",
    group: "text",
    value: "string",
    allowed: ["left", "center", "right", "justify"],
    tokens: [],
    responsive: true,
  },
  {
    key: "textWrap",
    group: "text",
    value: "string",
    allowed: ["wrap", "nowrap", "balance", "truncate"],
    tokens: [],
    responsive: true,
  },
  {
    key: "textStyle",
    group: "text",
    value: "token",
    allowed: [],
    tokens: ["typography"],
    responsive: true,
  },
  {
    key: "assetId",
    group: "image",
    value: "string",
    allowed: [],
    tokens: [],
    responsive: false,
  },
  {
    key: "objectFit",
    group: "image",
    value: "string",
    allowed: ["cover", "contain", "fill", "none"],
    tokens: [],
    responsive: true,
  },
  {
    key: "objectPosition",
    group: "image",
    value: "string",
    allowed: [],
    tokens: [],
    responsive: true,
  },
  {
    key: "shapeType",
    group: "image",
    value: "string",
    allowed: ["rectangle", "ellipse", "line"],
    tokens: [],
    responsive: false,
  },
  {
    key: "tag",
    group: "semantics",
    value: "string",
    allowed: [],
    tokens: [],
    responsive: false,
  },
  {
    key: "ariaLabel",
    group: "semantics",
    value: "string",
    allowed: [],
    tokens: [],
    responsive: false,
  },
  {
    key: "alt",
    group: "semantics",
    value: "string",
    allowed: [],
    tokens: [],
    responsive: false,
  },
];

/** Element tags a node's `tag` property may name. */
export const ALLOWED_TAGS: readonly string[] = [
  "div",
  "section",
  "header",
  "footer",
  "main",
  "nav",
  "aside",
  "article",
  "form",
  "fieldset",
  "ul",
  "ol",
  "li",
  "p",
  "span",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "label",
  "strong",
  "em",
  "small",
  "img",
  "figure",
  "figcaption",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
];

/** Looks up a property by its base key (no breakpoint prefix). */
export function propertySpec(key: string): PropertySpec | undefined {
  return PROPERTIES.find((spec) => spec.key === key);
}

/** The breakpoint prefix of a key, if any (`md` for `md:gap`). */
export function propKeyBreakpoint(key: string): string | undefined {
  const index = key.indexOf(":");
  return index === -1 ? undefined : key.slice(0, index);
}

/** The key without its breakpoint prefix (`gap` for `md:gap`). */
export function propKeyBase(key: string): string {
  const index = key.indexOf(":");
  return index === -1 ? key : key.slice(index + 1);
}

/** The registry entry for a key, if the key is valid. */
export function propKeySpec(key: string): PropertySpec | undefined {
  const spec = propertySpec(propKeyBase(key));
  if (spec === undefined) return undefined;
  const breakpoint = propKeyBreakpoint(key);
  if (breakpoint === undefined) return spec;
  if (spec.responsive && BREAKPOINTS.some(([name]) => name === breakpoint)) {
    return spec;
  }
  return undefined;
}

export function isValidPropKey(key: string): boolean {
  return propKeySpec(key) !== undefined;
}
