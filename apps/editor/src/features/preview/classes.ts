// Maps a node's registered properties to Tailwind classes, so the preview
// draws real React elements styled the way the design exports. This is the
// stand-in for @delight/tailwind (W1-05): Wave 2 can swap in its mapping
// behind the same `nodeClasses` signature.

import {
  type Library,
  type Node,
  type PropValue,
  propKeyBase,
  propKeyBreakpoint,
  propKeySpec,
  type Variable,
  type VariableType,
} from "@delight/protocol";
import {
  lengthCss,
  safeCssValue,
  shadowsCss,
  themeKey,
  TYPOGRAPHY_PARTS,
} from "./tokens";

/** What a node's classes depend on besides its own properties. */
export interface ClassContext {
  library: Library;
  /** The parent's base layout, for nodes that fill their parent. */
  parent?: { layout?: string; direction?: string };
  /** Whether any child is absolutely positioned. */
  hasAbsoluteChild?: boolean;
}

/** A value made safe for Tailwind's arbitrary `[...]` syntax. */
export function arbitrary(value: string): string | undefined {
  const safe = safeCssValue(value);
  if (safe === undefined || /[[\]`]/.test(safe)) return undefined;
  return safe.trim().replace(/\s+/g, "_");
}

function variableFor(
  library: Library,
  value: PropValue,
  types: readonly VariableType[],
): Variable | undefined {
  if (value.kind !== "token") return undefined;
  const variable = library.variables.find(
    (item) => item.id === value.variableId,
  );
  if (!variable || !types.includes(variable.type)) return undefined;
  if (!/^--[A-Za-z0-9_-]+$/.test(variable.cssName)) return undefined;
  return variable;
}

function stringOf(value: PropValue | undefined): string | undefined {
  return value?.kind === "string" ? value.value : undefined;
}

/** A length utility such as `gap-[24px]`, or `gap-(--space-card)` for a token. */
function lengthClass(
  prefix: string,
  value: PropValue,
  library: Library,
  hint = "",
): string | undefined {
  if (value.kind === "number") {
    const css = arbitrary(lengthCss(value.value, value.unit));
    return css === undefined ? undefined : `${prefix}-[${css}]`;
  }
  const variable = variableFor(library, value, ["dimension", "number"]);
  return variable ? `${prefix}-(${hint}${variable.cssName})` : undefined;
}

/** A color utility such as `bg-[#4f46e5]`, or `bg-primary` for a token. */
function colorClass(
  prefix: string,
  value: PropValue,
  library: Library,
): string | undefined {
  if (value.kind === "color") {
    const css = arbitrary(value.value);
    return css === undefined ? undefined : `${prefix}-[${css}]`;
  }
  const variable = variableFor(library, value, ["color"]);
  return variable ? `${prefix}-${themeKey(variable)}` : undefined;
}

const ALIGN_ITEMS: Record<string, string> = {
  start: "items-start",
  center: "items-center",
  end: "items-end",
  stretch: "items-stretch",
  baseline: "items-baseline",
};

const JUSTIFY: Record<string, string> = {
  start: "justify-start",
  center: "justify-center",
  end: "justify-end",
  between: "justify-between",
  around: "justify-around",
  evenly: "justify-evenly",
};

const TEXT_ALIGN: Record<string, string> = {
  left: "text-left",
  center: "text-center",
  right: "text-right",
  justify: "text-justify",
};

const TEXT_WRAP: Record<string, string> = {
  wrap: "text-wrap",
  nowrap: "text-nowrap",
  balance: "text-balance",
  truncate: "truncate",
};

const OBJECT_FIT: Record<string, string> = {
  cover: "object-cover",
  contain: "object-contain",
  fill: "object-fill",
  none: "object-none",
};

/** Whether a node is taken out of flow at any width. */
export function isAbsolute(node: Node): boolean {
  return Object.entries(node.props).some(
    ([key, value]) =>
      propKeyBase(key) === "position" && stringOf(value) === "absolute",
  );
}

/** The classes for one property at one breakpoint, without the prefix. */
function propertyClasses(
  node: Node,
  key: string,
  value: PropValue,
  context: ClassContext,
): string[] {
  const { library } = context;
  const base = propKeyBase(key);
  const breakpoint = propKeyBreakpoint(key);
  const sibling = (name: string) =>
    node.props[breakpoint ? `${breakpoint}:${name}` : name];
  const parentLayout = context.parent?.layout ?? "none";
  const parentDirection = context.parent?.direction ?? "row";
  const one = (item: string | undefined) => (item ? [item] : []);

  switch (base) {
    case "x":
      return isAbsolute(node) ? one(lengthClass("left", value, library)) : [];
    case "y":
      return isAbsolute(node) ? one(lengthClass("top", value, library)) : [];
    case "width": {
      const mode = stringOf(sibling("widthMode"));
      return mode === "hug" || mode === "fill"
        ? []
        : one(lengthClass("w", value, library));
    }
    case "height": {
      const mode = stringOf(sibling("heightMode"));
      return mode === "hug" || mode === "fill"
        ? []
        : one(lengthClass("h", value, library));
    }
    case "minWidth":
      return one(lengthClass("min-w", value, library));
    case "maxWidth":
      return one(lengthClass("max-w", value, library));
    case "minHeight":
      return one(lengthClass("min-h", value, library));
    case "maxHeight":
      return one(lengthClass("max-h", value, library));
    case "widthMode": {
      const mode = stringOf(value);
      if (mode === "hug") return ["w-fit"];
      if (mode !== "fill") return [];
      if (parentLayout === "flex" && parentDirection === "row") {
        return ["min-w-0", "flex-1"];
      }
      if (parentLayout === "flex") return ["self-stretch"];
      return ["w-full"];
    }
    case "heightMode": {
      const mode = stringOf(value);
      if (mode === "hug") return ["h-fit"];
      if (mode !== "fill") return [];
      if (parentLayout === "flex" && parentDirection === "column") {
        return ["min-h-0", "flex-1"];
      }
      if (parentLayout === "flex") return ["self-stretch"];
      return ["h-full"];
    }
    case "rotation":
      return value.kind === "number" ? [`rotate-[${value.value}deg]`] : [];
    case "position": {
      const position = stringOf(value);
      if (position === "absolute") return ["absolute"];
      return breakpoint ? ["static"] : [];
    }
    case "layout": {
      const layout = stringOf(value);
      if (layout === "flex") return ["flex"];
      if (layout === "grid") return ["grid"];
      return breakpoint ? ["block"] : [];
    }
    case "direction":
      return stringOf(value) === "column" ? ["flex-col"] : ["flex-row"];
    case "wrap":
      if (value.kind !== "bool") return [];
      if (value.value) return ["flex-wrap"];
      return breakpoint ? ["flex-nowrap"] : [];
    case "gap":
      return one(lengthClass("gap", value, library));
    case "rowGap":
      return one(lengthClass("gap-y", value, library));
    case "columnGap":
      return one(lengthClass("gap-x", value, library));
    case "paddingTop":
      return one(lengthClass("pt", value, library));
    case "paddingRight":
      return one(lengthClass("pr", value, library));
    case "paddingBottom":
      return one(lengthClass("pb", value, library));
    case "paddingLeft":
      return one(lengthClass("pl", value, library));
    case "alignItems":
      return one(ALIGN_ITEMS[stringOf(value) ?? ""]);
    case "justifyContent":
      return one(JUSTIFY[stringOf(value) ?? ""]);
    case "gridColumns":
    case "gridRows": {
      if (value.kind !== "number") return [];
      const count = Math.round(value.value);
      if (count < 1 || count > 64) return [];
      return [
        base === "gridColumns" ? `grid-cols-${count}` : `grid-rows-${count}`,
      ];
    }
    case "clip":
      if (value.kind !== "bool") return [];
      if (value.value) return ["overflow-hidden"];
      return breakpoint ? ["overflow-visible"] : [];
    case "fill":
      return one(colorClass("bg", value, library));
    case "stroke": {
      const color = colorClass("border", value, library);
      if (!color) return [];
      return sibling("strokeWidth")
        ? ["border-solid", color]
        : ["border", "border-solid", color];
    }
    case "strokeWidth":
      return one(lengthClass("border", value, library, "length:"));
    case "radius":
      return one(lengthClass("rounded", value, library));
    case "opacity": {
      if (value.kind === "number") {
        const amount =
          value.unit === "percent" ? value.value / 100 : value.value;
        const clamped = Math.min(1, Math.max(0, amount));
        return [`opacity-[${clamped}]`];
      }
      const variable = variableFor(library, value, ["number"]);
      return variable ? [`opacity-(${variable.cssName})`] : [];
    }
    case "shadow": {
      if (value.kind === "shadows") {
        const css = arbitrary(shadowsCss(value.value));
        return css === undefined ? [] : [`shadow-[${css}]`];
      }
      const variable = variableFor(library, value, ["shadow"]);
      return variable ? [`shadow-${themeKey(variable)}`] : [];
    }
    case "color":
      return one(colorClass("text", value, library));
    case "fontFamily": {
      if (value.kind === "string") {
        const css = arbitrary(value.value);
        return css === undefined ? [] : [`font-[family-name:${css}]`];
      }
      const family = variableFor(library, value, ["fontFamily"]);
      if (family) return [`font-${themeKey(family)}`];
      const text = variableFor(library, value, ["string"]);
      return text ? [`font-(family-name:${text.cssName})`] : [];
    }
    case "fontWeight": {
      if (value.kind === "number") return [`font-[${Math.round(value.value)}]`];
      const variable = variableFor(library, value, ["fontWeight", "number"]);
      return variable ? [`font-(${variable.cssName})`] : [];
    }
    case "fontSize":
      return one(lengthClass("text", value, library, "length:"));
    case "lineHeight": {
      if (value.kind === "number") {
        const css = arbitrary(
          value.unit === "none"
            ? String(value.value)
            : lengthCss(value.value, value.unit),
        );
        return css === undefined ? [] : [`leading-[${css}]`];
      }
      return one(lengthClass("leading", value, library));
    }
    case "letterSpacing":
      return one(lengthClass("tracking", value, library));
    case "textAlign":
      return one(TEXT_ALIGN[stringOf(value) ?? ""]);
    case "textWrap":
      return one(TEXT_WRAP[stringOf(value) ?? ""]);
    case "textStyle": {
      const variable = variableFor(library, value, ["typography"]);
      if (!variable) return [];
      const name = variable.cssName;
      const classes: string[] = [];
      for (const [, suffix] of TYPOGRAPHY_PARTS) {
        const part = `${name}-${suffix}`;
        if (suffix === "font-family")
          classes.push(`font-(family-name:${part})`);
        else if (suffix === "font-weight") classes.push(`font-(${part})`);
        else if (suffix === "font-size") classes.push(`text-(length:${part})`);
        else if (suffix === "line-height") classes.push(`leading-(${part})`);
        else classes.push(`tracking-(${part})`);
      }
      return classes;
    }
    case "objectFit":
      return one(OBJECT_FIT[stringOf(value) ?? ""]);
    case "objectPosition": {
      const position = stringOf(value);
      const css = position === undefined ? undefined : arbitrary(position);
      return css === undefined ? [] : [`object-[${css}]`];
    }
    default:
      return [];
  }
}

/**
 * The Tailwind classes for a node: one or more per registered property, with
 * the breakpoint prefix kept (`md:gap-[24px]`). Unknown keys and values that
 * do not fit their property are skipped, never guessed at.
 */
export function nodeClasses(node: Node, context: ClassContext): string[] {
  if (node.kind === "group") return ["contents"];
  const classes: string[] = [];
  if (context.hasAbsoluteChild && !isAbsolute(node)) classes.push("relative");
  if (node.kind === "shape") {
    const shape = stringOf(node.props.shapeType);
    if (shape === "ellipse") classes.push("rounded-full");
  }
  for (const [key, value] of Object.entries(node.props)) {
    if (!propKeySpec(key)) continue;
    const breakpoint = propKeyBreakpoint(key);
    const prefix = breakpoint ? `${breakpoint}:` : "";
    for (const item of propertyClasses(node, key, value, context)) {
      classes.push(`${prefix}${item}`);
    }
  }
  return [...new Set(classes)];
}
