// Pure token logic: lookups, alias resolution, the binding chain,
// dependents, names, value parsing and formatting, and the checks the editor
// runs before it sends a write. The runtime checks everything again; these
// give the person the offending path before anything is sent.

import type {
  CollectionId,
  Library,
  ModeId,
  PropValue,
  Unit,
  Variable,
  VariableCollection,
  VariableId,
  VariableTier,
  VariableType,
  VariableValue,
} from "@delight/protocol";
import { PROPERTY_LABELS } from "@/features/inspector/model/values";
import { normalizeColor } from "@/lib/color";
import type { ArtboardSummary, TokenUsage } from "./types";

export const VARIABLE_TYPES: readonly { type: VariableType; label: string }[] =
  [
    { type: "color", label: "Color" },
    { type: "dimension", label: "Dimension" },
    { type: "number", label: "Number" },
    { type: "string", label: "String" },
    { type: "boolean", label: "Boolean" },
    { type: "fontFamily", label: "Font family" },
    { type: "fontWeight", label: "Font weight" },
    { type: "typography", label: "Type style" },
    { type: "shadow", label: "Shadow" },
  ];

export const TIERS: readonly { tier: VariableTier; label: string }[] = [
  { tier: "primitive", label: "Primitive" },
  { tier: "semantic", label: "Semantic" },
  { tier: "component", label: "Component" },
];

export function typeLabel(type: VariableType): string {
  return VARIABLE_TYPES.find((entry) => entry.type === type)?.label ?? type;
}

export function tierLabel(tier: VariableTier): string {
  return TIERS.find((entry) => entry.tier === tier)?.label ?? tier;
}

/** Fast lookups over one library revision. */
export interface LibraryIndex {
  library: Library;
  variables: Map<VariableId, Variable>;
  collections: Map<CollectionId, VariableCollection>;
}

export function indexLibrary(library: Library): LibraryIndex {
  return {
    library,
    variables: new Map(library.variables.map((v) => [v.id, v])),
    collections: new Map(library.collections.map((c) => [c.id, c])),
  };
}

export function modeName(
  index: LibraryIndex,
  collectionId: CollectionId,
  modeId: ModeId,
): string {
  return (
    index.collections.get(collectionId)?.modes.find((m) => m.id === modeId)
      ?.name ?? modeId
  );
}

/**
 * The mode to read in a collection when following an alias from another
 * collection: the same mode if it has it, else the mode with the same name,
 * else the collection's default.
 */
export function modeIn(
  collection: VariableCollection,
  modeId: ModeId,
  name?: string,
): ModeId {
  if (collection.modes.some((m) => m.id === modeId)) {
    return modeId;
  }
  const byName = name
    ? collection.modes.find((m) => m.name.toLowerCase() === name.toLowerCase())
    : undefined;
  return byName?.id ?? collection.defaultModeId;
}

// ---- Resolution and the binding chain ----

export interface ChainStep {
  variable: Variable;
  modeId: ModeId;
}

export type Resolution =
  | { ok: true; value: VariableValue; chain: ChainStep[] }
  | {
      ok: false;
      code: "token_cycle" | "unresolved_alias";
      path: string;
      chain: ChainStep[];
    };

/** The names in a chain joined with arrows, as shown in the editor. */
export function chainPath(names: string[]): string {
  return names.join(" → ");
}

/**
 * Follows aliases from a variable in one mode down to a literal value,
 * recording each step. Detects cycles and missing targets.
 */
export function resolve(
  index: LibraryIndex,
  variableId: VariableId,
  modeId: ModeId,
  override?: { variableId: VariableId; modeId: ModeId; value: VariableValue },
): Resolution {
  const chain: ChainStep[] = [];
  const seen = new Set<VariableId>();
  let currentId = variableId;
  let currentMode = modeId;
  let currentModeName: string | undefined;
  for (;;) {
    const variable = index.variables.get(currentId);
    if (!variable) {
      const names = chain.map((step) => step.variable.name);
      return {
        ok: false,
        code: "unresolved_alias",
        path: chainPath([...names, "deleted token"]),
        chain,
      };
    }
    const collection = index.collections.get(variable.collectionId);
    const mode = collection
      ? modeIn(collection, currentMode, currentModeName)
      : currentMode;
    if (seen.has(variable.id)) {
      const names = chain.map((step) => step.variable.name);
      return {
        ok: false,
        code: "token_cycle",
        path: chainPath([...names, variable.name]),
        chain,
      };
    }
    seen.add(variable.id);
    chain.push({ variable, modeId: mode });
    currentModeName = collection?.modes.find((m) => m.id === mode)?.name;
    const value =
      override &&
      override.variableId === variable.id &&
      override.modeId === mode
        ? override.value
        : variable.values[mode];
    if (!value) {
      const names = chain.map((step) => step.variable.name);
      return {
        ok: false,
        code: "unresolved_alias",
        path: `${chainPath(names)} (no value in ${currentModeName ?? "this mode"})`,
        chain,
      };
    }
    if (value.kind !== "alias") {
      return { ok: true, value, chain };
    }
    currentId = value.variableId;
    currentMode = mode;
  }
}

/**
 * Variables a value refers to: an alias target, type-style fields, or the
 * color tokens of shadow layers.
 */
export function referencesOf(value: VariableValue): VariableId[] {
  if (value.kind === "alias") {
    return [value.variableId];
  }
  if (value.kind === "shadow") {
    return value.value.flatMap((shadow) =>
      shadow.colorToken ? [shadow.colorToken.variableId] : [],
    );
  }
  if (value.kind === "typography") {
    return [
      value.fontFamily,
      value.fontWeight,
      value.fontSize,
      value.lineHeight,
      value.letterSpacing,
    ].flatMap((field) => (field.kind === "token" ? [field.variableId] : []));
  }
  return [];
}

export interface Dependent {
  variable: Variable;
  /** Modes in which it refers to the variable. */
  modeIds: ModeId[];
}

/** Variables that alias or reference this one directly. */
export function directDependents(
  index: LibraryIndex,
  variableId: VariableId,
): Dependent[] {
  const result: Dependent[] = [];
  for (const variable of index.library.variables) {
    const modeIds = Object.entries(variable.values)
      .filter(([, value]) => referencesOf(value).includes(variableId))
      .map(([modeId]) => modeId);
    if (modeIds.length > 0) {
      result.push({ variable, modeIds });
    }
  }
  return result;
}

/** Every variable whose value depends on this one, nearest first. */
export function allDependents(
  index: LibraryIndex,
  variableId: VariableId,
): Variable[] {
  const found = new Map<VariableId, Variable>();
  const queue = [variableId];
  while (queue.length > 0) {
    const next = queue.shift();
    if (next === undefined) {
      break;
    }
    for (const { variable } of directDependents(index, next)) {
      if (variable.id !== variableId && !found.has(variable.id)) {
        found.set(variable.id, variable);
        queue.push(variable.id);
      }
    }
  }
  return [...found.values()];
}

const TIER_ORDER: Record<VariableTier, number> = {
  primitive: 0,
  semantic: 1,
  component: 2,
};

const collator = new Intl.Collator("en", { numeric: true });

export function compareVariables(a: Variable, b: Variable): number {
  return collator.compare(a.name, b.name);
}

/**
 * Variables a value may alias: the same type, not itself and not one that
 * already depends on it (which would make a cycle). Lower tiers first.
 */
export function aliasCandidates(
  index: LibraryIndex,
  variable: Pick<Variable, "id" | "type">,
): Variable[] {
  const blocked = new Set(
    allDependents(index, variable.id).map((dependent) => dependent.id),
  );
  blocked.add(variable.id);
  return index.library.variables
    .filter((v) => v.type === variable.type && !blocked.has(v.id))
    .sort(
      (a, b) =>
        TIER_ORDER[a.tier] - TIER_ORDER[b.tier] || compareVariables(a, b),
    );
}

/** Variables of the given types, for pickers inside type styles. */
export function variablesOfTypes(
  index: LibraryIndex,
  types: readonly VariableType[],
): Variable[] {
  return index.library.variables
    .filter((v) => types.includes(v.type))
    .sort(compareVariables);
}

// ---- Names ----

const SEGMENT = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const CSS_NAME = /^--[a-z0-9]+(?:-[a-z0-9]+)*$/;

/**
 * The literal color a shadow keeps beside its color token: the token's value
 * in its collection's default mode, as the contract asks writers to keep it.
 */
export function shadowFallbackColor(
  index: LibraryIndex,
  variableId: VariableId,
): string | undefined {
  const target = index.variables.get(variableId);
  const collection = target
    ? index.collections.get(target.collectionId)
    : undefined;
  if (!collection) {
    return undefined;
  }
  const resolved = resolve(index, variableId, collection.defaultModeId);
  return resolved.ok && resolved.value.kind === "color"
    ? resolved.value.value
    : undefined;
}

/** The public CSS custom property a name maps to by default. */
export function deriveCssName(name: string): string {
  return `--${name.split(".").join("-")}`;
}

/** An error message for a token name, or undefined when it is valid. */
export function validateName(
  index: LibraryIndex,
  name: string,
  collectionId: CollectionId,
  exceptId?: VariableId,
): string | undefined {
  const trimmed = name.trim();
  if (trimmed === "") {
    return "Enter a name.";
  }
  for (const segment of trimmed.split(".")) {
    if (!SEGMENT.test(segment)) {
      return segment === ""
        ? "Names can't start or end with a dot or have two dots in a row."
        : `Use lowercase letters, digits and dashes between dots, like action.primary. "${segment}" isn't allowed.`;
    }
  }
  const clash = index.library.variables.find(
    (v) =>
      v.id !== exceptId &&
      v.collectionId === collectionId &&
      v.name === trimmed,
  );
  if (clash) {
    const collection =
      index.collections.get(collectionId)?.name ?? "this collection";
    return `${collection} already has a token named ${trimmed}.`;
  }
  return undefined;
}

/** An error message for a CSS name, or undefined when it is valid. */
export function validateCssName(
  index: LibraryIndex,
  cssName: string,
  exceptId?: VariableId,
): string | undefined {
  if (!CSS_NAME.test(cssName)) {
    return "CSS names start with -- and use lowercase letters, digits and dashes.";
  }
  const clash = index.library.variables.find(
    (v) => v.id !== exceptId && v.cssName === cssName,
  );
  return clash ? `${clash.name} already uses ${cssName}.` : undefined;
}

export interface RenamePlan {
  name: string;
  cssName: string;
  /** True when the public CSS name changes, which code must follow. */
  cssChanged: boolean;
  /** The CSS name the new name maps to by default. */
  derivedCssName: string;
}

/**
 * What a rename does to the CSS name. By default a CSS name that followed
 * the old name follows the new one, and a custom CSS name such as
 * `--primary` stays; the person can choose either way.
 */
export function planRename(
  variable: Variable,
  newName: string,
  options: { changeCssName?: boolean } = {},
): RenamePlan {
  const name = newName.trim();
  const derivedCssName = deriveCssName(name);
  const change = options.changeCssName ?? cssFollowsName(variable);
  const cssName = change ? derivedCssName : variable.cssName;
  return {
    name,
    cssName,
    cssChanged: cssName !== variable.cssName,
    derivedCssName,
  };
}

/** Whether the variable's CSS name follows its token name. */
export function cssFollowsName(variable: Variable): boolean {
  return variable.cssName === deriveCssName(variable.name);
}

/** A free name for a copy, such as `action.primary-copy-2`. */
export function copyName(index: LibraryIndex, variable: Variable): string {
  const taken = new Set(
    index.library.variables
      .filter((v) => v.collectionId === variable.collectionId)
      .map((v) => v.name),
  );
  let candidate = `${variable.name}-copy`;
  for (let n = 2; taken.has(candidate); n += 1) {
    candidate = `${variable.name}-copy-${n}`;
  }
  return candidate;
}

// ---- Groups and search ----

export interface TokenGroup {
  /** The dot path shared by the group, or empty for top-level tokens. */
  path: string;
  variables: Variable[];
}

/** The group a token sits in: its name without the last segment. */
export function groupOf(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot === -1 ? "" : name.slice(0, dot);
}

/** The last segment of a token's name. */
export function leafOf(name: string): string {
  return name.slice(name.lastIndexOf(".") + 1);
}

export function groupVariables(variables: readonly Variable[]): TokenGroup[] {
  const groups = new Map<string, Variable[]>();
  for (const variable of [...variables].sort(compareVariables)) {
    const path = groupOf(variable.name);
    const list = groups.get(path) ?? [];
    list.push(variable);
    groups.set(path, list);
  }
  return [...groups.entries()]
    .sort(([a], [b]) => collator.compare(a, b))
    .map(([path, list]) => ({ path, variables: list }));
}

export function matchesQuery(variable: Variable, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (q === "") {
    return true;
  }
  return (
    variable.name.toLowerCase().includes(q) ||
    variable.cssName.toLowerCase().includes(q) ||
    variable.description.toLowerCase().includes(q)
  );
}

// ---- Values ----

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

function formatNumber(value: number, unit: Unit): string {
  return `${Number(value.toFixed(4))}${unitSuffix(unit)}`;
}

/** A literal property value or binding inside a type style, as text. */
export function formatPropValue(index: LibraryIndex, value: PropValue): string {
  switch (value.kind) {
    case "token":
      return index.variables.get(value.variableId)?.name ?? "missing token";
    case "number":
      return formatNumber(value.value, value.unit);
    case "bool":
      return value.value ? "true" : "false";
    case "shadows":
      return `${value.value.length} shadows`;
    default:
      return value.value;
  }
}

/** A value as the editor shows it in a cell. */
export function formatValue(index: LibraryIndex, value: VariableValue): string {
  switch (value.kind) {
    case "alias":
      return index.variables.get(value.variableId)?.name ?? "missing token";
    case "color":
    case "string":
    case "fontFamily":
      return value.value;
    case "dimension":
    case "number":
    case "fontWeight":
      return formatNumber(value.value, value.unit);
    case "boolean":
      return value.value ? "true" : "false";
    case "typography":
      return `${formatPropValue(index, value.fontFamily)} ${formatPropValue(index, value.fontWeight)} · ${formatPropValue(index, value.fontSize)}/${formatPropValue(index, value.lineHeight)}`;
    case "shadow":
      return value.value
        .map(
          (s) =>
            `${s.inset ? "inset " : ""}${s.x} ${s.y} ${s.blur} ${s.spread} ${s.color}`,
        )
        .join(", ");
  }
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string };

/**
 * Reads a color however it was typed or pasted: with or without `#` (or
 * with one too many), short hex, `rgb()`, `hsl()`, `oklch()`, a CSS name or
 * a whole CSS declaration. Hex comes back as `#rrggbb` or `#rrggbbaa`.
 */
export function parseColor(text: string): Parsed<string> {
  const value = normalizeColor(text);
  if (value !== undefined) return { ok: true, value };
  return {
    ok: false,
    error: "Use a color like #4f46e5, rgb(79 70 229) or oklch(0.55 0.2 277).",
  };
}

const DIMENSION_UNITS: readonly Unit[] = ["px", "rem", "em", "percent"];

export const DIMENSION_UNIT_OPTIONS = DIMENSION_UNITS.map((unit) => ({
  value: unit,
  label: unit === "percent" ? "%" : unit,
}));

export function isDimensionUnit(unit: string): unit is Unit {
  return (DIMENSION_UNITS as readonly string[]).includes(unit);
}

/** Parses a plain number, rejecting blanks and anything else. */
export function parseNumber(text: string): Parsed<number> {
  const trimmed = text.trim();
  const value = Number(trimmed);
  if (trimmed === "" || !Number.isFinite(value)) {
    return { ok: false, error: "Enter a number." };
  }
  return { ok: true, value };
}

/** Parses `16px`, `1.5rem`, `50%` or a number with the given unit. */
export function parseDimension(
  text: string,
  fallbackUnit: Unit,
): Parsed<{ value: number; unit: Unit }> {
  const match = /^\s*(-?\d*\.?\d+)\s*(px|rem|em|%)?\s*$/.exec(text);
  if (!match) {
    return { ok: false, error: "Enter a size such as 16px, 1.5rem or 50%." };
  }
  const value = Number(match[1]);
  const suffix = match[2];
  const unit: Unit =
    suffix === undefined
      ? fallbackUnit
      : suffix === "%"
        ? "percent"
        : (suffix as Unit);
  return { ok: true, value: { value, unit } };
}

export const FONT_WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900];

/** A sensible starting value for a new variable of a type. */
export function defaultValueFor(type: VariableType): VariableValue {
  switch (type) {
    case "color":
      return { kind: "color", value: "#000000" };
    case "dimension":
      return { kind: "dimension", value: 0, unit: "px" };
    case "number":
      return { kind: "number", value: 0, unit: "none" };
    case "string":
      return { kind: "string", value: "" };
    case "boolean":
      return { kind: "boolean", value: false };
    case "fontFamily":
      return { kind: "fontFamily", value: "Inter" };
    case "fontWeight":
      return { kind: "fontWeight", value: 400, unit: "none" };
    case "typography":
      return {
        kind: "typography",
        fontFamily: { kind: "string", value: "Inter" },
        fontWeight: { kind: "number", value: 400, unit: "none" },
        fontSize: { kind: "number", value: 14, unit: "px" },
        lineHeight: { kind: "number", value: 20, unit: "px" },
        letterSpacing: { kind: "number", value: 0, unit: "em" },
      };
    case "shadow":
      return {
        kind: "shadow",
        value: [
          { x: 0, y: 1, blur: 2, spread: 0, color: "#00000014", inset: false },
        ],
      };
  }
}

/** The type-style fields, the variable types each may bind, and its unit. */
export const TYPOGRAPHY_FIELDS = [
  { key: "fontFamily", label: "Family", accepts: ["fontFamily", "string"] },
  { key: "fontWeight", label: "Weight", accepts: ["fontWeight", "number"] },
  { key: "fontSize", label: "Size", accepts: ["dimension"] },
  { key: "lineHeight", label: "Line height", accepts: ["dimension", "number"] },
  { key: "letterSpacing", label: "Tracking", accepts: ["dimension"] },
] as const satisfies readonly {
  key:
    | "fontFamily"
    | "fontWeight"
    | "fontSize"
    | "lineHeight"
    | "letterSpacing";
  label: string;
  accepts: readonly VariableType[];
}[];

// ---- Validation before a write ----

export interface ValueProblem {
  code: "token_cycle" | "unresolved_alias" | "type_mismatch" | "unit_mismatch";
  message: string;
  /** The offending path, such as `button.primary.fill → action.primary`. */
  path: string;
}

/**
 * Checks a new value for one mode of a variable: the value's type, units,
 * references inside type styles, and that every affected mode still
 * resolves (no cycles, no missing targets) for the variable and everything
 * that depends on it.
 */
export function validateValue(
  index: LibraryIndex,
  variable: Variable,
  modeId: ModeId,
  value: VariableValue,
): ValueProblem | undefined {
  const where = `${variable.name} (${modeName(index, variable.collectionId, modeId)})`;
  if (value.kind === "alias") {
    const target = index.variables.get(value.variableId);
    if (!target) {
      return {
        code: "unresolved_alias",
        message: "The aliased token doesn't exist.",
        path: chainPath([where, "deleted token"]),
      };
    }
    if (target.type !== variable.type) {
      return {
        code: "type_mismatch",
        message: `A ${typeLabel(variable.type).toLowerCase()} token can only alias another ${typeLabel(variable.type).toLowerCase()} token; ${target.name} is a ${typeLabel(target.type).toLowerCase()}.`,
        path: chainPath([where, target.name]),
      };
    }
  } else if (value.kind !== variable.type) {
    return {
      code: "type_mismatch",
      message: `${variable.name} holds a ${typeLabel(variable.type).toLowerCase()}.`,
      path: where,
    };
  }
  if (value.kind === "dimension" && !isDimensionUnit(value.unit)) {
    return {
      code: "unit_mismatch",
      message: "Dimensions use px, rem, em or %.",
      path: where,
    };
  }
  if (value.kind === "typography") {
    for (const field of TYPOGRAPHY_FIELDS) {
      const fieldValue = value[field.key];
      if (fieldValue.kind !== "token") {
        continue;
      }
      const target = index.variables.get(fieldValue.variableId);
      const fieldPath = `${variable.name}.${field.key}`;
      if (!target) {
        return {
          code: "unresolved_alias",
          message: `The ${field.label.toLowerCase()} token doesn't exist.`,
          path: chainPath([fieldPath, "deleted token"]),
        };
      }
      if (!(field.accepts as readonly VariableType[]).includes(target.type)) {
        return {
          code: "type_mismatch",
          message: `${field.label} can't use a ${typeLabel(target.type).toLowerCase()} token.`,
          path: chainPath([fieldPath, target.name]),
        };
      }
    }
  }
  if (value.kind === "shadow") {
    for (const [layer, shadow] of value.value.entries()) {
      if (!shadow.colorToken) {
        continue;
      }
      const target = index.variables.get(shadow.colorToken.variableId);
      const layerPath = `${variable.name}.shadows[${layer}].color`;
      if (!target) {
        return {
          code: "unresolved_alias",
          message: "The shadow's color token doesn't exist.",
          path: chainPath([layerPath, "deleted token"]),
        };
      }
      if (target.type !== "color") {
        return {
          code: "type_mismatch",
          message: `A shadow's color can't use a ${typeLabel(target.type).toLowerCase()} token.`,
          path: chainPath([layerPath, target.name]),
        };
      }
    }
  }
  // Every affected mode must still resolve: this variable and its
  // dependents, with the new value in place.
  const override = { variableId: variable.id, modeId, value };
  const affected = [variable, ...allDependentsWith(index, variable.id, value)];
  for (const each of affected) {
    for (const eachMode of Object.keys(each.values)) {
      const result = resolve(index, each.id, eachMode, override);
      if (!result.ok) {
        return {
          code: result.code,
          message:
            result.code === "token_cycle"
              ? "This alias would make a loop: a token can't depend on itself."
              : "This alias leaves a token without a value.",
          path: result.path,
        };
      }
    }
  }
  return undefined;
}

// Dependents, plus the cycle a new alias would close: if the new value
// aliases a dependent, resolving that dependent walks back here.
function allDependentsWith(
  index: LibraryIndex,
  variableId: VariableId,
  value: VariableValue,
): Variable[] {
  const dependents = allDependents(index, variableId);
  const targets = referencesOf(value)
    .map((id) => index.variables.get(id))
    .filter((v): v is Variable => v !== undefined);
  return [...dependents, ...targets.filter((t) => !dependents.includes(t))];
}

// ---- Deleting ----

export interface References {
  /** Tokens that alias or reference it, such as `button.primary.fill → action.primary (Light, Dark)`. */
  tokenPaths: string[];
  /** Layers bound to it, such as `Checkout / Light › Pay › Fill`. */
  layerPaths: string[];
}

export function referencesTo(
  index: LibraryIndex,
  variable: Variable,
  usages: readonly TokenUsage[],
): References {
  const tokenPaths = directDependents(index, variable.id).map(
    ({ variable: dependent, modeIds }) =>
      `${chainPath([dependent.name, variable.name])} (${modeIds
        .map((id) => modeName(index, dependent.collectionId, id))
        .join(", ")})`,
  );
  const layerPaths = usages.map(
    (usage) =>
      `${usage.artboardName} › ${usage.nodeName} › ${propKeyWords(usage.propKey)}`,
  );
  return { tokenPaths, layerPaths };
}

/** A property key in words: `md:paddingTop` reads `Top padding at md`. */
export function propKeyWords(key: string): string {
  const at = key.indexOf(":");
  const base = at < 0 ? key : key.slice(at + 1);
  const name = PROPERTY_LABELS[base] ?? base;
  return at < 0 ? name : `${name} at ${key.slice(0, at)}`;
}

// ---- Impact by mode ----

export interface ModeImpact {
  modeId: ModeId;
  modeName: string;
  artboards: ArtboardSummary[];
}

/**
 * Groups affected artboards by the mode of the collection they show, so a
 * change to the Dark value lists the artboards that render in Dark.
 */
export function artboardsByMode(
  collection: VariableCollection,
  artboards: readonly ArtboardSummary[],
  affected: readonly string[],
): ModeImpact[] {
  const byId = new Map(artboards.map((a) => [a.id, a]));
  return collection.modes.map((mode) => ({
    modeId: mode.id,
    modeName: mode.name,
    artboards: affected
      .map((id) => byId.get(id))
      .filter((a): a is ArtboardSummary => a !== undefined)
      .filter(
        (a) => (a.modes[collection.id] ?? collection.defaultModeId) === mode.id,
      ),
  }));
}
