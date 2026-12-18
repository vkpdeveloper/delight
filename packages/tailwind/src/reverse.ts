// Properties to classes. Mirrors crates/tailwind/src/reverse.rs.
//
// `propToClass` finds the class for one property, and `propsToClasses`
// writes a whole node as one static class string. A literal becomes a named
// class only when the theme resolves that class to exactly the same value:
// `16px` is `gap-4` on a 4 px spacing scale and has no named class on a 5 px
// one. Values are never rounded to a nearby class; the nearest classes come
// back as options instead.

import {
  BREAKPOINTS,
  type NumberValue,
  PROPERTIES,
  type PropValue,
  propertySpec,
  propKeyBase,
  propKeyBreakpoint,
  propKeySpec,
  type Shadow,
} from "@delight/protocol";
import { classToProps, type PropMap } from "./classes";
import { paletteName } from "./palette";
import type { Namespace, Theme, ThemeEntry } from "./theme";
import {
  fmtLength,
  fmtNum,
  near,
  normalizeColor,
  roundHalfAway,
  toClassText,
  toPx,
} from "./value";

/** The class for one property value. */
export type ClassMatch =
  /** One class sets exactly this value. */
  | { status: "exact"; class: string }
  /** Several classes set exactly this value. Sorted. */
  | { status: "ambiguous"; candidates: string[] }
  /**
   * No named class sets this value. `nearest` are the named classes just
   * below and above it, and `arbitrary` is a class with the exact value,
   * when Tailwind can write one.
   */
  | { status: "unsupported"; nearest: string[]; arbitrary?: string }
  /** The property is not styled with classes, or the value needs no class. */
  | { status: "noClass" };

/** A property whose class needs a decision. */
export interface Unresolved {
  key: string;
  result: ClassMatch;
}

/** What `propsToClasses` returns. */
export interface ClassesResult {
  /**
   * A complete static class string. An ambiguous property uses its first
   * candidate and an unsupported one its arbitrary class, when there is one;
   * both are also listed in `unresolved`.
   */
  classes: string;
  unresolved: Unresolved[];
}

/**
 * Whether two property values are the same, ignoring floating point noise
 * and the spelling of colors.
 */
export function sameValue(a: PropValue, b: PropValue): boolean {
  switch (a.kind) {
    case "number":
      return b.kind === "number" && sameNumber(a, b);
    case "color":
      return (
        b.kind === "color" &&
        normalizeColor(a.value) === normalizeColor(b.value)
      );
    case "shadows":
      return (
        b.kind === "shadows" &&
        a.value.length === b.value.length &&
        a.value.every((s, i) => sameShadow(s, b.value[i] as Shadow))
      );
    case "string":
      return b.kind === "string" && a.value === b.value;
    case "bool":
      return b.kind === "bool" && a.value === b.value;
    case "token":
      return b.kind === "token" && a.variableId === b.variableId;
  }
}

function sameNumber(a: NumberValue, b: NumberValue): boolean {
  if (a.unit === b.unit) return near(a.value, b.value);
  const pa = toPx(a);
  const pb = toPx(b);
  return pa !== undefined && pb !== undefined && near(pa, pb);
}

function sameShadow(a: Shadow, b: Shadow): boolean {
  return (
    near(a.x, b.x) &&
    near(a.y, b.y) &&
    near(a.blur, b.blur) &&
    near(a.spread, b.spread) &&
    (a.inset ?? false) === (b.inset ?? false) &&
    normalizeColor(a.color) === normalizeColor(b.color) &&
    a.colorToken?.variableId === b.colorToken?.variableId
  );
}

/** The conventional spacing steps, for suggesting nearby classes. */
const STEPS = [
  0, 0.5, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7, 8, 9, 10, 11, 12, 14, 16, 20, 24,
  28, 32, 36, 40, 44, 48, 52, 56, 60, 64, 72, 80, 96,
];

/** A class name: `root-name`, or `root` for the bare name. */
function className(root: string, name: string): string {
  return name === "" ? root : `${root}-${name}`;
}

/** Compares strings by code unit, as Rust sorts `String`s. */
function byCodeUnit(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** The result for a list of classes that each set the value exactly. */
function found(list: string[]): ClassMatch | undefined {
  const candidates = [...new Set(list)].sort(byCodeUnit);
  if (candidates.length === 0) return undefined;
  if (candidates.length === 1) {
    return { status: "exact", class: candidates[0] as string };
  }
  return { status: "ambiguous", candidates };
}

function unsupported(nearest: string[], arbitrary?: string): ClassMatch {
  return arbitrary === undefined
    ? { status: "unsupported", nearest }
    : { status: "unsupported", nearest, arbitrary };
}

function exact(c: string): ClassMatch {
  return { status: "exact", class: c };
}

/** The names just below and just above `target` in `[value, name]` pairs. */
function nearest(options: [number, string][], target: number): string[] {
  let below: [number, string] | undefined;
  let above: [number, string] | undefined;
  for (const option of options) {
    const [v] = option;
    if (near(v, target)) continue;
    // The last of equal values below, and the first of equal values above.
    if (v < target && (below === undefined || v >= below[0])) below = option;
    if (v > target && (above === undefined || v < above[0])) above = option;
  }
  const out: string[] = [];
  if (below !== undefined) out.push(below[1]);
  if (above !== undefined) out.push(above[1]);
  return out;
}

/** The arbitrary class for a number: `root-[18px]`. */
function arbitraryNumber(root: string, n: NumberValue): string {
  return `${root}-[${fmtLength(n)}]`;
}

/** Entries of a namespace that literals may be written as, with their values. */
function matchable(
  theme: Theme,
  ns: Namespace,
): [string, ThemeEntry, PropValue][] {
  const out: [string, ThemeEntry, PropValue][] = [];
  for (const [name, entry] of theme.entries(ns)) {
    if (!entry.matchable || entry.typography || entry.value === undefined) {
      continue;
    }
    out.push([name, entry, entry.value]);
  }
  return out;
}

/**
 * Matches a literal against the named entries of a namespace, comparing with
 * `sameValue`, and suggests the nearest by `measure` when none match.
 */
function matchNamed(
  theme: Theme,
  ns: Namespace,
  root: string,
  value: PropValue,
  measure: (v: PropValue) => number | undefined,
  arbitrary: string | undefined,
): ClassMatch {
  const entries = matchable(theme, ns);
  const result = found(
    entries
      .filter(([, , v]) => sameValue(v, value))
      .map(([name]) => className(root, name)),
  );
  if (result !== undefined) return result;
  const options: [number, string][] = [];
  for (const [name, , v] of entries) {
    const m = measure(v);
    if (m !== undefined) options.push([m, className(root, name)]);
  }
  const target = measure(value);
  return unsupported(
    target === undefined ? [] : nearest(options, target),
    arbitrary,
  );
}

/** A number in pixels. */
function pxOf(value: PropValue): number | undefined {
  return value.kind === "number" ? toPx(value) : undefined;
}

/** A number without a unit. */
function plainOf(value: PropValue): number | undefined {
  return value.kind === "number" && value.unit === "none"
    ? value.value
    : undefined;
}

/** What kind of class family a property belongs to. */
type Family =
  /**
   * Spacing steps and spacing tokens: `gap-4`, `p-card`. `sizes` adds
   * fractions and container sizes; `negative` allows `-left-4`.
   */
  | { kind: "spacing"; root: string; sizes: boolean; negative: boolean }
  | { kind: "color"; root: string }
  | { kind: "strokeWidth" }
  | { kind: "radius" }
  | { kind: "shadow" }
  | { kind: "opacity" }
  | { kind: "rotation" }
  | { kind: "count"; root: string }
  | { kind: "fontFamily" }
  | { kind: "fontWeight" }
  | { kind: "fontSize" }
  | { kind: "lineHeight" }
  | { kind: "letterSpacing" }
  | { kind: "textStyle" }
  /** Strings with one class each. */
  | { kind: "words"; table: readonly (readonly [string, string])[] }
  | { kind: "bool"; yes: string; no: string }
  | { kind: "objectPosition" }
  /** Not styled with classes. */
  | { kind: "unstyled" };

function spacing(root: string, sizes: boolean, negative: boolean): Family {
  return { kind: "spacing", root, sizes, negative };
}

function words(table: readonly (readonly [string, string])[]): Family {
  return { kind: "words", table };
}

function family(base: string): Family {
  switch (base) {
    case "x":
      return spacing("left", false, true);
    case "y":
      return spacing("top", false, true);
    case "width":
      return spacing("w", true, false);
    case "height":
      return spacing("h", true, false);
    case "minWidth":
      return spacing("min-w", true, false);
    case "maxWidth":
      return spacing("max-w", true, false);
    case "minHeight":
      return spacing("min-h", true, false);
    case "maxHeight":
      return spacing("max-h", true, false);
    case "gap":
      return spacing("gap", false, false);
    case "rowGap":
      return spacing("gap-y", false, false);
    case "columnGap":
      return spacing("gap-x", false, false);
    case "paddingTop":
      return spacing("pt", false, false);
    case "paddingRight":
      return spacing("pr", false, false);
    case "paddingBottom":
      return spacing("pb", false, false);
    case "paddingLeft":
      return spacing("pl", false, false);
    case "widthMode":
      return words([
        ["fill", "w-full"],
        ["hug", "w-fit"],
        ["fixed", ""],
      ]);
    case "heightMode":
      return words([
        ["fill", "h-full"],
        ["hug", "h-fit"],
        ["fixed", ""],
      ]);
    case "rotation":
      return { kind: "rotation" };
    case "position":
      return words([
        ["flow", "relative"],
        ["absolute", "absolute"],
      ]);
    case "layout":
      return words([
        ["none", "block"],
        ["flex", "flex"],
        ["grid", "grid"],
      ]);
    case "direction":
      return words([
        ["row", "flex-row"],
        ["column", "flex-col"],
      ]);
    case "wrap":
      return { kind: "bool", yes: "flex-wrap", no: "flex-nowrap" };
    case "alignItems":
      return words([
        ["start", "items-start"],
        ["center", "items-center"],
        ["end", "items-end"],
        ["stretch", "items-stretch"],
        ["baseline", "items-baseline"],
      ]);
    case "justifyContent":
      return words([
        ["start", "justify-start"],
        ["center", "justify-center"],
        ["end", "justify-end"],
        ["between", "justify-between"],
        ["around", "justify-around"],
        ["evenly", "justify-evenly"],
      ]);
    case "gridColumns":
      return { kind: "count", root: "grid-cols" };
    case "gridRows":
      return { kind: "count", root: "grid-rows" };
    case "clip":
      return { kind: "bool", yes: "overflow-hidden", no: "overflow-visible" };
    case "fill":
      return { kind: "color", root: "bg" };
    case "stroke":
      return { kind: "color", root: "border" };
    case "color":
      return { kind: "color", root: "text" };
    case "strokeWidth":
    case "radius":
    case "opacity":
    case "shadow":
    case "fontFamily":
    case "fontWeight":
    case "fontSize":
    case "lineHeight":
    case "letterSpacing":
    case "textStyle":
    case "objectPosition":
      return { kind: base } as Family;
    case "textAlign":
      return words([
        ["left", "text-left"],
        ["center", "text-center"],
        ["right", "text-right"],
        ["justify", "text-justify"],
      ]);
    case "textWrap":
      return words([
        ["wrap", "text-wrap"],
        ["nowrap", "text-nowrap"],
        ["balance", "text-balance"],
        ["truncate", "truncate"],
      ]);
    case "objectFit":
      return words([
        ["cover", "object-cover"],
        ["contain", "object-contain"],
        ["fill", "object-fill"],
        ["none", "object-none"],
      ]);
    default:
      return { kind: "unstyled" };
  }
}

const OBJECT_POSITIONS: readonly (readonly [string, string])[] = [
  ["center", "object-center"],
  ["top", "object-top"],
  ["bottom", "object-bottom"],
  ["left", "object-left"],
  ["right", "object-right"],
  ["left top", "object-left-top"],
  ["right top", "object-right-top"],
  ["left bottom", "object-left-bottom"],
  ["right bottom", "object-right-bottom"],
];

/** The class for a token binding. */
function tokenClass(theme: Theme, base: string, id: string): ClassMatch {
  const variable = theme.variable(id);
  if (variable === undefined) return unsupported([]);
  const spec = propertySpec(base);
  if (spec === undefined || !spec.tokens.includes(variable.valueType)) {
    return unsupported([]);
  }
  const css = variable.cssName;
  const named = (ns: Namespace, root: string): ClassMatch | undefined => {
    const name = theme.tokenName(ns, id);
    return name === undefined ? undefined : exact(className(root, name));
  };
  const byVar = (root: string, hint: string): ClassMatch =>
    exact(`${root}-(${hint}${css})`);
  const text = (typography: boolean): string | undefined =>
    theme
      .entries("text")
      .find(
        ([, entry]) => entry.token === id && entry.typography === typography,
      )?.[0];
  const f = family(base);
  switch (f.kind) {
    case "spacing":
      return (
        named("spacing", f.root) ??
        (f.sizes ? named("container", f.root) : undefined) ??
        byVar(f.root, "")
      );
    case "color":
      return named("color", f.root) ?? byVar(f.root, "");
    case "strokeWidth":
      return byVar("border", "length:");
    case "radius":
      return named("radius", "rounded") ?? byVar("rounded", "");
    case "shadow":
      return named("shadow", "shadow") ?? byVar("shadow", "");
    case "opacity":
      return byVar("opacity", "");
    case "fontFamily":
      return named("font", "font") ?? byVar("font", "family-name:");
    case "fontWeight":
      return named("fontWeight", "font") ?? byVar("font", "number:");
    case "fontSize": {
      const name = text(false);
      return name === undefined
        ? byVar("text", "length:")
        : exact(className("text", name));
    }
    case "lineHeight":
      return named("leading", "leading") ?? byVar("leading", "");
    case "letterSpacing":
      return named("tracking", "tracking") ?? byVar("tracking", "");
    case "textStyle": {
      const name = text(true);
      return name === undefined
        ? unsupported([])
        : exact(className("text", name));
    }
    default:
      return unsupported([]);
  }
}

/**
 * Spacing-like literals: steps of the spacing scale, `px`, spacing and
 * container tokens, and fractions for sizes.
 */
function spacingClass(
  theme: Theme,
  root: string,
  sizes: boolean,
  negativeOk: boolean,
  n: NumberValue,
): ClassMatch {
  const arbitrary = arbitraryNumber(root, n);
  if (n.unit === "percent") {
    if (!sizes || n.value <= 0) return unsupported([], arbitrary);
    if (near(n.value, 100)) {
      return root === "w" || root === "h"
        ? unsupported([`${root}-full`], arbitrary)
        : exact(`${root}-full`);
    }
    for (let d = 2; d <= 12; d++) {
      for (let k = 1; k < d; k++) {
        if (near((k / d) * 100, n.value)) return exact(`${root}-${k}/${d}`);
      }
    }
    return unsupported([], arbitrary);
  }
  const value = toPx(n);
  if (value === undefined) {
    return unsupported([], n.unit === "em" ? arbitrary : undefined);
  }
  if (value < 0 && !negativeOk) return unsupported([]);
  const sign = value < 0 ? "-" : "";
  const magnitude = Math.abs(value);
  const step = theme.spacingPx();
  const candidates: string[] = [];

  if (near(magnitude, 1)) {
    candidates.push(`${sign}${root}-px`);
  } else {
    const quarters = (magnitude / step) * 4;
    if (near(quarters, roundHalfAway(quarters))) {
      const name = fmtNum(roundHalfAway(quarters) / 4);
      if (theme.entry("spacing", name) === undefined) {
        candidates.push(`${sign}${root}-${name}`);
      }
    }
  }
  if (sign === "") {
    const namespaces: Namespace[] = sizes
      ? ["spacing", "container"]
      : ["spacing"];
    for (const ns of namespaces) {
      for (const [name, , v] of matchable(theme, ns)) {
        const p = pxOf(v);
        if (p !== undefined && near(p, magnitude)) {
          candidates.push(className(root, name));
        }
      }
    }
  }
  const result = found(candidates);
  if (result !== undefined) return result;
  const options: [number, string][] = STEPS.filter(
    (s) => theme.entry("spacing", fmtNum(s)) === undefined,
  ).map((s) => [s * step, `${sign}${root}-${fmtNum(s)}`]);
  return unsupported(nearest(options, magnitude), arbitrary);
}

function colorClass(theme: Theme, root: string, value: PropValue): ClassMatch {
  if (value.kind !== "color") return unsupported([]);
  const normal = normalizeColor(value.value);
  const candidates = matchable(theme, "color")
    .filter(([, , v]) => sameValue(v, value))
    .map(([name]) => className(root, name));
  const name = paletteName(normal);
  if (name !== undefined && theme.entry("color", name) === undefined) {
    candidates.push(className(root, name));
  }
  return (
    found(candidates) ?? unsupported([], `${root}-[${toClassText(normal)}]`)
  );
}

function shadowText(list: Shadow[]): string {
  const length = (v: number) => (near(v, 0) ? "0" : `${fmtNum(v)}px`);
  return list
    .map((s) => {
      const inset = s.inset ? "inset_" : "";
      const color = toClassText(normalizeColor(s.color));
      return `${inset}${length(s.x)}_${length(s.y)}_${length(s.blur)}_${length(s.spread)}_${color}`;
    })
    .join(",");
}

/** The class for one literal or token on a base key. */
function baseClass(theme: Theme, base: string, value: PropValue): ClassMatch {
  if (value.kind === "token") return tokenClass(theme, base, value.variableId);
  const none = unsupported([]);
  const n = value.kind === "number" ? value : undefined;
  const f = family(base);
  switch (f.kind) {
    case "unstyled":
      return { status: "noClass" };
    case "spacing":
      return n === undefined
        ? none
        : spacingClass(theme, f.root, f.sizes, f.negative, n);
    case "color":
      return colorClass(theme, f.root, value);
    case "words": {
      if (value.kind !== "string") return none;
      const text = value.value;
      const row = f.table.find(([word]) => word === text);
      if (row === undefined) return none;
      return row[1] === "" ? { status: "noClass" } : exact(row[1]);
    }
    case "bool":
      return value.kind === "bool" ? exact(value.value ? f.yes : f.no) : none;
    case "objectPosition": {
      if (value.kind !== "string") return none;
      const text = value.value.trim();
      const row = OBJECT_POSITIONS.find(([word]) => word === text);
      if (row !== undefined) return exact(row[1]);
      return text === ""
        ? none
        : unsupported([], `object-[${toClassText(text)}]`);
    }
    case "strokeWidth": {
      if (n === undefined) return none;
      const width = toPx(n);
      if (width === undefined) {
        return unsupported(
          [],
          n.unit === "em" ? arbitraryNumber("border", n) : undefined,
        );
      }
      const name = (w: number) =>
        near(w, 1) ? "border" : `border-${fmtNum(w)}`;
      if (width < 0) return none;
      if (near(width, roundHalfAway(width))) {
        return exact(name(roundHalfAway(width)));
      }
      return unsupported(
        [name(Math.floor(width)), name(Math.ceil(width))],
        arbitraryNumber("border", n),
      );
    }
    case "radius": {
      const arbitrary =
        n !== undefined && (toPx(n) !== undefined || n.unit === "em")
          ? arbitraryNumber("rounded", n)
          : undefined;
      return matchNamed(theme, "radius", "rounded", value, pxOf, arbitrary);
    }
    case "shadow": {
      if (value.kind !== "shadows") return none;
      // A class can only carry a literal color, so a shadow whose color is
      // bound to a variable has no arbitrary class.
      const literal = value.value.every((s) => s.colorToken === undefined);
      const arbitrary =
        literal && value.value.length > 0
          ? `shadow-[${shadowText(value.value)}]`
          : undefined;
      return matchNamed(
        theme,
        "shadow",
        "shadow",
        value,
        () => undefined,
        arbitrary,
      );
    }
    case "opacity": {
      const v = plainOf(value);
      if (v === undefined || v < 0 || v > 1) return none;
      const percent = v * 100;
      if (near(percent, roundHalfAway(percent))) {
        return exact(`opacity-${fmtNum(roundHalfAway(percent))}`);
      }
      return unsupported(
        [
          `opacity-${fmtNum(Math.floor(percent))}`,
          `opacity-${fmtNum(Math.ceil(percent))}`,
        ],
        `opacity-[${fmtNum(v)}]`,
      );
    }
    case "rotation": {
      if (n === undefined || n.unit !== "deg") return none;
      const name = (d: number) =>
        d < 0 ? `-rotate-${fmtNum(-d)}` : `rotate-${fmtNum(d)}`;
      if (near(n.value, roundHalfAway(n.value))) {
        return exact(name(roundHalfAway(n.value)));
      }
      const arbitrary =
        n.value < 0
          ? `-rotate-[${fmtNum(-n.value)}deg]`
          : `rotate-[${fmtNum(n.value)}deg]`;
      return unsupported(
        [name(Math.floor(n.value)), name(Math.ceil(n.value))],
        arbitrary,
      );
    }
    case "count": {
      const v = plainOf(value);
      return v !== undefined && v >= 1 && near(v, roundHalfAway(v))
        ? exact(`${f.root}-${fmtNum(roundHalfAway(v))}`)
        : none;
    }
    case "fontFamily": {
      if (value.kind !== "string") return none;
      const text = value.value.trim();
      const arbitrary = text === "" ? undefined : `font-[${toClassText(text)}]`;
      return matchNamed(
        theme,
        "font",
        "font",
        value,
        () => undefined,
        arbitrary,
      );
    }
    case "fontWeight": {
      const v = plainOf(value);
      if (v === undefined) return none;
      return matchNamed(
        theme,
        "fontWeight",
        "font",
        value,
        plainOf,
        `font-[${fmtNum(v)}]`,
      );
    }
    case "fontSize": {
      if (n === undefined) return none;
      const arbitrary =
        toPx(n) !== undefined || n.unit === "em" || n.unit === "percent"
          ? arbitraryNumber("text", n)
          : undefined;
      return matchNamed(theme, "text", "text", value, pxOf, arbitrary);
    }
    case "lineHeight": {
      if (n === undefined) return none;
      switch (n.unit) {
        case "none":
          return matchNamed(
            theme,
            "leading",
            "leading",
            value,
            plainOf,
            arbitraryNumber("leading", n),
          );
        case "px":
        case "rem": {
          const named = found(
            matchable(theme, "leading")
              .filter(([, , v]) => sameValue(v, value))
              .map(([name]) => className("leading", name)),
          );
          const spaced = spacingClass(theme, "leading", false, false, n);
          if (named?.status === "exact" && spaced.status === "exact") {
            return found([named.class, spaced.class]) ?? { status: "noClass" };
          }
          return named ?? spaced;
        }
        case "em":
          return unsupported([], arbitraryNumber("leading", n));
        default:
          return none;
      }
    }
    case "letterSpacing": {
      if (n === undefined) return none;
      const unit = n.unit;
      const measure = (v: PropValue) =>
        v.kind === "number" && v.unit === unit ? v.value : undefined;
      const arbitrary =
        unit === "em" || unit === "px" || unit === "rem"
          ? arbitraryNumber("tracking", n)
          : undefined;
      return matchNamed(
        theme,
        "tracking",
        "tracking",
        value,
        measure,
        arbitrary,
      );
    }
    case "textStyle":
      return none;
  }
}

/** Adds a breakpoint prefix to every class in a result. */
function withPrefix(
  result: ClassMatch,
  breakpoint: string | undefined,
): ClassMatch {
  if (breakpoint === undefined) return result;
  const add = (c: string) => `${breakpoint}:${c}`;
  switch (result.status) {
    case "exact":
      return exact(add(result.class));
    case "ambiguous":
      return { status: "ambiguous", candidates: result.candidates.map(add) };
    case "unsupported":
      return unsupported(
        result.nearest.map(add),
        result.arbitrary === undefined ? undefined : add(result.arbitrary),
      );
    case "noClass":
      return result;
  }
}

/** Whether `classToProps` reads a class, and the pairs it sets. */
function tryClassToProps(
  c: string,
  theme: Theme,
): [string, PropValue][] | undefined {
  try {
    return classToProps(c, theme);
  } catch {
    return undefined;
  }
}

/**
 * The class for one property. `original` is the class the node had for this
 * property, kept when it still sets exactly this value.
 */
export function propToClass(
  key: string,
  value: PropValue,
  theme: Theme,
  original?: string,
): ClassMatch {
  if (original !== undefined) {
    const set = tryClassToProps(original, theme);
    const only = set?.length === 1 ? set[0] : undefined;
    if (only !== undefined && only[0] === key && sameValue(only[1], value)) {
      return exact(original);
    }
  }
  if (propKeySpec(key) === undefined) return unsupported([]);
  return withPrefix(
    baseClass(theme, propKeyBase(key), value),
    propKeyBreakpoint(key),
  );
}

/**
 * Where a key sorts: registry order, then the base key before breakpoints
 * from small to large.
 */
function keyOrder(key: string): [number, number] {
  const base = propKeyBase(key);
  const position = PROPERTIES.findIndex((spec) => spec.key === base);
  const index = position === -1 ? Number.MAX_SAFE_INTEGER : position;
  const breakpoint = propKeyBreakpoint(key);
  let bp = 0;
  if (breakpoint !== undefined) {
    const i = BREAKPOINTS.findIndex(([name]) => name === breakpoint);
    bp = i === -1 ? Number.MAX_SAFE_INTEGER : i + 1;
  }
  return [index, bp];
}

/** One planned class: the key it stands for and the class. */
interface Planned {
  key: string;
  class: string;
  /** Whether the class was kept from the original class string. */
  kept: boolean;
}

const PADDING = ["paddingTop", "paddingRight", "paddingBottom", "paddingLeft"];
const PADDING_ROOTS = ["pt", "pr", "pb", "pl"];

/** The value part of a computed padding class (`2` in `md:pt-2`). */
function paddingSuffix(
  c: string,
  bp: string | undefined,
  root: string,
): string | undefined {
  let rest = c;
  if (bp !== undefined) {
    if (!rest.startsWith(`${bp}:`)) return undefined;
    rest = rest.slice(bp.length + 1);
  }
  if (!rest.startsWith(`${root}-`)) return undefined;
  return rest.slice(root.length + 1);
}

/** Joins `pt`/`pr`/`pb`/`pl` with equal values into `p`, `px` and `py`. */
function compressPadding(plan: Planned[]): void {
  const breakpoints: (string | undefined)[] = [
    undefined,
    ...BREAKPOINTS.map(([name]) => name),
  ];
  for (const bp of breakpoints) {
    const prefix = bp === undefined ? "" : `${bp}:`;
    const index: (number | undefined)[] = [];
    const suffix: (string | undefined)[] = [];
    for (let side = 0; side < PADDING.length; side++) {
      const key = `${prefix}${PADDING[side]}`;
      const i = plan.findIndex((p) => p.key === key && !p.kept);
      const planned = plan[i];
      const s =
        planned === undefined
          ? undefined
          : paddingSuffix(planned.class, bp, PADDING_ROOTS[side] as string);
      index[side] = s === undefined ? undefined : i;
      suffix[side] = s;
    }
    const remove: number[] = [];
    const first = suffix[0];
    const allSame =
      first !== undefined &&
      suffix.every((s) => s !== undefined && s === first);
    if (allSame) {
      const at = index[0] as number;
      (plan[at] as Planned).class = `${prefix}p-${first}`;
      for (const i of index.slice(1)) if (i !== undefined) remove.push(i);
    } else {
      for (const [a, b, root] of [
        [1, 3, "px"],
        [0, 2, "py"],
      ] as const) {
        const ia = index[a];
        const ib = index[b];
        const sa = suffix[a];
        if (ia !== undefined && ib !== undefined && sa !== undefined) {
          if (suffix[b] === sa) {
            (plan[ia] as Planned).class = `${prefix}${root}-${sa}`;
            remove.push(ib);
          }
        }
      }
    }
    remove.sort((x, y) => x - y);
    for (const i of remove.reverse()) plan.splice(i, 1);
  }
}

/**
 * Writes a node's properties as one static class string. `original` is the
 * class string the node had; its classes are kept wherever they still set
 * exactly the node's values, so a choice the author made between equal
 * classes survives.
 */
export function propsToClasses(
  props: PropMap,
  theme: Theme,
  original?: string,
): ClassesResult {
  const has = (key: string) => Object.hasOwn(props, key);
  // Original classes whose every property still matches.
  const kept: [string, string[]][] = [];
  for (const c of splitWords(original ?? "")) {
    const set = tryClassToProps(c, theme);
    if (set === undefined) continue;
    const matches =
      set.length > 0 &&
      set.every(([k, v]) => has(k) && sameValue(props[k] as PropValue, v));
    if (matches) kept.push([c, set.map(([k]) => k)]);
  }

  const keys = Object.keys(props).sort(byCodeUnit);
  const orders = new Map(keys.map((key) => [key, keyOrder(key)]));
  keys.sort((a, b) => {
    const [ia, ba] = orders.get(a) as [number, number];
    const [ib, bb] = orders.get(b) as [number, number];
    return ia - ib || ba - bb;
  });

  const plan: Planned[] = [];
  let unresolved: Unresolved[] = [];
  for (const key of keys) {
    const value = props[key] as PropValue;
    const keeping = kept.findLast(([, ks]) => ks.includes(key));
    if (keeping !== undefined) {
      plan.push({ key, class: keeping[0], kept: true });
      continue;
    }
    const result = propToClass(key, value, theme);
    let c: string | undefined;
    switch (result.status) {
      case "exact":
        c = result.class;
        break;
      case "ambiguous":
        c = result.candidates[0];
        break;
      case "unsupported":
        c = result.arbitrary;
        break;
      case "noClass":
        break;
    }
    if (result.status === "ambiguous" || result.status === "unsupported") {
      unresolved.push({ key, result });
    }
    if (c !== undefined) plan.push({ key, class: c, kept: false });
  }

  compressPadding(plan);

  // Drop a class whose property an earlier class already sets to the same
  // value, such as the line height `text-sm` brings with it.
  const setSoFar: PropMap = {};
  const classes: string[] = [];
  for (const planned of plan) {
    if (classes.includes(planned.class)) continue;
    const have = Object.hasOwn(setSoFar, planned.key)
      ? setSoFar[planned.key]
      : undefined;
    if (
      !planned.kept &&
      have !== undefined &&
      sameValue(have, props[planned.key] as PropValue)
    ) {
      unresolved = unresolved.filter((u) => u.key !== planned.key);
      continue;
    }
    for (const [k, v] of tryClassToProps(planned.class, theme) ?? []) {
      setSoFar[k] = v;
    }
    classes.push(planned.class);
  }

  return { classes: classes.join(" "), unresolved };
}

function splitWords(text: string): string[] {
  return text.split(/\s+/).filter((part) => part !== "");
}
