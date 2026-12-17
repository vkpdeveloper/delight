// Token bindings: which variables a property accepts, what a binding
// resolves to in each mode, and the chain from the bound token down to its
// literal (`button.primary.fill` → `action.primary` → `indigo.600`).

import {
  type Artboard,
  type Library,
  type Mode,
  type ModeId,
  propertySpec,
  type Variable,
  type VariableId,
  type VariableTier,
  type VariableValue,
} from "@delight/protocol";
import { formatNumberValue, formatShadow } from "./values";

/** A variable value that is a literal, not an alias. */
export type LiteralValue = Exclude<VariableValue, { kind: "alias" }>;

export function findVariable(
  library: Library,
  id: VariableId,
): Variable | undefined {
  return library.variables.find((variable) => variable.id === id);
}

/** The mode an artboard shows a variable in. */
export function modeFor(
  library: Library,
  artboard: Artboard | undefined,
  variable: Variable,
): ModeId | undefined {
  const collection = library.collections.find(
    (entry) => entry.id === variable.collectionId,
  );
  if (collection === undefined) return undefined;
  return artboard?.modes[collection.id] ?? collection.defaultModeId;
}

export interface Resolution {
  /** The bound variable first, then each alias it follows. */
  chain: Variable[];
  value?: LiteralValue;
  /** Why there is no value: a missing variable or mode, or an alias loop. */
  problem?: "missing" | "cycle";
}

/**
 * Follows a binding to its literal. `mode` picks the mode for variables in
 * the bound variable's own collection; other collections use the artboard's
 * choice or their default.
 */
export function resolveVariable(
  library: Library,
  id: VariableId,
  artboard: Artboard | undefined,
  mode?: ModeId,
): Resolution {
  const chain: Variable[] = [];
  const seen = new Set<VariableId>();
  let current = id;
  // An alias chain visits each variable at most once.
  for (let step = 0; step <= library.variables.length; step += 1) {
    if (seen.has(current)) return { chain, problem: "cycle" };
    seen.add(current);
    const variable = findVariable(library, current);
    if (variable === undefined) return { chain, problem: "missing" };
    chain.push(variable);
    const sameCollection = variable.collectionId === chain[0]?.collectionId;
    const modeId =
      mode !== undefined && sameCollection
        ? mode
        : modeFor(library, artboard, variable);
    const value = modeId === undefined ? undefined : variable.values[modeId];
    if (value === undefined) return { chain, problem: "missing" };
    if (value.kind !== "alias") return { chain, value };
    current = value.variableId;
  }
  return { chain, problem: "cycle" };
}

/** A variable's resolved value in one mode of its collection. */
export interface ModeValue {
  mode: Mode;
  resolution: Resolution;
  /** The mode the artboard shows. */
  current: boolean;
}

/** The binding resolved in every mode of the variable's collection. */
export function valuesByMode(
  library: Library,
  variable: Variable,
  artboard: Artboard | undefined,
): ModeValue[] {
  const collection = library.collections.find(
    (entry) => entry.id === variable.collectionId,
  );
  if (collection === undefined) return [];
  const current = modeFor(library, artboard, variable);
  return collection.modes.map((mode) => ({
    mode,
    resolution: resolveVariable(library, variable.id, artboard, mode.id),
    current: mode.id === current,
  }));
}

/** A literal variable value as text. */
export function formatLiteral(value: LiteralValue): string {
  switch (value.kind) {
    case "color":
    case "string":
    case "fontFamily":
      return value.value;
    case "dimension":
    case "number":
    case "fontWeight":
      return formatNumberValue(value);
    case "boolean":
      return value.value ? "true" : "false";
    case "typography":
      return "Type style";
    case "shadow":
      return value.value.map(formatShadow).join(", ");
  }
}

const TIER_ORDER: Record<VariableTier, number> = {
  semantic: 0,
  component: 1,
  primitive: 2,
};

/**
 * Variables a property may bind to, semantic tokens first, then component
 * and primitive ones, each by name.
 */
export function compatibleVariables(
  library: Library,
  base: string,
): Variable[] {
  const spec = propertySpec(base);
  if (spec === undefined || spec.tokens.length === 0) return [];
  return library.variables
    .filter((variable) => spec.tokens.includes(variable.type))
    .sort(
      (a, b) =>
        TIER_ORDER[a.tier] - TIER_ORDER[b.tier] || a.name.localeCompare(b.name),
    );
}
