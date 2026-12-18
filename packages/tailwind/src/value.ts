// Small helpers for numbers, lengths and colors shared by both directions of
// the mapping. Mirrors crates/tailwind/src/value.rs.

import type { NumberValue, PropValue, Unit } from "@delight/protocol";

/** Pixels per `rem`. Delight renders at the browser default. */
export const ROOT_FONT_PX = 16;

/** Whether two numbers are equal, ignoring floating point noise. */
export function near(a: number, b: number): boolean {
  return Math.abs(a - b) < 1e-6;
}

/** A length in pixels, for `px` and `rem` values. */
export function toPx(number: NumberValue): number | undefined {
  if (number.unit === "px") return number.value;
  if (number.unit === "rem") return number.value * ROOT_FONT_PX;
  return undefined;
}

export function number(value: number, unit: Unit): PropValue {
  return { kind: "number", value, unit };
}

export function px(value: number): PropValue {
  return number(value, "px");
}

export function plain(value: number): PropValue {
  return number(value, "none");
}

export function color(value: string): PropValue {
  return { kind: "color", value };
}

/**
 * Prints a number as both languages do: whole numbers without a fraction,
 * others in their shortest form.
 */
export function fmtNum(value: number): string {
  if (Number.isInteger(value) && Math.abs(value) < 1e15) {
    return value === 0 ? "0" : String(value);
  }
  return String(value);
}

/** The CSS suffix of a unit. */
export function unitSuffix(unit: Unit): string {
  switch (unit) {
    case "none":
      return "";
    case "percent":
      return "%";
    default:
      return unit;
  }
}

/** A number as CSS writes it, such as `18px` or `1.5`. */
export function fmtLength(number: NumberValue): string {
  return `${fmtNum(number.value)}${unitSuffix(number.unit)}`;
}

const DIGITS = /^[0-9]*$/;

/**
 * Parses a plain decimal number: digits with an optional fraction and an
 * optional leading minus sign.
 */
export function parseNumber(text: string): number | undefined {
  const digits = text.startsWith("-") ? text.slice(1) : text;
  const dot = digits.indexOf(".");
  const whole = dot === -1 ? digits : digits.slice(0, dot);
  const fraction = dot === -1 ? undefined : digits.slice(dot + 1);
  const valid =
    fraction === undefined
      ? whole !== "" && DIGITS.test(whole)
      : fraction !== "" && DIGITS.test(whole) && DIGITS.test(fraction);
  return valid ? Number(text) : undefined;
}

const UNITS: readonly (readonly [string, Unit])[] = [
  ["px", "px"],
  ["rem", "rem"],
  ["em", "em"],
  ["%", "percent"],
  ["deg", "deg"],
  ["ms", "ms"],
];

/**
 * Parses a CSS number with an optional unit, such as `18px`, `1.5rem`,
 * `37%`, `45deg` or `1.4`.
 */
export function parseLength(text: string): NumberValue | undefined {
  for (const [suffix, unit] of UNITS) {
    if (text.endsWith(suffix)) {
      const value = parseNumber(text.slice(0, text.length - suffix.length));
      if (value !== undefined) return { value, unit };
    }
  }
  const value = parseNumber(text);
  return value === undefined ? undefined : { value, unit: "none" };
}

/**
 * Parses a color literal Delight stores (`#rgb`, `#rgba`, `#rrggbb`,
 * `#rrggbbaa` or `oklch(...)`) into its normal form: lowercase hex with six
 * or eight digits, or `oklch(L C H)` / `oklch(L C H / A)` with single
 * spaces.
 */
export function parseColor(input: string): string | undefined {
  const text = input.trim();
  if (text.startsWith("#")) {
    const hex = text.slice(1).toLowerCase();
    if (!/^[0-9a-f]*$/.test(hex)) return undefined;
    if (hex.length === 3 || hex.length === 4) {
      return `#${[...hex].map((c) => c + c).join("")}`;
    }
    if (hex.length === 6 || hex.length === 8) return `#${hex}`;
    return undefined;
  }
  const lower = text.toLowerCase();
  if (!lower.startsWith("oklch(") || !lower.endsWith(")")) return undefined;
  const args = lower.slice("oklch(".length, -1).replaceAll("/", " / ");
  const parts = args.split(/\s+/).filter((part) => part !== "");
  const lengths = (list: string[]) =>
    list.every((part) => parseLength(part) !== undefined);
  const valid =
    (parts.length === 3 && lengths(parts)) ||
    (parts.length === 5 &&
      parts[3] === "/" &&
      lengths([parts[0], parts[1], parts[2], parts[4]] as string[]));
  return valid ? `oklch(${parts.join(" ")})` : undefined;
}

/**
 * The normal form of a stored color, or the color lowercased when it is not
 * one Delight understands.
 */
export function normalizeColor(text: string): string {
  return parseColor(text) ?? text.trim().toLowerCase();
}

/** Applies an opacity (0 to 1) to a normalized color. */
export function withAlpha(color: string, alpha: number): string {
  if (near(alpha, 1)) return color;
  if (color.startsWith("#")) {
    const hex = color.slice(1);
    let rgb = hex;
    let existing = 255;
    if (hex.length === 8) {
      rgb = hex.slice(0, 6);
      const parsed = Number.parseInt(hex.slice(6), 16);
      existing = Number.isNaN(parsed) ? 255 : parsed;
    }
    const channel = Math.min(255, Math.max(0, roundHalfAway(existing * alpha)));
    return `#${rgb}${channel.toString(16).padStart(2, "0")}`;
  }
  if (color.startsWith("oklch(") && color.endsWith(")")) {
    const args = color.slice("oklch(".length, -1);
    const slash = args.indexOf(" / ");
    if (slash === -1) return `oklch(${args} / ${fmtNum(alpha)})`;
    const lch = args.slice(0, slash);
    const parsed = parseLength(args.slice(slash + 3));
    let existing = 1;
    if (parsed !== undefined) {
      existing = parsed.unit === "percent" ? parsed.value / 100 : parsed.value;
    }
    return `oklch(${lch} / ${fmtNum(existing * alpha)})`;
  }
  return color;
}

/** Rounds half away from zero, as Rust's `f64::round` does. */
export function roundHalfAway(value: number): number {
  return Math.sign(value) * Math.round(Math.abs(value));
}

/** Turns spaces into underscores for an arbitrary value in a class name. */
export function toClassText(text: string): string {
  return text.replaceAll(" ", "_");
}
