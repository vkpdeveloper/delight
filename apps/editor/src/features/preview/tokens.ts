import type {
  CollectionId,
  Library,
  ModeId,
  PropValue,
  Shadow,
  Unit,
  Variable,
  VariableId,
  VariableValue,
} from "@delight/protocol";
import type { ModeChoice } from "./types";

/** A variable value after aliases are followed: never an alias. */
export type ResolvedValue = Exclude<VariableValue, { kind: "alias" }>;

/** How deep an alias chain may go before it counts as a cycle. */
const MAX_ALIAS_DEPTH = 32;

const CSS_NAME = /^--[A-Za-z0-9_-]+$/;
const UNSAFE_CSS_VALUE = /[;{}<>\\\n\r]|\/\*/;

/** A custom property name that is safe to write into a stylesheet. */
export function isSafeCssName(name: string): boolean {
  return CSS_NAME.test(name);
}

/** A value that cannot break out of its declaration. */
export function safeCssValue(value: string): string | undefined {
  if (value.trim() === "" || UNSAFE_CSS_VALUE.test(value)) return undefined;
  return value;
}

/** A number with its unit as CSS. Plain numbers are pixels for lengths. */
export function lengthCss(value: number, unit: Unit): string {
  switch (unit) {
    case "percent":
      return `${value}%`;
    case "none":
    case "px":
      return `${value}px`;
    default:
      return `${value}${unit}`;
  }
}

/** A number with its unit as CSS, keeping plain numbers plain. */
export function numberCss(value: number, unit: Unit): string {
  return unit === "none" ? String(value) : lengthCss(value, unit);
}

/** A shadow list as a CSS `box-shadow` value. */
export function shadowsCss(shadows: readonly Shadow[]): string {
  if (shadows.length === 0) return "none";
  return shadows
    .map((shadow) => {
      const inset = shadow.inset ? "inset " : "";
      return `${inset}${shadow.x}px ${shadow.y}px ${shadow.blur}px ${shadow.spread}px ${shadow.color}`;
    })
    .join(", ");
}

/**
 * The mode used for each collection: a preview override first, then the
 * artboard's saved choice, then the collection's default. A choice that names
 * a mode the collection does not have falls back to the default.
 */
export function effectiveModes(
  library: Library,
  artboardModes: ModeChoice,
  overrides: ModeChoice = {},
): ModeChoice {
  const result: ModeChoice = {};
  for (const collection of library.collections) {
    const known = (mode: ModeId | undefined) =>
      mode !== undefined && collection.modes.some((item) => item.id === mode);
    const override = overrides[collection.id];
    const saved = artboardModes[collection.id];
    if (known(override)) result[collection.id] = override;
    else if (known(saved)) result[collection.id] = saved;
    else result[collection.id] = collection.defaultModeId;
  }
  return result;
}

function variableValueInMode(
  library: Library,
  variable: Variable,
  modes: ModeChoice,
): VariableValue | undefined {
  const collection = library.collections.find(
    (item) => item.id === variable.collectionId,
  );
  const modeId: ModeId | undefined =
    modes[variable.collectionId] ?? collection?.defaultModeId;
  if (modeId !== undefined && variable.values[modeId] !== undefined) {
    return variable.values[modeId];
  }
  if (collection && variable.values[collection.defaultModeId] !== undefined) {
    return variable.values[collection.defaultModeId];
  }
  return undefined;
}

/**
 * Follows a variable's aliases in the given modes to a literal. Returns
 * nothing for a missing variable, a missing value or a cycle, so a broken
 * token never renders as a wrong color.
 */
export function resolveVariable(
  library: Library,
  variableId: VariableId,
  modes: ModeChoice,
): ResolvedValue | undefined {
  let currentId = variableId;
  const seen = new Set<VariableId>();
  for (let depth = 0; depth <= MAX_ALIAS_DEPTH; depth += 1) {
    if (seen.has(currentId)) return undefined;
    seen.add(currentId);
    const variable = library.variables.find((item) => item.id === currentId);
    if (!variable) return undefined;
    const value = variableValueInMode(library, variable, modes);
    if (!value) return undefined;
    if (value.kind !== "alias") return value;
    currentId = value.variableId;
  }
  return undefined;
}

function variableCssName(
  library: Library,
  variableId: VariableId,
): string | undefined {
  const variable = library.variables.find((item) => item.id === variableId);
  return variable && isSafeCssName(variable.cssName)
    ? variable.cssName
    : undefined;
}

/** One field of a type style: a literal or a reference to another token. */
function typographyFieldCss(
  library: Library,
  value: PropValue,
  field: "fontFamily" | "fontWeight" | "fontSize" | "lineHeight" | "other",
): string | undefined {
  switch (value.kind) {
    case "token": {
      const name = variableCssName(library, value.variableId);
      return name ? `var(${name})` : undefined;
    }
    case "number":
      if (field === "fontWeight") return String(value.value);
      if (field === "lineHeight") return numberCss(value.value, value.unit);
      return lengthCss(value.value, value.unit);
    case "string":
      return value.value;
    default:
      return undefined;
  }
}

/** The CSS value of a resolved literal, or nothing for a type style. */
export function resolvedValueCss(value: ResolvedValue): string | undefined {
  switch (value.kind) {
    case "color":
    case "string":
    case "fontFamily":
      return value.value;
    case "dimension":
      return lengthCss(value.value, value.unit);
    case "number":
      return numberCss(value.value, value.unit);
    case "fontWeight":
      return String(value.value);
    case "boolean":
      return value.value ? "1" : "0";
    case "shadow":
      return shadowsCss(value.value);
    case "typography":
      return undefined;
  }
}

/** The custom properties a type style expands to. */
export const TYPOGRAPHY_PARTS = [
  ["fontFamily", "font-family"],
  ["fontWeight", "font-weight"],
  ["fontSize", "font-size"],
  ["lineHeight", "line-height"],
  ["letterSpacing", "letter-spacing"],
] as const;

/**
 * Every project variable as a CSS custom property, resolved in the given
 * modes, on the preview document's root. The preview document is its own
 * scope, so a project's `--primary` never meets the editor's.
 */
export function tokenDeclarations(
  library: Library,
  modes: ModeChoice,
): Map<string, string> {
  const declarations = new Map<string, string>();
  for (const variable of library.variables) {
    if (!isSafeCssName(variable.cssName)) continue;
    const value = resolveVariable(library, variable.id, modes);
    if (!value) continue;
    if (value.kind === "typography") {
      for (const [field, suffix] of TYPOGRAPHY_PARTS) {
        const kind =
          field === "fontFamily" ||
          field === "fontWeight" ||
          field === "fontSize" ||
          field === "lineHeight"
            ? field
            : "other";
        const css = typographyFieldCss(library, value[field], kind);
        const safe = css === undefined ? undefined : safeCssValue(css);
        if (safe !== undefined) {
          declarations.set(`${variable.cssName}-${suffix}`, safe);
        }
      }
      continue;
    }
    const css = resolvedValueCss(value);
    const safe = css === undefined ? undefined : safeCssValue(css);
    if (safe !== undefined) declarations.set(variable.cssName, safe);
  }
  return declarations;
}

/** The token declarations as a stylesheet for the preview document. */
export function tokenCss(library: Library, modes: ModeChoice): string {
  const declarations = [...tokenDeclarations(library, modes)].sort(
    ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0),
  );
  const body = declarations
    .map(([name, value]) => `  ${name}: ${value};`)
    .join("\n");
  return `:root {\n${body}\n}\n`;
}

/** The Tailwind theme namespace a variable is exposed in, if any. */
function themeNamespace(variable: Variable): string | undefined {
  switch (variable.type) {
    case "color":
      return "--color-";
    case "shadow":
      return "--shadow-";
    case "fontFamily":
      return "--font-";
    default:
      return undefined;
  }
}

/** The utility name a variable is reached by, such as `primary`. */
export function themeKey(variable: Variable): string {
  const bare = variable.cssName.slice(2);
  if (variable.type === "color" && bare.startsWith("color-")) {
    return bare.slice("color-".length);
  }
  if (variable.type === "shadow" && bare.startsWith("shadow-")) {
    return bare.slice("shadow-".length);
  }
  if (variable.type === "fontFamily" && bare.startsWith("font-")) {
    return bare.slice("font-".length);
  }
  return bare;
}

/** The radius scale derived from `--radius`, matching the export. */
const RADIUS_SCALE: readonly [string, string][] = [
  ["--radius-sm", "calc(var(--radius) - 4px)"],
  ["--radius-md", "calc(var(--radius) - 2px)"],
  ["--radius-lg", "var(--radius)"],
  ["--radius-xl", "calc(var(--radius) + 4px)"],
];

/**
 * Maps project colors, shadows and font families into the Tailwind theme, so
 * `bg-primary` reads `--primary` and `shadow-card` reads `--shadow-card`.
 * A `--radius` dimension also sets the `rounded-*` scale.
 * `inline` makes each utility use the project variable directly. Where a
 * theme name equals the project name, the project's own declaration is not
 * in a cascade layer and so always wins over the theme's.
 */
export function tailwindThemeCss(library: Library): string {
  const lines: string[] = [];
  const seen = new Set<string>();
  for (const variable of library.variables) {
    if (!isSafeCssName(variable.cssName)) continue;
    const namespace = themeNamespace(variable);
    if (!namespace) continue;
    const name = `${namespace}${themeKey(variable)}`;
    if (seen.has(name)) continue;
    seen.add(name);
    lines.push(`  ${name}: var(${variable.cssName});`);
  }
  // shadcn/ui's radius scale derives from one base radius, as the design
  // system export writes it, so `rounded-md` follows the project's radius.
  const radius = library.variables.find(
    (variable) => variable.cssName === "--radius",
  );
  if (radius?.type === "dimension") {
    for (const [name, value] of RADIUS_SCALE) {
      if (seen.has(name)) continue;
      seen.add(name);
      lines.push(`  ${name}: ${value};`);
    }
  }
  lines.sort();
  if (lines.length === 0) return "";
  return `@theme inline {\n${lines.join("\n")}\n}\n`;
}

/** A collection's modes, for labels. */
export function collectionModes(
  library: Library,
  collectionId: CollectionId,
): { id: ModeId; name: string }[] {
  const collection = library.collections.find(
    (item) => item.id === collectionId,
  );
  return collection
    ? collection.modes.map(({ id, name }) => ({ id, name }))
    : [];
}
