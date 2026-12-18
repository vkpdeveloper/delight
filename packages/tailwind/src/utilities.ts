// What each Tailwind utility means for a Delight layer. Mirrors
// crates/tailwind/src/utilities.rs.
//
// `mapUtility` reads one utility (no variants) against a theme and says which
// properties it sets, with which values, and what kind of class it is for
// lint. Utilities Tailwind has but layers do not, such as margins,
// transitions or rings, are recognized but set nothing.

import type { PropValue, Shadow, Unit } from "@delight/protocol";
import type { ClassKind } from "./classes";
import { paletteColor } from "./palette";
import { cssVar, parseValue, splitModifier, type Value } from "./syntax";
import { entryPropValue, type Namespace, type Theme } from "./theme";
import {
  color,
  near,
  number,
  parseColor,
  parseLength,
  parseNumber,
  plain,
  px,
  withAlpha,
} from "./value";

/** Why a recognized class still sets no property. */
export type Refusal =
  /** The class is not a Tailwind class this theme knows. */
  | { kind: "unknown" }
  /** A real Tailwind utility with no Delight property, such as `mt-4`. */
  | { kind: "noProperty" }
  /** A known utility in a form a property cannot hold, with the reason. */
  | { kind: "unsupported"; reason: string };

/** A base property key and the value a utility sets on it. */
export type Pair = [string, PropValue];

/** The meaning of one utility. */
export interface Mapped {
  kind: ClassKind;
  /** The base property keys the utility sets. */
  keys: string[];
  props: { ok: true; value: Pair[] } | { ok: false; refusal: Refusal };
}

function set(kind: ClassKind, props: Pair[]): Mapped {
  return {
    kind,
    keys: props.map(([key]) => key),
    props: { ok: true, value: props },
  };
}

function unknown(): Mapped {
  return {
    kind: "unknown",
    keys: [],
    props: { ok: false, refusal: { kind: "unknown" } },
  };
}

function noProperty(kind: ClassKind): Mapped {
  return {
    kind,
    keys: [],
    props: { ok: false, refusal: { kind: "noProperty" } },
  };
}

function unsupported(kind: ClassKind, keys: string[], reason: string): Mapped {
  return {
    kind,
    keys,
    props: { ok: false, refusal: { kind: "unsupported", reason } },
  };
}

function stringValue(value: string): PropValue {
  return { kind: "string", value };
}

function boolValue(value: boolean): PropValue {
  return { kind: "bool", value };
}

function token(variableId: string): PropValue {
  return { kind: "token", variableId };
}

const DIGITS = /^[0-9]+$/;

/** Whether text is one or more ASCII digits. */
function isDigits(text: string): boolean {
  return DIGITS.test(text);
}

/** Utilities that are a single word or a fixed phrase. */
function staticUtility(utility: string): Mapped | undefined {
  const one = (key: string, value: PropValue) => set("known", [[key, value]]);
  const text = (key: string, value: string) => one(key, stringValue(value));
  switch (utility) {
    case "flex":
    case "inline-flex":
      return text("layout", "flex");
    case "grid":
    case "inline-grid":
      return text("layout", "grid");
    case "block":
      return text("layout", "none");
    case "flex-row":
      return text("direction", "row");
    case "flex-col":
      return text("direction", "column");
    case "flex-wrap":
      return one("wrap", boolValue(true));
    case "flex-nowrap":
      return one("wrap", boolValue(false));
    case "items-start":
      return text("alignItems", "start");
    case "items-center":
      return text("alignItems", "center");
    case "items-end":
      return text("alignItems", "end");
    case "items-stretch":
      return text("alignItems", "stretch");
    case "items-baseline":
      return text("alignItems", "baseline");
    case "justify-start":
      return text("justifyContent", "start");
    case "justify-center":
      return text("justifyContent", "center");
    case "justify-end":
      return text("justifyContent", "end");
    case "justify-between":
      return text("justifyContent", "between");
    case "justify-around":
      return text("justifyContent", "around");
    case "justify-evenly":
      return text("justifyContent", "evenly");
    case "overflow-hidden":
    case "overflow-clip":
      return one("clip", boolValue(true));
    case "overflow-visible":
      return one("clip", boolValue(false));
    case "absolute":
      return text("position", "absolute");
    case "relative":
    case "static":
      return text("position", "flow");
    case "w-full":
      return text("widthMode", "fill");
    case "w-fit":
    case "w-auto":
      return text("widthMode", "hug");
    case "h-full":
      return text("heightMode", "fill");
    case "h-fit":
    case "h-auto":
      return text("heightMode", "hug");
    case "size-full":
      return set("known", [
        ["widthMode", stringValue("fill")],
        ["heightMode", stringValue("fill")],
      ]);
    case "size-fit":
    case "size-auto":
      return set("known", [
        ["widthMode", stringValue("hug")],
        ["heightMode", stringValue("hug")],
      ]);
    case "text-left":
      return text("textAlign", "left");
    case "text-center":
      return text("textAlign", "center");
    case "text-right":
      return text("textAlign", "right");
    case "text-justify":
      return text("textAlign", "justify");
    case "text-wrap":
      return text("textWrap", "wrap");
    case "text-nowrap":
    case "whitespace-nowrap":
      return text("textWrap", "nowrap");
    case "text-balance":
      return text("textWrap", "balance");
    case "truncate":
      return text("textWrap", "truncate");
    case "object-cover":
      return text("objectFit", "cover");
    case "object-contain":
      return text("objectFit", "contain");
    case "object-fill":
      return text("objectFit", "fill");
    case "object-none":
      return text("objectFit", "none");
    case "object-center":
      return text("objectPosition", "center");
    case "object-top":
      return text("objectPosition", "top");
    case "object-bottom":
      return text("objectPosition", "bottom");
    case "object-left":
      return text("objectPosition", "left");
    case "object-right":
      return text("objectPosition", "right");
    case "object-left-top":
    case "object-top-left":
      return text("objectPosition", "left top");
    case "object-right-top":
    case "object-top-right":
      return text("objectPosition", "right top");
    case "object-left-bottom":
    case "object-bottom-left":
      return text("objectPosition", "left bottom");
    case "object-right-bottom":
    case "object-bottom-right":
      return text("objectPosition", "right bottom");
    case "min-w-full":
      return one("minWidth", number(100, "percent"));
    case "max-w-full":
      return one("maxWidth", number(100, "percent"));
    case "min-h-full":
      return one("minHeight", number(100, "percent"));
    case "max-h-full":
      return one("maxHeight", number(100, "percent"));
    default:
      return STATIC_NO_PROPERTY.has(utility) ? noProperty("known") : undefined;
  }
}

/** Single-word Tailwind utilities with no Delight property. */
const STATIC_NO_PROPERTY = new Set([
  "hidden",
  "inline",
  "inline-block",
  "inline-table",
  "contents",
  "flow-root",
  "table",
  "list-item",
  "sr-only",
  "not-sr-only",
  "uppercase",
  "lowercase",
  "capitalize",
  "normal-case",
  "italic",
  "not-italic",
  "underline",
  "overline",
  "line-through",
  "no-underline",
  "antialiased",
  "subpixel-antialiased",
  "grow",
  "shrink",
  "transition",
  "ring",
  "outline",
  "group",
  "peer",
  "isolate",
  "isolation-auto",
  "container",
  "appearance-none",
  "appearance-auto",
  "resize",
  "fixed",
  "sticky",
  "visible",
  "invisible",
  "collapse",
  "flex-row-reverse",
  "flex-col-reverse",
  "flex-wrap-reverse",
  "text-ellipsis",
  "text-clip",
  "text-pretty",
  "text-start",
  "text-end",
  "overflow-auto",
  "overflow-scroll",
  "break-words",
  "break-all",
  "break-keep",
  "shadow-inner",
  "outline-hidden",
  "tabular-nums",
  "lining-nums",
  "oldstyle-nums",
  "proportional-nums",
  "slashed-zero",
  "ordinal",
  "diagonal-fractions",
  "stacked-fractions",
  "normal-nums",
  "box-border",
  "box-content",
  "pointer-events-none",
  "pointer-events-auto",
  "select-none",
  "select-text",
  "select-all",
  "select-auto",
  "items-normal",
  "object-scale-down",
]);

/** Functional utility roots that map to properties. */
const ROOTS = [
  "gap-x",
  "gap-y",
  "gap",
  "px",
  "py",
  "pt",
  "pr",
  "pb",
  "pl",
  "p",
  "min-w",
  "max-w",
  "min-h",
  "max-h",
  "size",
  "w",
  "h",
  "left",
  "top",
  "rotate",
  "bg",
  "border",
  "rounded",
  "opacity",
  "shadow",
  "text",
  "font",
  "leading",
  "tracking",
  "grid-cols",
  "grid-rows",
  "object",
];

/**
 * Roots of Tailwind utilities with no Delight property. Roots whose value is
 * a color are in `COLOR_ROOTS` instead.
 */
const NO_PROPERTY_ROOTS = [
  "m",
  "mx",
  "my",
  "mt",
  "mr",
  "mb",
  "ml",
  "ms",
  "me",
  "ps",
  "pe",
  "space-x",
  "space-y",
  "inset",
  "inset-x",
  "inset-y",
  "right",
  "bottom",
  "start",
  "end",
  "z",
  "order",
  "basis",
  "flex",
  "grow",
  "shrink",
  "self",
  "justify-self",
  "justify-items",
  "justify",
  "items",
  "content",
  "place-items",
  "place-content",
  "place-self",
  "col-span",
  "col-start",
  "col-end",
  "row-span",
  "row-start",
  "row-end",
  "col",
  "row",
  "grid-flow",
  "auto-cols",
  "auto-rows",
  "aspect",
  "cursor",
  "pointer-events",
  "select",
  "outline-offset",
  "ring-offset",
  "transition",
  "duration",
  "ease",
  "delay",
  "animate",
  "underline-offset",
  "line-clamp",
  "list",
  "backdrop-blur",
  "blur",
  "scale",
  "scale-x",
  "scale-y",
  "translate-x",
  "translate-y",
  "rotate-x",
  "rotate-y",
  "skew-x",
  "skew-y",
  "origin",
  "will-change",
  "touch",
  "whitespace",
  "break",
  "overflow",
  "overflow-x",
  "overflow-y",
  "overscroll",
  "scroll-m",
  "scroll-p",
  "snap",
  "columns",
  "indent",
  "align",
  "bg-clip",
  "bg-origin",
  "bg-linear",
  "bg-radial",
  "bg-conic",
  "border-x",
  "border-y",
  "border-t",
  "border-r",
  "border-b",
  "border-l",
  "border-s",
  "border-e",
  "rounded-t",
  "rounded-r",
  "rounded-b",
  "rounded-l",
  "rounded-s",
  "rounded-e",
  "rounded-tl",
  "rounded-tr",
  "rounded-br",
  "rounded-bl",
  "rounded-ss",
  "rounded-se",
  "rounded-ee",
  "rounded-es",
  "stroke-width",
  "inset-shadow",
  "drop-shadow",
  "font-stretch",
  "mask",
  "field-sizing",
  "has",
];

/**
 * Roots of utilities without a Delight property whose value may be a color
 * (`ring-primary`) or a width or keyword (`ring-2`, `outline-none`).
 */
const COLOR_ROOTS = [
  "ring",
  "outline",
  "fill",
  "stroke",
  "accent",
  "caret",
  "placeholder",
  "decoration",
  "divide",
  "divide-x",
  "divide-y",
  "from",
  "via",
  "to",
];

const ALL_ROOTS = [...ROOTS, ...NO_PROPERTY_ROOTS, ...COLOR_ROOTS];

/** The kind of class a color value makes, and the value. */
interface ColorRead {
  kind: ClassKind;
  value: { ok: true; value: PropValue } | { ok: false; reason: string };
}

/**
 * Reads an opacity modifier: `50` or `[0.37]` or `[37%]`. Returns `null` for
 * no modifier and `undefined` for one that does not parse.
 */
function alpha(modifier: string | undefined): number | null | undefined {
  if (modifier === undefined) return null;
  const value = parseValue(modifier);
  if (value === undefined) return undefined;
  if (value.kind === "named") {
    const n = parseNumber(value.name);
    if (n === undefined) return undefined;
    return isDigits(value.name) && n <= 100 ? n / 100 : undefined;
  }
  if (value.kind === "arbitrary" && value.hint === undefined) {
    const n = parseLength(value.body);
    if (n === undefined) return undefined;
    let a: number;
    if (n.unit === "none") a = n.value;
    else if (n.unit === "percent") a = n.value / 100;
    else return undefined;
    return a >= 0 && a <= 1 ? a : undefined;
  }
  return undefined;
}

const ALPHA_ON_TOKEN =
  "an opacity modifier on a theme color cannot be stored; bind the color or pick a color token with that opacity";

const COLOR_FUNCTIONS = [
  "rgb",
  "hsl",
  "hwb",
  "lab(",
  "lch(",
  "oklab(",
  "color(",
];

/**
 * Reads a color value: a theme color, `transparent`, a palette color or an
 * arbitrary color, with an optional opacity modifier.
 */
function readColor(
  theme: Theme,
  value: Value,
  modifier: string | undefined,
): ColorRead | undefined {
  const a = alpha(modifier);
  if (a === undefined) return undefined;
  const tokened = (kind: ClassKind, id: string): ColorRead => ({
    kind,
    value:
      a !== null
        ? { ok: false, reason: ALPHA_ON_TOKEN }
        : { ok: true, value: token(id) },
  });
  const literal = (kind: ClassKind, c: string): ColorRead => ({
    kind,
    value: { ok: true, value: color(a !== null ? withAlpha(c, a) : c) },
  });
  switch (value.kind) {
    case "named": {
      const entry = theme.entry("color", value.name);
      if (entry !== undefined) {
        if (entry.token !== undefined) return tokened("known", entry.token);
        if (entry.value?.kind === "color") {
          return literal("known", entry.value.value);
        }
        return undefined;
      }
      const c = paletteColor(value.name);
      return c === undefined ? undefined : literal("rawColor", c);
    }
    case "arbitrary": {
      if (value.hint !== undefined && value.hint !== "color") return undefined;
      const c = parseColor(value.body);
      if (c !== undefined) return literal("rawColor", c);
      const name = cssVar(value.body);
      if (name !== undefined) {
        const found = theme.variableByCssName(name);
        if (found === undefined) return undefined;
        return found[1].valueType === "color"
          ? tokened("arbitrary", found[0])
          : undefined;
      }
      const lower = value.body.toLowerCase();
      const colorFunction = COLOR_FUNCTIONS.some((f) => lower.startsWith(f));
      return colorFunction || value.hint !== undefined
        ? {
            kind: "rawColor",
            value: {
              ok: false,
              reason: "write arbitrary colors as hex or oklch()",
            },
          }
        : undefined;
    }
    case "var": {
      if (value.hint !== undefined && value.hint !== "color") return undefined;
      const found = theme.variableByCssName(value.name);
      if (found === undefined) return undefined;
      return found[1].valueType === "color"
        ? tokened("known", found[0])
        : undefined;
    }
  }
}

/** Options for a spacing-like value. */
interface Sizing {
  /** `w-1/2`. */
  fraction: boolean;
  /** `max-w-md` and the other container sizes. */
  container: boolean;
}

const NO_SIZING: Sizing = { fraction: false, container: false };

/** The variable a `(--name)` or `[var(--name)]` value names. */
function varToken(theme: Theme, name: string): PropValue | undefined {
  const found = theme.variableByCssName(name);
  return found === undefined ? undefined : token(found[0]);
}

type Read = [ClassKind, PropValue];

/**
 * Reads a spacing-like length: a spacing step (`4`, `1.5`), `px`, a named
 * spacing or container token, a fraction, an arbitrary length or a variable.
 */
function readLength(
  theme: Theme,
  value: Value,
  modifier: string | undefined,
  negative: boolean,
  sizing: Sizing,
): Read | undefined {
  const sign = negative ? -1 : 1;
  if (modifier !== undefined) {
    if (value.kind !== "named") return undefined;
    if (!sizing.fraction || !isDigits(value.name) || !isDigits(modifier)) {
      return undefined;
    }
    const n = parseNumber(value.name);
    const d = parseNumber(modifier);
    if (n === undefined || d === undefined || d === 0) return undefined;
    return ["known", number(((sign * n) / d) * 100, "percent")];
  }
  switch (value.kind) {
    case "named": {
      const name = value.name;
      if (name === "px") return ["known", px(sign)];
      const entry =
        theme.entry("spacing", name) ??
        (sizing.container ? theme.entry("container", name) : undefined);
      if (entry !== undefined) {
        const v = entryPropValue(entry);
        if (v === undefined) return undefined;
        if (negative) {
          return v.kind === "number"
            ? ["known", number(-v.value, v.unit)]
            : undefined;
        }
        return ["known", v];
      }
      const steps = parseNumber(name);
      if (steps === undefined) return undefined;
      const quarters = steps * 4;
      if (steps < 0 || !near(quarters, Math.round(quarters))) return undefined;
      return ["known", px(sign * steps * theme.spacingPx())];
    }
    case "arbitrary": {
      const { hint, body } = value;
      if (hint !== undefined && hint !== "length" && hint !== "percentage") {
        return undefined;
      }
      const name = cssVar(body);
      if (name !== undefined) {
        if (negative) return undefined;
        const t = varToken(theme, name);
        return t === undefined ? undefined : ["arbitrary", t];
      }
      const n = parseLength(body);
      if (n === undefined) return undefined;
      const lengthUnit =
        n.unit === "px" ||
        n.unit === "rem" ||
        n.unit === "em" ||
        n.unit === "percent";
      if (!lengthUnit && !(n.unit === "none" && near(n.value, 0))) {
        return undefined;
      }
      const unit: Unit = n.unit === "none" ? "px" : n.unit;
      return ["arbitrary", number(sign * n.value, unit)];
    }
    case "var": {
      if (negative || (value.hint !== undefined && value.hint !== "length")) {
        return undefined;
      }
      const t = varToken(theme, value.name);
      return t === undefined ? undefined : ["known", t];
    }
  }
}

/**
 * Reads a value for a theme namespace: a name, an arbitrary value checked by
 * `arbitrary`, or a variable.
 */
function readNamed(
  theme: Theme,
  ns: Namespace,
  value: Value,
  arbitrary: (body: string) => PropValue | undefined,
): Read | undefined {
  switch (value.kind) {
    case "named": {
      const entry = theme.entry(ns, value.name);
      const v = entry === undefined ? undefined : entryPropValue(entry);
      return v === undefined ? undefined : ["known", v];
    }
    case "arbitrary": {
      const name = cssVar(value.body);
      if (name !== undefined) {
        const t = varToken(theme, name);
        return t === undefined ? undefined : ["arbitrary", t];
      }
      const v = arbitrary(value.body);
      return v === undefined ? undefined : ["arbitrary", v];
    }
    case "var": {
      const t = varToken(theme, value.name);
      return t === undefined ? undefined : ["known", t];
    }
  }
}

/** An arbitrary length in the given units. */
function lengthIn(
  units: readonly Unit[],
): (body: string) => PropValue | undefined {
  return (body: string) => {
    const n = parseLength(body);
    return n !== undefined && units.includes(n.unit)
      ? { kind: "number", value: n.value, unit: n.unit }
      : undefined;
  };
}

const LENGTH_UNITS: readonly Unit[] = ["px", "rem", "em"];

/**
 * Parses an arbitrary box shadow list: `0 1px 2px 0 #0000000d`, with commas
 * between shadows and an optional `inset`.
 */
export function parseShadows(body: string): Shadow[] | undefined {
  const list: Shadow[] = [];
  for (const part of body.split(",")) {
    const lengths: number[] = [];
    let shadowColor: string | undefined;
    let inset = false;
    for (const word of part.split(/\s+/).filter((w) => w !== "")) {
      if (word === "inset") {
        inset = true;
        continue;
      }
      const c = parseColor(word);
      if (c !== undefined) {
        shadowColor = c;
        continue;
      }
      const n = parseLength(word);
      if (n === undefined) return undefined;
      const ok = n.unit === "px" || (n.unit === "none" && near(n.value, 0));
      if (!ok) return undefined;
      lengths.push(n.value);
    }
    if (lengths.length < 2 || lengths.length > 4) return undefined;
    while (lengths.length < 4) lengths.push(0);
    list.push({
      x: lengths[0] as number,
      y: lengths[1] as number,
      blur: lengths[2] as number,
      spread: lengths[3] as number,
      color: shadowColor ?? "#000000",
      inset,
    });
  }
  return list;
}

/** Reads one utility against the theme. */
export function mapUtility(
  theme: Theme,
  utility: string,
  negative: boolean,
): Mapped {
  if (!negative) {
    const mapped = staticUtility(utility);
    if (mapped !== undefined) return mapped;
  }
  // The longest root wins, so `border-x-2` is read as `border-x`.
  let root: string | undefined;
  for (const candidate of ALL_ROOTS) {
    if (!utility.startsWith(candidate)) continue;
    const rest = utility.slice(candidate.length);
    if (rest !== "" && !rest.startsWith("-")) continue;
    if (root === undefined || candidate.length >= root.length) root = candidate;
  }
  if (root === undefined) return unknown();
  const rest = utility.slice(root.length);
  if (rest === "")
    return functional(theme, root, undefined, undefined, negative);
  const [valueText, modifier] = splitModifier(rest.slice(1));
  const value = parseValue(valueText);
  return value === undefined
    ? unknown()
    : functional(theme, root, value, modifier, negative);
}

/** The keys a gap or padding root sets. */
function spacingKeys(root: string): string[] {
  switch (root) {
    case "gap":
      return ["gap"];
    case "gap-x":
      return ["columnGap"];
    case "gap-y":
      return ["rowGap"];
    case "p":
      return ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"];
    case "px":
      return ["paddingRight", "paddingLeft"];
    case "py":
      return ["paddingTop", "paddingBottom"];
    case "pt":
      return ["paddingTop"];
    case "pr":
      return ["paddingRight"];
    case "pb":
      return ["paddingBottom"];
    default:
      return ["paddingLeft"];
  }
}

const SPACING_ROOTS = new Set([
  "gap",
  "gap-x",
  "gap-y",
  "p",
  "px",
  "py",
  "pt",
  "pr",
  "pb",
  "pl",
]);

const SIZE_ROOTS = new Set([
  "w",
  "h",
  "size",
  "min-w",
  "max-w",
  "min-h",
  "max-h",
]);

function functional(
  theme: Theme,
  root: string,
  value: Value | undefined,
  modifier: string | undefined,
  negative: boolean,
): Mapped {
  if (NO_PROPERTY_ROOTS.includes(root)) {
    // Negative values are fine here: `-mt-4` is a real class.
    if (value === undefined) return unknown();
    return noProperty(value.kind === "arbitrary" ? "arbitrary" : "known");
  }
  const negatable = root === "left" || root === "top" || root === "rotate";
  if (negative && !negatable) return unknown();
  if (COLOR_ROOTS.includes(root)) {
    if (value === undefined) return unknown();
    const read = readColor(theme, value, modifier);
    if (read !== undefined) return noProperty(read.kind);
    if (value.kind === "arbitrary") return noProperty("arbitrary");
    if (value.kind === "named" && modifier === undefined) {
      return noProperty("known");
    }
    return unknown();
  }

  // Roots that work bare.
  if (value === undefined) {
    switch (root) {
      case "border":
        return set("known", [["strokeWidth", px(1)]]);
      case "rounded":
        return fromEntry(theme, "radius", "", "radius");
      case "shadow":
        return fromEntry(theme, "shadow", "", "shadow");
      default:
        return unknown();
    }
  }

  if (SPACING_ROOTS.has(root)) {
    const keys = spacingKeys(root);
    const read = readLength(theme, value, modifier, false, NO_SIZING);
    if (read === undefined) return unknown();
    return set(
      read[0],
      keys.map((key): Pair => [key, read[1]]),
    );
  }
  if (SIZE_ROOTS.has(root)) {
    if (value.kind === "named" && KEYWORD_SIZES.includes(value.name)) {
      return noProperty("known");
    }
    const read = readLength(theme, value, modifier, false, {
      fraction: true,
      container: true,
    });
    if (read === undefined) return unknown();
    const [kind, v] = read;
    const fixed = stringValue("fixed");
    switch (root) {
      case "w":
        return set(kind, [
          ["width", v],
          ["widthMode", fixed],
        ]);
      case "h":
        return set(kind, [
          ["height", v],
          ["heightMode", fixed],
        ]);
      case "size":
        return set(kind, [
          ["width", v],
          ["height", v],
          ["widthMode", fixed],
          ["heightMode", fixed],
        ]);
      case "min-w":
        return set(kind, [["minWidth", v]]);
      case "max-w":
        return set(kind, [["maxWidth", v]]);
      case "min-h":
        return set(kind, [["minHeight", v]]);
      default:
        return set(kind, [["maxHeight", v]]);
    }
  }
  switch (root) {
    case "left":
    case "top": {
      const key = root === "left" ? "x" : "y";
      if (
        value.kind === "named" &&
        (value.name === "auto" || value.name === "full")
      ) {
        return noProperty("known");
      }
      const read = readLength(theme, value, modifier, negative, NO_SIZING);
      return read === undefined ? unknown() : set(read[0], [[key, read[1]]]);
    }
    case "rotate": {
      const sign = negative ? -1 : 1;
      let read: Read | undefined;
      if (value.kind === "named" && isDigits(value.name)) {
        const d = parseNumber(value.name);
        if (d !== undefined) read = ["known", number(sign * d, "deg")];
      } else if (value.kind === "arbitrary" && value.hint === undefined) {
        const n = parseLength(value.body);
        if (n !== undefined && n.unit === "deg") {
          read = ["arbitrary", number(sign * n.value, "deg")];
        }
      }
      return single(read, modifier, "rotation");
    }
    case "bg": {
      if (value.kind === "named" && BG_KEYWORDS.includes(value.name)) {
        return noProperty("known");
      }
      if (
        value.kind === "arbitrary" &&
        readColor(theme, value, modifier) === undefined
      ) {
        // `bg-[url(...)]` and other background images.
        return noProperty("arbitrary");
      }
      return colorProp(theme, value, modifier, "fill");
    }
    case "border": {
      if (value.kind === "named" && BORDER_STYLES.includes(value.name)) {
        return noProperty("known");
      }
      if (value.kind === "named" && isDigits(value.name)) {
        const w = parseNumber(value.name);
        return w !== undefined && modifier === undefined
          ? set("known", [["strokeWidth", px(w)]])
          : unknown();
      }
      const lengths = lengthIn(LENGTH_UNITS);
      if (
        value.kind === "arbitrary" &&
        (value.hint === "length" ||
          (value.hint === undefined && lengths(value.body) !== undefined))
      ) {
        const w = lengths(value.body);
        return w !== undefined && modifier === undefined
          ? set("arbitrary", [["strokeWidth", w]])
          : unknown();
      }
      if (value.kind === "var" && value.hint === "length") {
        const t = varToken(theme, value.name);
        return t === undefined ? unknown() : set("known", [["strokeWidth", t]]);
      }
      return colorProp(theme, value, modifier, "stroke");
    }
    case "rounded":
      return single(
        readNamed(theme, "radius", value, lengthIn(LENGTH_UNITS)),
        modifier,
        "radius",
      );
    case "opacity": {
      let read: Read | undefined;
      if (value.kind === "named") {
        const a = alpha(value.name);
        if (a !== undefined && a !== null) read = ["known", plain(a)];
      } else if (value.kind === "arbitrary") {
        const n = parseLength(value.body);
        if (n?.unit === "none") read = ["arbitrary", plain(n.value)];
        else if (n?.unit === "percent") {
          read = ["arbitrary", plain(n.value / 100)];
        }
      } else {
        const t = varToken(theme, value.name);
        if (t !== undefined) read = ["known", t];
      }
      return single(read, modifier, "opacity");
    }
    case "shadow": {
      if (
        value.kind === "named" &&
        theme.entry("shadow", value.name) !== undefined
      ) {
        return fromEntry(theme, "shadow", value.name, "shadow");
      }
      if (value.kind === "arbitrary" && value.hint === undefined) {
        const list = parseShadows(value.body);
        if (list !== undefined) {
          return modifier === undefined
            ? set("arbitrary", [["shadow", { kind: "shadows", value: list }]])
            : unknown();
        }
      }
      if (value.kind === "var" && value.hint === undefined) {
        const found = theme.variableByCssName(value.name);
        if (found !== undefined && found[1].valueType === "shadow") {
          return set("known", [["shadow", token(found[0])]]);
        }
      }
      // A shadow color, such as `shadow-primary/20`.
      const read = readColor(theme, value, modifier);
      return read === undefined ? unknown() : noProperty(read.kind);
    }
    case "text":
      return textUtility(theme, value, modifier);
    case "font":
      return fontUtility(theme, value, modifier);
    case "leading": {
      let read: Read | undefined;
      if (
        value.kind === "named" &&
        theme.entry("leading", value.name) === undefined
      ) {
        const length = readLength(theme, value, undefined, false, NO_SIZING);
        if (
          length !== undefined &&
          length[1].kind === "number" &&
          parseNumber(value.name) !== undefined
        ) {
          read = length;
        }
      } else {
        read = readNamed(theme, "leading", value, (body) => {
          const n = parseLength(body);
          return n !== undefined &&
            (n.unit === "none" ||
              n.unit === "px" ||
              n.unit === "rem" ||
              n.unit === "em")
            ? { kind: "number", value: n.value, unit: n.unit }
            : undefined;
        });
      }
      return single(read, modifier, "lineHeight");
    }
    case "tracking":
      return single(
        readNamed(theme, "tracking", value, lengthIn(LENGTH_UNITS)),
        modifier,
        "letterSpacing",
      );
    case "grid-cols":
    case "grid-rows": {
      const key = root === "grid-cols" ? "gridColumns" : "gridRows";
      if (value.kind === "named" && isDigits(value.name)) {
        const count = parseNumber(value.name);
        return count !== undefined && modifier === undefined && count >= 1
          ? set("known", [[key, plain(count)]])
          : unknown();
      }
      if (
        value.kind === "named" &&
        (value.name === "none" || value.name === "subgrid")
      ) {
        return noProperty("known");
      }
      if (value.kind === "arbitrary") return noProperty("arbitrary");
      if (value.kind === "var") return noProperty("known");
      return unknown();
    }
    case "object":
      return value.kind === "arbitrary" &&
        value.hint === undefined &&
        modifier === undefined
        ? set("arbitrary", [["objectPosition", stringValue(value.body.trim())]])
        : unknown();
    default:
      return unknown();
  }
}

/** `font-*`: a family or a weight. */
function fontUtility(
  theme: Theme,
  value: Value,
  modifier: string | undefined,
): Mapped {
  let read: [string, ClassKind, PropValue] | undefined;
  switch (value.kind) {
    case "named": {
      const family = theme.entry("font", value.name);
      const familyValue =
        family === undefined ? undefined : entryPropValue(family);
      if (familyValue !== undefined) {
        read = ["fontFamily", "known", familyValue];
        break;
      }
      const weight = theme.entry("fontWeight", value.name);
      const weightValue =
        weight === undefined ? undefined : entryPropValue(weight);
      if (weightValue !== undefined) {
        read = ["fontWeight", "known", weightValue];
      }
      break;
    }
    case "arbitrary": {
      const { hint, body } = value;
      const weight = parseNumber(body);
      if (
        (hint === undefined || hint === "number" || hint === "weight") &&
        weight !== undefined
      ) {
        read = ["fontWeight", "arbitrary", plain(weight)];
      } else if (hint === undefined || hint === "family-name") {
        read = ["fontFamily", "arbitrary", stringValue(body.trim())];
      }
      break;
    }
    case "var": {
      let key: string;
      if (value.hint === "number" || value.hint === "weight") {
        key = "fontWeight";
      } else if (value.hint === undefined || value.hint === "family-name") {
        key = "fontFamily";
      } else {
        return unknown();
      }
      const t = varToken(theme, value.name);
      if (t !== undefined) read = [key, "known", t];
      break;
    }
  }
  return read !== undefined && modifier === undefined
    ? set(read[1], [[read[0], read[2]]])
    : unknown();
}

/** Size keywords that set no Delight property (`w-screen`, `max-w-none`). */
const KEYWORD_SIZES = [
  "auto",
  "min",
  "max",
  "fit",
  "screen",
  "svw",
  "lvw",
  "dvw",
  "svh",
  "lvh",
  "dvh",
  "none",
  "prose",
  "full",
  "lh",
];

const BG_KEYWORDS = [
  "none",
  "fixed",
  "local",
  "scroll",
  "center",
  "top",
  "bottom",
  "left",
  "right",
  "cover",
  "contain",
  "auto",
  "repeat",
  "no-repeat",
  "repeat-x",
  "repeat-y",
  "repeat-round",
  "repeat-space",
];

const BORDER_STYLES = ["solid", "dashed", "dotted", "double", "hidden", "none"];

/** A one-key result from a read, refusing a modifier. */
function single(
  read: Read | undefined,
  modifier: string | undefined,
  key: string,
): Mapped {
  return read !== undefined && modifier === undefined
    ? set(read[0], [[key, read[1]]])
    : unknown();
}

/** A class that names a theme entry directly. */
function fromEntry(
  theme: Theme,
  ns: Namespace,
  name: string,
  key: string,
): Mapped {
  const entry = theme.entry(ns, name);
  const v = entry === undefined ? undefined : entryPropValue(entry);
  return v === undefined ? unknown() : set("known", [[key, v]]);
}

function colorProp(
  theme: Theme,
  value: Value,
  modifier: string | undefined,
  key: string,
): Mapped {
  const read = readColor(theme, value, modifier);
  if (read === undefined) return unknown();
  return read.value.ok
    ? set(read.kind, [[key, read.value.value]])
    : unsupported(read.kind, [key], read.value.reason);
}

/**
 * `text-*`: a type style, a font size (with an optional `/line-height`) or a
 * text color.
 */
function textUtility(
  theme: Theme,
  value: Value,
  modifier: string | undefined,
): Mapped {
  let size: [ClassKind, Pair[]] | undefined;
  switch (value.kind) {
    case "named": {
      const entry = theme.entry("text", value.name);
      if (entry === undefined) break;
      const v = entryPropValue(entry);
      if (entry.typography) {
        size = ["known", v === undefined ? [] : [["textStyle", v]]];
      } else {
        const props: Pair[] = [];
        if (v !== undefined) props.push(["fontSize", v]);
        if (entry.lineHeight !== undefined) {
          props.push(["lineHeight", entry.lineHeight]);
        }
        size = ["known", props];
      }
      break;
    }
    case "arbitrary": {
      const { hint, body } = value;
      if (hint !== undefined && hint !== "length") break;
      const v = lengthIn(["px", "rem", "em", "percent"])(body);
      if (v !== undefined) {
        size = ["arbitrary", [["fontSize", v]]];
      } else if (hint !== undefined) {
        const name = cssVar(body);
        const t = name === undefined ? undefined : varToken(theme, name);
        if (t !== undefined) size = ["arbitrary", [["fontSize", t]]];
      }
      break;
    }
    case "var": {
      if (value.hint !== "length") break;
      const t = varToken(theme, value.name);
      if (t !== undefined) size = ["known", [["fontSize", t]]];
      break;
    }
  }

  if (size === undefined) return colorProp(theme, value, modifier, "color");
  const [kind, props] = size;
  if (props.length === 0) return unknown();
  if (modifier === undefined) return set(kind, props);
  if (props.some(([key]) => key === "textStyle")) {
    return unsupported(
      kind,
      ["textStyle"],
      "a type style sets its own line height; use leading-* to change it",
    );
  }
  const line = parseValue(modifier);
  if (line === undefined) return unknown();
  let lineHeight: PropValue | undefined;
  switch (line.kind) {
    case "named": {
      const entry = theme.entry("leading", line.name);
      lineHeight = entry === undefined ? undefined : entryPropValue(entry);
      if (lineHeight === undefined && parseNumber(line.name) !== undefined) {
        lineHeight = readLength(theme, line, undefined, false, NO_SIZING)?.[1];
      }
      break;
    }
    case "arbitrary": {
      const n = parseLength(line.body);
      if (
        n !== undefined &&
        (n.unit === "none" ||
          n.unit === "px" ||
          n.unit === "rem" ||
          n.unit === "em")
      ) {
        lineHeight = { kind: "number", value: n.value, unit: n.unit };
      }
      break;
    }
    case "var":
      lineHeight = varToken(theme, line.name);
      break;
  }
  if (lineHeight === undefined) return unknown();
  return set(kind, [
    ...props.filter(([key]) => key !== "lineHeight"),
    ["lineHeight", lineHeight],
  ]);
}
