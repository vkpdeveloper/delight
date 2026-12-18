// Reading, comparing, parsing and naming property values.

import type { NumberValue, PropValue, Shadow, Unit } from "@delight/protocol";
import { evaluateArithmetic } from "@/lib/arithmetic";

/** Structural equality for plain JSON values. */
export function valuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== "object" || typeof b !== "object") return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return (
      a.length === b.length && a.every((item, i) => valuesEqual(item, b[i]))
    );
  }
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left).filter((key) => left[key] !== undefined);
  const otherKeys = Object.keys(right).filter(
    (key) => right[key] !== undefined,
  );
  if (keys.length !== otherKeys.length) return false;
  return keys.every((key) => valuesEqual(left[key], right[key]));
}

const UNIT_SUFFIX: Record<Unit, string> = {
  none: "",
  px: "",
  rem: "rem",
  em: "em",
  percent: "%",
  deg: "°",
  ms: "ms",
};

const SUFFIX_UNIT: Record<string, Unit> = {
  px: "px",
  rem: "rem",
  em: "em",
  "%": "percent",
  deg: "deg",
  "°": "deg",
  ms: "ms",
};

/** Longest first, so `rem` is read before `em`. */
const UNIT_SUFFIXES = ["rem", "px", "em", "%", "deg", "°", "ms"] as const;

/** Shows a number without float noise: 0.30000000000000004 reads 0.3. */
export function formatNumber(value: number): string {
  return String(Number(value.toFixed(4)));
}

/** A number value as typed in a field: `16`, `50%`, `1.5rem`, `45°`. */
export function formatNumberValue(value: NumberValue): string {
  return `${formatNumber(value.value)}${UNIT_SUFFIX[value.unit]}`;
}

/**
 * Reads what someone typed into a number field. A bare number keeps the
 * field's unit; a suffix picks another one. Arithmetic works too, as in
 * Figma: `12*2` is 24 and `100/3` is 33.3333. Anything else is not a number.
 */
export function parseNumberInput(
  text: string,
  fallbackUnit: Unit,
): NumberValue | undefined {
  const result = evaluateArithmetic(text, UNIT_SUFFIXES);
  if (result === undefined) return undefined;
  const unit =
    result.unit === undefined
      ? fallbackUnit
      : (SUFFIX_UNIT[result.unit] ?? fallbackUnit);
  return { value: Number(result.value.toFixed(4)), unit };
}

/** The unit a bare number gets for each numeric property. */
export function defaultUnit(base: string): Unit {
  switch (base) {
    case "opacity":
    case "fontWeight":
    case "lineHeight":
    case "gridColumns":
    case "gridRows":
      return "none";
    case "rotation":
      return "deg";
    default:
      return "px";
  }
}

const HEX = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6}|[0-9a-fA-F]{8})$/;
const OKLCH =
  /^oklch\(\s*[\d.]+%?\s+[\d.]+\s+[\d.]+(?:\s*\/\s*[\d.]+%?)?\s*\)$/;

/**
 * Reads a color typed into a field. Accepts `#rgb`, `#rrggbb`, `#rrggbbaa`
 * and `oklch(L C H / A)`; three-digit hex is widened to six.
 */
export function parseColorInput(text: string): string | undefined {
  const value = text.trim();
  if (HEX.test(value)) {
    const hex = value.slice(1).toLowerCase();
    if (hex.length === 3) {
      return `#${[...hex].map((digit) => digit + digit).join("")}`;
    }
    return `#${hex}`;
  }
  if (OKLCH.test(value)) return value;
  return undefined;
}

export function formatShadow(shadow: Shadow): string {
  const inset = shadow.inset ? "inset " : "";
  return `${inset}${formatNumber(shadow.x)} ${formatNumber(shadow.y)} ${formatNumber(shadow.blur)} ${formatNumber(shadow.spread)} ${shadow.color}`;
}

/** A short text for any literal property value. */
export function formatPropValue(value: PropValue): string {
  switch (value.kind) {
    case "number":
      return formatNumberValue(value);
    case "string":
    case "color":
      return value.value;
    case "bool":
      return value.value ? "On" : "Off";
    case "shadows":
      return value.value.length === 0
        ? "None"
        : value.value.map(formatShadow).join(", ");
    case "token":
      return value.variableId;
  }
}

/** Names people read for each property key, in the inspector. */
export const PROPERTY_LABELS: Record<string, string> = {
  x: "X",
  y: "Y",
  width: "Width",
  height: "Height",
  minWidth: "Min width",
  maxWidth: "Max width",
  minHeight: "Min height",
  maxHeight: "Max height",
  widthMode: "Width sizing",
  heightMode: "Height sizing",
  rotation: "Rotation",
  position: "Position",
  layout: "Layout",
  direction: "Direction",
  wrap: "Wrap",
  gap: "Gap",
  rowGap: "Row gap",
  columnGap: "Column gap",
  paddingTop: "Top padding",
  paddingRight: "Right padding",
  paddingBottom: "Bottom padding",
  paddingLeft: "Left padding",
  alignItems: "Align items",
  justifyContent: "Justify content",
  gridColumns: "Columns",
  gridRows: "Rows",
  clip: "Clip content",
  fill: "Fill",
  stroke: "Border color",
  strokeWidth: "Border width",
  radius: "Radius",
  opacity: "Opacity",
  shadow: "Shadow",
  content: "Text",
  color: "Text color",
  fontFamily: "Font family",
  fontWeight: "Weight",
  fontSize: "Size",
  lineHeight: "Line height",
  letterSpacing: "Letter spacing",
  textAlign: "Alignment",
  textWrap: "Wrapping",
  textStyle: "Type style",
  assetId: "Image",
  objectFit: "Fit",
  objectPosition: "Crop focus",
  shapeType: "Shape",
  tag: "Element",
  ariaLabel: "Accessible name",
  alt: "Alt text",
};

export function propertyLabel(base: string): string {
  return PROPERTY_LABELS[base] ?? base;
}

/** Names for the allowed values of string properties. */
export const OPTION_LABELS: Record<string, Record<string, string>> = {
  widthMode: { fixed: "Fixed", hug: "Fit content", fill: "Fill" },
  heightMode: { fixed: "Fixed", hug: "Fit content", fill: "Fill" },
  position: { flow: "In flow", absolute: "Absolute" },
  layout: { none: "None", flex: "Flex", grid: "Grid" },
  direction: { row: "Row", column: "Column" },
  alignItems: {
    start: "Start",
    center: "Center",
    end: "End",
    stretch: "Stretch",
    baseline: "Baseline",
  },
  justifyContent: {
    start: "Start",
    center: "Center",
    end: "End",
    between: "Space between",
    around: "Space around",
    evenly: "Space evenly",
  },
  textAlign: {
    left: "Left",
    center: "Center",
    right: "Right",
    justify: "Justify",
  },
  textWrap: {
    wrap: "Wrap",
    nowrap: "No wrap",
    balance: "Balance",
    truncate: "Truncate",
  },
  objectFit: {
    cover: "Cover",
    contain: "Contain",
    fill: "Stretch",
    none: "None",
  },
  shapeType: { rectangle: "Rectangle", ellipse: "Ellipse", line: "Line" },
};

export function optionLabel(base: string, value: string): string {
  return OPTION_LABELS[base]?.[value] ?? value;
}

/** Cuts a label to the 80 characters a write allows. */
export function clampLabel(label: string): string {
  return label.length <= 80 ? label : `${label.slice(0, 79)}…`;
}
