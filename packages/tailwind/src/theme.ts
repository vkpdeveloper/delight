// The Tailwind theme a project's classes are read against. Mirrors
// crates/tailwind/src/theme.rs, which documents how a variable's CSS name
// places it in a namespace.
//
// A theme starts from Tailwind's defaults and is extended by the project's
// variables, the way an `@theme` block extends Tailwind v4. A class from a
// project variable binds that variable (a `token` value); a class from
// Tailwind's defaults gives a literal. Values are resolved in the modes the
// theme was built for, which is how a literal `16px` finds `gap-4`.

import type {
  Library,
  PropValue,
  Shadow,
  VariableType,
} from "@delight/protocol";
import { color, plain, px, toPx } from "./value";

/** The step of the spacing scale when the project sets no `--spacing`. */
export const DEFAULT_SPACING_PX = 4;

/** A theme namespace: a family of named values that one set of classes reads. */
export type Namespace =
  | "color"
  | "spacing"
  | "radius"
  | "shadow"
  | "text"
  | "font"
  | "fontWeight"
  | "leading"
  | "tracking"
  | "container";

/** One named value in a namespace. */
export interface ThemeEntry {
  /** The project variable behind the entry, when it comes from the project. */
  readonly token: string | undefined;
  /** The literal the entry resolves to in the theme's modes. */
  readonly value: PropValue | undefined;
  /** For Tailwind's default text sizes, the line height each size sets. */
  readonly lineHeight: PropValue | undefined;
  /** Whether the entry is a typography token (`text-<name>` sets `textStyle`). */
  readonly typography: boolean;
  /** Whether a literal property value may be written as this class. */
  readonly matchable: boolean;
}

/** The property value a class for this entry sets. */
export function entryPropValue(entry: ThemeEntry): PropValue | undefined {
  return entry.token !== undefined
    ? { kind: "token", variableId: entry.token }
    : entry.value;
}

function literal(value: PropValue): ThemeEntry {
  return {
    token: undefined,
    value,
    lineHeight: undefined,
    typography: false,
    matchable: true,
  };
}

function hidden(value: PropValue): ThemeEntry {
  return { ...literal(value), matchable: false };
}

/** A project variable as the theme sees it. */
export interface ThemeVariable {
  readonly cssName: string;
  readonly valueType: VariableType;
  /** The literal value in the theme's modes, following aliases. */
  readonly resolved: PropValue | undefined;
}

function shadow(
  x: number,
  y: number,
  blur: number,
  spread: number,
  color: string,
): Shadow {
  return { x, y, blur, spread, color, inset: false };
}

function shadows(list: Shadow[]): PropValue {
  return { kind: "shadows", value: list };
}

function shadowSm(): Shadow[] {
  return [shadow(0, 1, 3, 0, "#0000001a"), shadow(0, 1, 2, -1, "#0000001a")];
}

/** Whether a theme name can follow a class root. */
function validName(name: string): boolean {
  return /^[A-Za-z0-9._-]+$/.test(name);
}

/** Compares strings by code unit, as Rust orders `String` keys. */
function byCodeUnit(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** Tailwind's defaults extended by a project's variables, in one set of modes. */
export class Theme {
  private spacing = DEFAULT_SPACING_PX;
  private readonly namespaces = new Map<Namespace, Map<string, ThemeEntry>>();
  private readonly variables = new Map<string, ThemeVariable>();
  private readonly byCssName = new Map<string, string>();

  private put(ns: Namespace, name: string, entry: ThemeEntry): void {
    let entries = this.namespaces.get(ns);
    if (entries === undefined) {
      entries = new Map();
      this.namespaces.set(ns, entries);
    }
    entries.set(name, entry);
  }

  /**
   * Tailwind's defaults with no project variables. Palette colors such as
   * `blue-600` are recognized separately as raw colors.
   */
  static tailwindDefault(): Theme {
    const theme = new Theme();
    theme.put("color", "transparent", literal(color("#00000000")));

    theme.put("radius", "", hidden(px(4)));
    for (const [name, value] of [
      ["none", 0],
      ["xs", 2],
      ["sm", 4],
      ["md", 6],
      ["lg", 8],
      ["xl", 12],
      ["2xl", 16],
      ["3xl", 24],
      ["4xl", 32],
      ["full", 9999],
    ] as const) {
      theme.put("radius", name, literal(px(value)));
    }

    theme.put("shadow", "", hidden(shadows(shadowSm())));
    const defaults: [string, Shadow[]][] = [
      ["none", []],
      ["2xs", [shadow(0, 1, 0, 0, "#0000000d")]],
      ["xs", [shadow(0, 1, 2, 0, "#0000000d")]],
      ["sm", shadowSm()],
      [
        "md",
        [shadow(0, 4, 6, -1, "#0000001a"), shadow(0, 2, 4, -2, "#0000001a")],
      ],
      [
        "lg",
        [shadow(0, 10, 15, -3, "#0000001a"), shadow(0, 4, 6, -4, "#0000001a")],
      ],
      [
        "xl",
        [shadow(0, 20, 25, -5, "#0000001a"), shadow(0, 8, 10, -6, "#0000001a")],
      ],
      ["2xl", [shadow(0, 25, 50, -12, "#00000040")]],
    ];
    for (const [name, list] of defaults) {
      theme.put("shadow", name, literal(shadows(list)));
    }

    for (const [name, size, lineHeight] of [
      ["xs", 12, px(16)],
      ["sm", 14, px(20)],
      ["base", 16, px(24)],
      ["lg", 18, px(28)],
      ["xl", 20, px(28)],
      ["2xl", 24, px(32)],
      ["3xl", 30, px(36)],
      ["4xl", 36, px(40)],
      ["5xl", 48, plain(1)],
      ["6xl", 60, plain(1)],
      ["7xl", 72, plain(1)],
      ["8xl", 96, plain(1)],
      ["9xl", 128, plain(1)],
    ] as const) {
      theme.put("text", name, { ...literal(px(size)), lineHeight });
    }

    for (const [name, family] of [
      [
        "sans",
        'ui-sans-serif, system-ui, sans-serif, "Apple Color Emoji", "Segoe UI Emoji", "Segoe UI Symbol", "Noto Color Emoji"',
      ],
      ["serif", 'ui-serif, Georgia, Cambria, "Times New Roman", Times, serif'],
      [
        "mono",
        'ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, "Liberation Mono", "Courier New", monospace',
      ],
    ] as const) {
      theme.put("font", name, literal({ kind: "string", value: family }));
    }

    for (const [name, weight] of [
      ["thin", 100],
      ["extralight", 200],
      ["light", 300],
      ["normal", 400],
      ["medium", 500],
      ["semibold", 600],
      ["bold", 700],
      ["extrabold", 800],
      ["black", 900],
    ] as const) {
      theme.put("fontWeight", name, literal(plain(weight)));
    }

    for (const [name, value] of [
      ["none", 1],
      ["tight", 1.25],
      ["snug", 1.375],
      ["normal", 1.5],
      ["relaxed", 1.625],
      ["loose", 2],
    ] as const) {
      theme.put("leading", name, literal(plain(value)));
    }

    for (const [name, value] of [
      ["tighter", -0.05],
      ["tight", -0.025],
      ["normal", 0],
      ["wide", 0.025],
      ["wider", 0.05],
      ["widest", 0.1],
    ] as const) {
      theme.put(
        "tracking",
        name,
        literal({ kind: "number", value, unit: "em" }),
      );
    }

    for (const [name, rem] of [
      ["3xs", 16],
      ["2xs", 18],
      ["xs", 20],
      ["sm", 24],
      ["md", 28],
      ["lg", 32],
      ["xl", 36],
      ["2xl", 42],
      ["3xl", 48],
      ["4xl", 56],
      ["5xl", 64],
      ["6xl", 72],
      ["7xl", 80],
    ] as const) {
      theme.put("container", name, hidden(px(rem * 16)));
    }
    return theme;
  }

  /**
   * Tailwind's defaults extended by the project's variables, resolved in the
   * given modes (collection ID to mode ID). A collection missing from
   * `modes` uses its default mode, as an artboard does.
   */
  static fromLibrary(
    library: Library,
    modes: Readonly<Record<string, string>> = {},
  ): Theme {
    const theme = Theme.tailwindDefault();
    for (const variable of library.variables) {
      const resolved = resolve(library, modes, variable.id, 0);
      if (!theme.byCssName.has(variable.cssName)) {
        theme.byCssName.set(variable.cssName, variable.id);
      }
      theme.variables.set(variable.id, {
        cssName: variable.cssName,
        valueType: variable.type,
        resolved,
      });
    }

    const spacing = theme.variableByCssName("--spacing")?.[1];
    const resolved = spacing?.resolved;
    if (spacing?.valueType === "dimension" && resolved?.kind === "number") {
      const step = toPx(resolved);
      if (step !== undefined && step > 0) theme.spacing = step;
    }

    // Plain color names first, so `--color-<name>` wins a clash.
    for (const pass of [0, 1]) {
      for (const variable of library.variables) {
        const info = theme.variables.get(variable.id);
        if (info === undefined) continue;
        const place = placement(info.cssName, info.valueType, pass);
        if (place === undefined) continue;
        theme.put(place[0], place[1], {
          token: variable.id,
          value: info.resolved,
          lineHeight: undefined,
          typography: info.valueType === "typography",
          matchable: true,
        });
      }
    }
    return theme;
  }

  /** Pixels per spacing step: `gap-4` is four steps. */
  spacingPx(): number {
    return this.spacing;
  }

  /** The entry for `name` in a namespace (`""` for a bare class such as `rounded`). */
  entry(ns: Namespace, name: string): ThemeEntry | undefined {
    return this.namespaces.get(ns)?.get(name);
  }

  /** Every entry in a namespace, by name in code-unit order. */
  entries(ns: Namespace): [string, ThemeEntry][] {
    const entries = this.namespaces.get(ns);
    if (entries === undefined) return [];
    return [...entries.entries()].sort(([a], [b]) => byCodeUnit(a, b));
  }

  /** A project variable by ID. */
  variable(id: string): ThemeVariable | undefined {
    return this.variables.get(id);
  }

  /** A project variable by CSS name, such as `--primary`. */
  variableByCssName(cssName: string): [string, ThemeVariable] | undefined {
    const id = this.byCssName.get(cssName);
    if (id === undefined) return undefined;
    const variable = this.variables.get(id);
    return variable === undefined ? undefined : [id, variable];
  }

  /** The name under which a variable appears in a namespace. */
  tokenName(ns: Namespace, id: string): string | undefined {
    return this.entries(ns).find(([, entry]) => entry.token === id)?.[0];
  }
}

/**
 * Where a variable's CSS name places it: a namespace and a class name. Pass 0
 * places everything but `--color-*`; pass 1 places only those.
 */
function placement(
  cssName: string,
  valueType: VariableType,
  pass: number,
): [Namespace, string] | undefined {
  if (!cssName.startsWith("--")) return undefined;
  const name = cssName.slice(2);
  const named = (
    prefix: string,
    ns: Namespace,
  ): [Namespace, string] | undefined => {
    if (!name.startsWith(prefix)) return undefined;
    const rest = name.slice(prefix.length);
    return validName(rest) ? [ns, rest] : undefined;
  };
  if (valueType === "color") {
    if (name.startsWith("color-")) {
      const rest = name.slice("color-".length);
      return pass === 1 && validName(rest) ? ["color", rest] : undefined;
    }
    return pass === 0 && validName(name) ? ["color", name] : undefined;
  }
  if (pass !== 0) return undefined;
  switch (valueType) {
    case "dimension":
      if (name === "radius") return ["radius", ""];
      return (
        named("spacing-", "spacing") ??
        named("radius-", "radius") ??
        named("text-", "text") ??
        named("leading-", "leading") ??
        named("tracking-", "tracking") ??
        named("container-", "container")
      );
    case "number":
      return (
        named("leading-", "leading") ?? named("font-weight-", "fontWeight")
      );
    case "fontWeight":
      return named("font-weight-", "fontWeight");
    case "fontFamily":
    case "string":
      return name.startsWith("font-weight-")
        ? undefined
        : named("font-", "font");
    case "typography":
      return named("text-", "text");
    case "shadow":
      if (name === "shadow") return ["shadow", ""];
      return named("shadow-", "shadow");
    default:
      return undefined;
  }
}

/** A variable's literal value in the given modes, following aliases. */
function resolve(
  library: Library,
  modes: Readonly<Record<string, string>>,
  id: string,
  depth: number,
): PropValue | undefined {
  if (depth > 16) return undefined;
  const variable = library.variables.find((v) => v.id === id);
  if (variable === undefined) return undefined;
  const collection = library.collections.find(
    (c) => c.id === variable.collectionId,
  );
  let value: Library["variables"][number]["values"][string] | undefined;
  if (collection !== undefined) {
    const mode = Object.hasOwn(modes, collection.id)
      ? (modes[collection.id] as string)
      : collection.defaultModeId;
    value = Object.hasOwn(variable.values, mode)
      ? variable.values[mode]
      : undefined;
  } else {
    const first = Object.keys(variable.values).sort(byCodeUnit)[0];
    value = first === undefined ? undefined : variable.values[first];
  }
  if (value === undefined) return undefined;
  switch (value.kind) {
    case "alias":
      return resolve(library, modes, value.variableId, depth + 1);
    case "color":
      return { kind: "color", value: value.value };
    case "dimension":
    case "number":
    case "fontWeight":
      return { kind: "number", value: value.value, unit: value.unit };
    case "string":
    case "fontFamily":
      return { kind: "string", value: value.value };
    case "boolean":
      return { kind: "bool", value: value.value };
    case "shadow":
      return { kind: "shadows", value: value.value };
    case "typography":
      return undefined;
  }
}
