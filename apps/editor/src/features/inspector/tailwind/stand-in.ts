// A local stand-in for the Tailwind mapping (W1-05), on Tailwind's default
// theme with a 4 px spacing step. `gap-4` reads as 16 px only because this
// scale says so; a value the scale cannot name is written as an arbitrary
// value such as `gap-[15px]`, never rounded. Token bindings read and write
// through each variable's public CSS name, so `bg-primary` is the color
// variable whose `cssName` is `--primary`.

import type {
  Library,
  NumberValue,
  PropValue,
  Variable,
  VariableType,
} from "@delight/protocol";
import { formatNumber, parseColorInput, valuesEqual } from "../model/values";
import type {
  TailwindBridge,
  TailwindContext,
  TailwindParse,
  TailwindProblem,
} from "./bridge";

type Read = { key: string; value: PropValue } | { problem: string };

const text = (value: string): PropValue => ({ kind: "string", value });
const bool = (value: boolean): PropValue => ({ kind: "bool", value });
const px = (value: number): PropValue => ({
  kind: "number",
  value,
  unit: "px",
});
const plain = (value: number): PropValue => ({
  kind: "number",
  value,
  unit: "none",
});
const em = (value: number): PropValue => ({
  kind: "number",
  value,
  unit: "em",
});

/** Whole classes that set one property to one value. */
const KEYWORDS: readonly (readonly [string, string, PropValue])[] = [
  ["flex", "layout", text("flex")],
  ["grid", "layout", text("grid")],
  ["block", "layout", text("none")],
  ["relative", "position", text("flow")],
  ["absolute", "position", text("absolute")],
  ["flex-row", "direction", text("row")],
  ["flex-col", "direction", text("column")],
  ["flex-wrap", "wrap", bool(true)],
  ["flex-nowrap", "wrap", bool(false)],
  ["items-start", "alignItems", text("start")],
  ["items-center", "alignItems", text("center")],
  ["items-end", "alignItems", text("end")],
  ["items-stretch", "alignItems", text("stretch")],
  ["items-baseline", "alignItems", text("baseline")],
  ["justify-start", "justifyContent", text("start")],
  ["justify-center", "justifyContent", text("center")],
  ["justify-end", "justifyContent", text("end")],
  ["justify-between", "justifyContent", text("between")],
  ["justify-around", "justifyContent", text("around")],
  ["justify-evenly", "justifyContent", text("evenly")],
  ["overflow-hidden", "clip", bool(true)],
  ["overflow-visible", "clip", bool(false)],
  ["w-full", "widthMode", text("fill")],
  ["w-fit", "widthMode", text("hug")],
  ["h-full", "heightMode", text("fill")],
  ["h-fit", "heightMode", text("hug")],
  ["text-left", "textAlign", text("left")],
  ["text-center", "textAlign", text("center")],
  ["text-right", "textAlign", text("right")],
  ["text-justify", "textAlign", text("justify")],
  ["text-wrap", "textWrap", text("wrap")],
  ["text-nowrap", "textWrap", text("nowrap")],
  ["text-balance", "textWrap", text("balance")],
  ["truncate", "textWrap", text("truncate")],
  ["font-thin", "fontWeight", plain(100)],
  ["font-extralight", "fontWeight", plain(200)],
  ["font-light", "fontWeight", plain(300)],
  ["font-normal", "fontWeight", plain(400)],
  ["font-medium", "fontWeight", plain(500)],
  ["font-semibold", "fontWeight", plain(600)],
  ["font-bold", "fontWeight", plain(700)],
  ["font-extrabold", "fontWeight", plain(800)],
  ["font-black", "fontWeight", plain(900)],
  ["leading-none", "lineHeight", plain(1)],
  ["leading-tight", "lineHeight", plain(1.25)],
  ["leading-snug", "lineHeight", plain(1.375)],
  ["leading-normal", "lineHeight", plain(1.5)],
  ["leading-relaxed", "lineHeight", plain(1.625)],
  ["leading-loose", "lineHeight", plain(2)],
  ["tracking-tighter", "letterSpacing", em(-0.05)],
  ["tracking-tight", "letterSpacing", em(-0.025)],
  ["tracking-normal", "letterSpacing", em(0)],
  ["tracking-wide", "letterSpacing", em(0.025)],
  ["tracking-wider", "letterSpacing", em(0.05)],
  ["tracking-widest", "letterSpacing", em(0.1)],
  ["object-cover", "objectFit", text("cover")],
  ["object-contain", "objectFit", text("contain")],
  ["object-fill", "objectFit", text("fill")],
  ["object-none", "objectFit", text("none")],
  ["border", "strokeWidth", px(1)],
  ["border-0", "strokeWidth", px(0)],
  ["border-2", "strokeWidth", px(2)],
  ["border-4", "strokeWidth", px(4)],
  ["border-8", "strokeWidth", px(8)],
  ["rounded", "radius", px(4)],
  ["rounded-none", "radius", px(0)],
  ["rounded-xs", "radius", px(2)],
  ["rounded-sm", "radius", px(4)],
  ["rounded-md", "radius", px(6)],
  ["rounded-lg", "radius", px(8)],
  ["rounded-xl", "radius", px(12)],
  ["rounded-2xl", "radius", px(16)],
  ["rounded-3xl", "radius", px(24)],
  ["rounded-4xl", "radius", px(32)],
  ["rounded-full", "radius", px(9999)],
];

/** Named font sizes, for reading only; writing uses exact pixel values. */
const FONT_SIZES: Record<string, number> = {
  xs: 12,
  sm: 14,
  base: 16,
  lg: 18,
  xl: 20,
  "2xl": 24,
  "3xl": 30,
  "4xl": 36,
  "5xl": 48,
};

/** Properties written on the spacing scale, by class prefix. */
const SPACING: readonly (readonly [string, string])[] = [
  ["gap-x", "columnGap"],
  ["gap-y", "rowGap"],
  ["gap", "gap"],
  ["min-w", "minWidth"],
  ["max-w", "maxWidth"],
  ["min-h", "minHeight"],
  ["max-h", "maxHeight"],
  ["w", "width"],
  ["h", "height"],
  ["pt", "paddingTop"],
  ["pr", "paddingRight"],
  ["pb", "paddingBottom"],
  ["pl", "paddingLeft"],
];

const PADDING_SHORTHANDS: Record<string, readonly string[]> = {
  p: ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"],
  px: ["paddingLeft", "paddingRight"],
  py: ["paddingTop", "paddingBottom"],
};

/** Properties written as colors, by class prefix. */
const COLORS: readonly (readonly [string, string])[] = [
  ["bg", "fill"],
  ["border", "stroke"],
  ["text", "color"],
];

/** The CSS text of a number value: `16px`, `1.5rem`, `50%`. */
function cssLength(value: NumberValue): string {
  const unit = value.unit === "percent" ? "%" : value.unit;
  return `${formatNumber(value.value)}${unit === "none" ? "" : unit}`;
}

function tokenName(variable: Variable): string {
  return variable.cssName.startsWith("--")
    ? variable.cssName.slice(2)
    : variable.cssName;
}

function variableById(library: Library, id: string): Variable | undefined {
  return library.variables.find((variable) => variable.id === id);
}

function spacingClass(
  prefix: string,
  value: PropValue,
  library: Library,
): string | undefined {
  if (value.kind === "token") {
    const variable = variableById(library, value.variableId);
    return variable === undefined
      ? undefined
      : `${prefix}-(${variable.cssName})`;
  }
  if (value.kind !== "number") return undefined;
  if (value.unit === "px" && value.value === 1) return `${prefix}-px`;
  // Whole and half steps only (2 px apart); anything finer is written as
  // the exact length so 15 px never reads as a scale step.
  if (value.unit === "px" && value.value >= 0 && value.value % 2 === 0) {
    return `${prefix}-${formatNumber(value.value / 4)}`;
  }
  return `${prefix}-[${cssLength(value)}]`;
}

function colorClass(
  prefix: string,
  value: PropValue,
  library: Library,
): string | undefined {
  if (value.kind === "token") {
    const variable = variableById(library, value.variableId);
    return variable === undefined
      ? undefined
      : `${prefix}-${tokenName(variable)}`;
  }
  if (value.kind !== "color") return undefined;
  return `${prefix}-[${value.value.replaceAll(" ", "_")}]`;
}

function keywordFor(key: string, value: PropValue): string | undefined {
  const found = KEYWORDS.find(
    ([, entryKey, entryValue]) =>
      entryKey === key && valuesEqual(entryValue, value),
  );
  return found?.[0];
}

function classFor(
  key: string,
  value: PropValue,
  props: Readonly<Record<string, PropValue>>,
  library: Library,
): string | undefined {
  const keyword = keywordFor(key, value);
  if (keyword !== undefined) return keyword;
  const spacing = SPACING.find(([, entryKey]) => entryKey === key);
  if (spacing !== undefined) {
    const mode = key === "width" ? props.widthMode : props.heightMode;
    const hidden =
      (key === "width" || key === "height") &&
      mode?.kind === "string" &&
      mode.value !== "fixed";
    return hidden ? undefined : spacingClass(spacing[0], value, library);
  }
  const color = COLORS.find(([, entryKey]) => entryKey === key);
  if (color !== undefined) return colorClass(color[0], value, library);
  if (value.kind === "token") {
    const variable = variableById(library, value.variableId);
    if (variable === undefined) return undefined;
    if (key === "radius") return `rounded-(${variable.cssName})`;
    if (key === "opacity") return `opacity-(${variable.cssName})`;
    return undefined;
  }
  if (value.kind !== "number") return undefined;
  switch (key) {
    case "radius":
      return `rounded-[${cssLength(value)}]`;
    case "strokeWidth":
      return `border-[${cssLength(value)}]`;
    case "opacity": {
      const percent = value.value * 100;
      return Number.isInteger(Number(percent.toFixed(6)))
        ? `opacity-${formatNumber(percent)}`
        : `opacity-[${formatNumber(value.value)}]`;
    }
    case "fontSize":
      return `text-[${cssLength(value)}]`;
    case "fontWeight":
      return `font-[${formatNumber(value.value)}]`;
    case "lineHeight":
      return `leading-[${cssLength(value)}]`;
    case "letterSpacing":
      return `tracking-[${cssLength(value)}]`;
    case "gridColumns":
      return Number.isInteger(value.value)
        ? `grid-cols-${value.value}`
        : undefined;
    case "gridRows":
      return Number.isInteger(value.value)
        ? `grid-rows-${value.value}`
        : undefined;
    default:
      return undefined;
  }
}

/** The order classes are written in. */
const WRITE_ORDER = [
  "layout",
  "position",
  "direction",
  "wrap",
  "gridColumns",
  "gridRows",
  "alignItems",
  "justifyContent",
  "gap",
  "columnGap",
  "rowGap",
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
  "widthMode",
  "width",
  "heightMode",
  "height",
  "minWidth",
  "maxWidth",
  "minHeight",
  "maxHeight",
  "clip",
  "radius",
  "opacity",
  "fill",
  "strokeWidth",
  "stroke",
  "color",
  "fontSize",
  "fontWeight",
  "lineHeight",
  "letterSpacing",
  "textAlign",
  "textWrap",
  "objectFit",
];

const PADDING_KEYS = [
  "paddingTop",
  "paddingRight",
  "paddingBottom",
  "paddingLeft",
];

function paddingClasses(
  props: Readonly<Record<string, PropValue>>,
  library: Library,
): string[] {
  const [top, right, bottom, left] = PADDING_KEYS.map((key) => props[key]);
  const all = [top, right, bottom, left];
  if (top !== undefined && all.every((value) => valuesEqual(value, top))) {
    const shorthand = spacingClass("p", top, library);
    return shorthand === undefined ? [] : [shorthand];
  }
  const result: string[] = [];
  const pairs: readonly (readonly [
    string,
    PropValue | undefined,
    PropValue | undefined,
    string,
    string,
  ])[] = [
    ["py", top, bottom, "pt", "pb"],
    ["px", left, right, "pl", "pr"],
  ];
  for (const [shorthand, first, second, firstPrefix, secondPrefix] of pairs) {
    if (first !== undefined && valuesEqual(first, second)) {
      const value = spacingClass(shorthand, first, library);
      if (value !== undefined) result.push(value);
      continue;
    }
    for (const [prefix, value] of [
      [firstPrefix, first],
      [secondPrefix, second],
    ] as const) {
      if (value === undefined) continue;
      const written = spacingClass(prefix, value, library);
      if (written !== undefined) result.push(written);
    }
  }
  return result;
}

function toClasses(
  props: Readonly<Record<string, PropValue>>,
  context: TailwindContext,
): string {
  const classes: string[] = [];
  for (const key of WRITE_ORDER) {
    if (key === "paddingTop") {
      classes.push(...paddingClasses(props, context.library));
      continue;
    }
    if (PADDING_KEYS.includes(key)) continue;
    const value = props[key];
    if (value === undefined) continue;
    const written = classFor(key, value, props, context.library);
    if (written !== undefined) classes.push(written);
  }
  return classes.join(" ");
}

const SCALE_STEP = /^\d+(?:\.\d+)?$/;
const ARBITRARY = /^\[(.+)\]$/;
const CSS_VARIABLE = /^\((--[A-Za-z0-9_-]+)\)$/;
const LENGTH = /^(-?(?:\d+\.?\d*|\.\d+))(px|rem|em|%)?$/;

function readLength(
  textValue: string,
  fallback: "px" | "none",
): NumberValue | undefined {
  const match = LENGTH.exec(textValue);
  if (match === null) return undefined;
  const value = Number(match[1]);
  const suffix = match[2];
  if (suffix === undefined) return { value, unit: fallback };
  return {
    value,
    unit: suffix === "%" ? "percent" : (suffix as "px" | "rem" | "em"),
  };
}

function variablesByCssName(
  library: Library,
  cssName: string,
  types: readonly VariableType[],
): Variable[] {
  return library.variables.filter(
    (variable) => variable.cssName === cssName && types.includes(variable.type),
  );
}

function readToken(
  key: string,
  cssName: string,
  types: readonly VariableType[],
  library: Library,
): Read {
  const matches = variablesByCssName(library, cssName, types);
  if (matches.length === 1) {
    const [variable] = matches;
    return { key, value: { kind: "token", variableId: variable.id } };
  }
  if (matches.length > 1) {
    return {
      problem: `${cssName} matches ${matches.length} tokens; keep the current binding or pick one in the token picker`,
    };
  }
  return { problem: `No token is named ${cssName}` };
}

function readSpacing(key: string, rest: string, library: Library): Read {
  if (rest === "px") return { key, value: px(1) };
  if (SCALE_STEP.test(rest)) return { key, value: px(Number(rest) * 4) };
  const variable = CSS_VARIABLE.exec(rest);
  if (variable !== null) {
    return readToken(key, variable[1], ["dimension"], library);
  }
  const arbitrary = ARBITRARY.exec(rest);
  const length =
    arbitrary === null ? undefined : readLength(arbitrary[1], "px");
  if (length === undefined) return { problem: "Not a size on this scale" };
  return { key, value: { kind: "number", ...length } };
}

function readColor(key: string, rest: string, library: Library): Read {
  const arbitrary = ARBITRARY.exec(rest);
  if (arbitrary !== null) {
    const color = parseColorInput(arbitrary[1].replaceAll("_", " "));
    return color === undefined
      ? { problem: "Not a color" }
      : { key, value: { kind: "color", value: color } };
  }
  return readToken(key, `--${rest}`, ["color"], library);
}

function readClass(name: string, library: Library): Read {
  const keyword = KEYWORDS.find(([entry]) => entry === name);
  if (keyword !== undefined) return { key: keyword[1], value: keyword[2] };
  for (const [prefix, key] of SPACING) {
    if (name.startsWith(`${prefix}-`)) {
      return readSpacing(key, name.slice(prefix.length + 1), library);
    }
  }
  const textRest = name.startsWith("text-") ? name.slice(5) : undefined;
  if (textRest !== undefined) {
    const size = FONT_SIZES[textRest];
    if (size !== undefined) return { key: "fontSize", value: px(size) };
    const arbitrary = ARBITRARY.exec(textRest);
    const length =
      arbitrary === null ? undefined : readLength(arbitrary[1], "px");
    if (length !== undefined) {
      return { key: "fontSize", value: { kind: "number", ...length } };
    }
  }
  const borderRest = name.startsWith("border-") ? name.slice(7) : undefined;
  if (borderRest !== undefined) {
    const arbitrary = ARBITRARY.exec(borderRest);
    const length =
      arbitrary === null ? undefined : readLength(arbitrary[1], "px");
    if (length !== undefined) {
      return { key: "strokeWidth", value: { kind: "number", ...length } };
    }
  }
  for (const [prefix, key] of COLORS) {
    if (name.startsWith(`${prefix}-`)) {
      return readColor(key, name.slice(prefix.length + 1), library);
    }
  }
  return readOther(name, library);
}

function readOther(name: string, library: Library): Read {
  const roundedVariable = /^rounded-\((--[A-Za-z0-9_-]+)\)$/.exec(name);
  if (roundedVariable !== null) {
    return readToken("radius", roundedVariable[1], ["dimension"], library);
  }
  const rounded = /^rounded-\[(.+)\]$/.exec(name);
  if (rounded !== null) {
    const length = readLength(rounded[1], "px");
    return length === undefined
      ? { problem: "Not a radius" }
      : { key: "radius", value: { kind: "number", ...length } };
  }
  const opacityVariable = /^opacity-\((--[A-Za-z0-9_-]+)\)$/.exec(name);
  if (opacityVariable !== null) {
    return readToken("opacity", opacityVariable[1], ["number"], library);
  }
  const opacity = /^opacity-(\d+)$/.exec(name);
  if (opacity !== null) {
    return { key: "opacity", value: plain(Number(opacity[1]) / 100) };
  }
  const opacityArbitrary = /^opacity-\[(\d*\.?\d+)\]$/.exec(name);
  if (opacityArbitrary !== null) {
    return { key: "opacity", value: plain(Number(opacityArbitrary[1])) };
  }
  const weight = /^font-\[(\d+)\]$/.exec(name);
  if (weight !== null) {
    return { key: "fontWeight", value: plain(Number(weight[1])) };
  }
  const leadingStep = /^leading-(\d+(?:\.\d+)?)$/.exec(name);
  if (leadingStep !== null) {
    return { key: "lineHeight", value: px(Number(leadingStep[1]) * 4) };
  }
  const leading = /^leading-\[(.+)\]$/.exec(name);
  if (leading !== null) {
    const length = readLength(leading[1], "none");
    return length === undefined
      ? { problem: "Not a line height" }
      : { key: "lineHeight", value: { kind: "number", ...length } };
  }
  const tracking = /^tracking-\[(.+)\]$/.exec(name);
  if (tracking !== null) {
    const length = readLength(tracking[1], "px");
    return length === undefined
      ? { problem: "Not a letter spacing" }
      : { key: "letterSpacing", value: { kind: "number", ...length } };
  }
  const grid = /^grid-(cols|rows)-(\d+)$/.exec(name);
  if (grid !== null) {
    const key = grid[1] === "cols" ? "gridColumns" : "gridRows";
    return { key, value: plain(Number(grid[2])) };
  }
  return { problem: "No property matches this class" };
}

function fromClasses(classes: string, context: TailwindContext): TailwindParse {
  const props: Record<string, PropValue> = {};
  const problems: TailwindProblem[] = [];
  const setBy: Record<string, string> = {};
  for (const name of classes.split(/\s+/).filter(Boolean)) {
    if (/^[a-z0-9]+:/.test(name)) {
      problems.push({
        className: name,
        message:
          "Write classes without a breakpoint prefix; pick the breakpoint above instead",
      });
      continue;
    }
    const padding = /^(p|px|py)-(.+)$/.exec(name);
    const read =
      padding === null ? readClass(name, context.library) : undefined;
    const reads: Read[] =
      padding === null
        ? read === undefined
          ? []
          : [read]
        : PADDING_SHORTHANDS[padding[1]].map((key) =>
            readSpacing(key, padding[2], context.library),
          );
    for (const entry of reads) {
      if ("problem" in entry) {
        problems.push({ className: name, message: entry.problem });
        break;
      }
      const earlier = setBy[entry.key];
      if (earlier !== undefined && earlier !== name) {
        problems.push({
          className: name,
          message: `${earlier} already sets this property`,
        });
        break;
      }
      setBy[entry.key] = name;
      props[entry.key] = entry.value;
    }
  }
  return { props, problems };
}

/** The local Tailwind stand-in. */
export const standInTailwind: TailwindBridge = { toClasses, fromClasses };
