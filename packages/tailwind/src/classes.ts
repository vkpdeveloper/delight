// Classes to properties. Mirrors crates/tailwind/src/classes.rs.
//
// `classToProps` reads one class, `classesToProps` a whole class string, and
// `applyClass` writes one class into a node's properties at the breakpoint
// being edited. `classify` says what kind of class it is for lint, without
// failing.

import {
  type ErrorCode,
  type PropValue,
  propKeySpec,
  type VariableType,
} from "@delight/protocol";
import { isBreakpoint, isStateVariant, splitClass } from "./syntax";
import type { Theme } from "./theme";
import { mapUtility, type Refusal } from "./utilities";

/** A node's properties, by key. */
export type PropMap = Record<string, PropValue>;

/** What kind of class a class is, for lint. */
export type ClassKind = "known" | "arbitrary" | "rawColor" | "unknown";

/** What `classify` reports about one class. */
export interface ClassInfo {
  class: string;
  kind: ClassKind;
  /** The breakpoint variant, if the class has exactly one. */
  breakpoint?: string;
  /** Variants other than breakpoints, such as `hover`. */
  variants: string[];
  /** The property keys the class sets, with the breakpoint prefix. */
  properties: string[];
}

/** A failure reading a class, with the protocol error code it carries. */
export class TailwindError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode, message: string) {
    super(message);
    this.name = "TailwindError";
    this.code = code;
  }
}

function unknownClass(message: string): TailwindError {
  return new TailwindError("unknown_class", message);
}

/**
 * Says what kind of class `className` is and which properties it touches.
 * Never fails: a class this theme cannot read is `unknown`.
 */
export function classify(className: string, theme: Theme): ClassInfo {
  const info: ClassInfo = {
    class: className,
    kind: "unknown",
    variants: [],
    properties: [],
  };
  const syntax = splitClass(className);
  if (syntax === undefined) return info;
  const breakpoints: string[] = [];
  for (const variant of syntax.variants) {
    if (isBreakpoint(variant)) breakpoints.push(variant);
    else info.variants.push(variant);
  }
  if (info.variants.some((v) => !isStateVariant(v))) return info;
  if (breakpoints.length === 1) info.breakpoint = breakpoints[0];
  const mapped = mapUtility(theme, syntax.utility, syntax.negative);
  info.kind = mapped.kind;
  const prefix = info.breakpoint === undefined ? "" : `${info.breakpoint}:`;
  info.properties = mapped.keys.map((key) => `${prefix}${key}`);
  return info;
}

/** Classifies every class in a class string. */
export function classifyAll(classes: string, theme: Theme): ClassInfo[] {
  return splitWhitespace(classes).map((c) => classify(c, theme));
}

/** Splits a class string at whitespace, dropping empty parts. */
export function splitWhitespace(text: string): string[] {
  return text.split(/\s+/).filter((part) => part !== "");
}

/** The Rust name of a variable type, for messages. */
function typeName(type: VariableType): string {
  return type.charAt(0).toUpperCase() + type.slice(1);
}

/** The error for a class that maps to no property. */
function refused(className: string, refusal: Refusal): TailwindError {
  switch (refusal.kind) {
    case "unknown":
      return unknownClass(
        `\`${className}\` is not a class this project's theme defines`,
      );
    case "noProperty":
      return unknownClass(
        `\`${className}\` is a Tailwind class, but no layer property holds it`,
      );
    case "unsupported":
      return unknownClass(`\`${className}\`: ${refusal.reason}`);
  }
}

/**
 * The properties one class sets, with breakpoint prefixes on the keys.
 *
 * Throws a `TailwindError` with `unknown_class` for a class the theme cannot
 * read, a class that sets no layer property (`mt-4`), a state variant
 * (`hover:`), the `!` modifier or more than one breakpoint; with
 * `unknown_property` for a breakpoint on a property that is not responsive
 * (`md:rotate-45`); and with `type_mismatch` for a variable of the wrong
 * type (`gap-(--primary)`).
 */
export function classToProps(
  className: string,
  theme: Theme,
): [string, PropValue][] {
  const syntax = splitClass(className);
  if (syntax === undefined) {
    throw unknownClass(`\`${className}\` is not a Tailwind class`);
  }
  if (syntax.important) {
    throw unknownClass(
      `\`${className}\` uses \`!\`, which a layer property cannot hold; drop the \`!\``,
    );
  }
  let breakpoint: string | undefined;
  for (const variant of syntax.variants) {
    if (isBreakpoint(variant)) {
      if (breakpoint !== undefined) {
        throw unknownClass(
          `\`${className}\` has more than one breakpoint; use one, such as \`md:\``,
        );
      }
      breakpoint = variant;
    } else if (isStateVariant(variant)) {
      throw unknownClass(
        `\`${className}\` applies only on \`${variant}:\`, and layer properties have no states; use a component variant instead`,
      );
    } else {
      throw unknownClass(
        `\`${className}\` has the variant \`${variant}:\`, which is not a Tailwind variant`,
      );
    }
  }

  const { props } = mapUtility(theme, syntax.utility, syntax.negative);
  if (!props.ok) throw refused(className, props.refusal);

  const out: [string, PropValue][] = [];
  for (const [base, value] of props.value) {
    const key = breakpoint === undefined ? base : `${breakpoint}:${base}`;
    const spec = propKeySpec(key);
    if (spec === undefined) {
      throw new TailwindError(
        "unknown_property",
        `\`${className}\` sets \`${base}\`, which does not change by breakpoint`,
      );
    }
    if (value.kind === "token") {
      const variable = theme.variable(value.variableId);
      if (variable === undefined) {
        throw unknownClass(
          `\`${className}\` names a variable the project does not have`,
        );
      }
      if (!spec.tokens.includes(variable.valueType)) {
        const takes = spec.tokens.map(typeName).join(", ");
        throw new TailwindError(
          "type_mismatch",
          `\`${className}\` binds \`${variable.cssName}\`, a ${typeName(variable.valueType)} variable, to \`${base}\`, which takes [${takes}]`,
        );
      }
    }
    out.push([key, value]);
  }
  return out;
}

/**
 * The properties a class string sets. When two classes set the same key,
 * the later one wins.
 */
export function classesToProps(classes: string, theme: Theme): PropMap {
  const props: PropMap = {};
  for (const c of splitWhitespace(classes)) {
    for (const [key, value] of classToProps(c, theme)) props[key] = value;
  }
  return props;
}

/**
 * Writes one class into `props` while `breakpoint` is being edited, and
 * returns the keys it set. `applyClass(props, "gap-6", "md", theme)` sets
 * `md:gap` and leaves `gap` alone. A class with its own breakpoint must
 * match the one being edited. `null` or `undefined` means the default
 * breakpoint.
 */
export function applyClass(
  props: PropMap,
  className: string,
  editing: string | null | undefined,
  theme: Theme,
): string[] {
  const breakpoint = editing ?? undefined;
  const own = splitClass(className)?.variants.find((v) => isBreakpoint(v));
  let target: string;
  if (own !== undefined) {
    if (breakpoint !== undefined && own !== breakpoint) {
      throw unknownClass(
        `\`${className}\` is for \`${own}\`, but \`${breakpoint}\` is being edited`,
      );
    }
    target = className;
  } else if (breakpoint === undefined) {
    target = className;
  } else {
    if (!isBreakpoint(breakpoint)) {
      throw new TailwindError(
        "invalid_request",
        `\`${breakpoint}\` is not a breakpoint`,
      );
    }
    target = `${breakpoint}:${className}`;
  }
  const set = classToProps(target, theme);
  for (const [key, value] of set) props[key] = value;
  return set.map(([key]) => key);
}
