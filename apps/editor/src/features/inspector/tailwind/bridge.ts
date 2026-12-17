// The Tailwind view's contract. The real mapping comes from `@delight/tailwind`
// (W1-05) and validates against the project's theme; until it merges the
// inspector uses the local stand-in in `stand-in.ts`, which answers for the
// default 4 px spacing scale only.

import type { Library, PropValue } from "@delight/protocol";
import { valuesEqual } from "../model/values";

export interface TailwindContext {
  library: Library;
}

/** A class that could not be read, and why. Nothing applies while any remain. */
export interface TailwindProblem {
  className: string;
  message: string;
}

export interface TailwindParse {
  /** Properties by base key (no breakpoint prefix). */
  props: Record<string, PropValue>;
  problems: TailwindProblem[];
}

export interface TailwindBridge {
  /** Classes for properties, written without a breakpoint prefix. */
  toClasses(
    props: Readonly<Record<string, PropValue>>,
    context: TailwindContext,
  ): string;
  /**
   * Reads classes written without a breakpoint prefix. A value the theme
   * cannot express exactly, a class that matches several tokens, or an
   * unknown class is a problem and is never rounded or guessed.
   */
  fromClasses(classes: string, context: TailwindContext): TailwindParse;
}

/** What editing the class text changes, by base key. */
export interface ClassEdit {
  set: Record<string, PropValue>;
  unset: string[];
  problems: TailwindProblem[];
}

/**
 * Compares the classes as shown with the classes as edited, so only what the
 * person changed is written. Properties the classes do not express (canvas
 * position, a width hidden behind `w-full`) are left alone.
 */
export function classEdit(
  bridge: TailwindBridge,
  current: Readonly<Record<string, PropValue>>,
  text: string,
  context: TailwindContext,
): ClassEdit {
  const after = bridge.fromClasses(text, context);
  if (after.problems.length > 0) {
    return { set: {}, unset: [], problems: after.problems };
  }
  const before = bridge.fromClasses(
    bridge.toClasses(current, context),
    context,
  ).props;
  const set: Record<string, PropValue> = {};
  for (const [key, value] of Object.entries(after.props)) {
    if (valuesEqual(before[key], value)) continue;
    if (valuesEqual(current[key], value)) continue;
    set[key] = value;
  }
  const unset = Object.keys(before).filter(
    (key) => !(key in after.props) && current[key] !== undefined,
  );
  return { set, unset, problems: [] };
}
