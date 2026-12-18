// Turns protocol nodes into the canvas's own node records. The canvas draws
// real HTML with inline styles, so each registered property becomes the CSS
// it stands for, with tokens resolved in the artboard's modes. Breakpoint
// keys (`md:gap`) are left to Preview; the canvas shows the base design.

import type { CanvasNode, StyleValue } from "@delight/canvas";
import type { Artboard, Library, Node, PropValue } from "@delight/protocol";
import { DEFAULT_SLOT, propKeyBreakpoint } from "@delight/protocol";
import {
  effectiveModes,
  lengthCss,
  numberCss,
  resolvedValueCss,
  resolveVariable,
  safeCssValue,
  shadowsCss,
  TYPOGRAPHY_PARTS,
} from "@/features/preview/tokens";
import type { ModeChoice } from "@/features/preview/types";
import {
  HOST_STYLE_KEYS,
  instanceClassName,
  instanceDefinition,
  instanceIsInline,
} from "./instance-drawing";

type Style = Record<string, StyleValue>;

interface ParentLayout {
  layout?: string;
  direction?: string;
}

export interface StyleContext {
  library: Library;
  modes: ModeChoice;
  parent?: ParentLayout;
  hasAbsoluteChild: boolean;
  /** The parent is a linked instance, so this node fills one of its slots. */
  inInstance?: boolean;
}

const SAFE_TAGS = new Set([
  "div",
  "section",
  "article",
  "header",
  "footer",
  "main",
  "nav",
  "aside",
  "ul",
  "ol",
  "li",
  "p",
  "span",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "label",
  "figure",
  "figcaption",
  "blockquote",
  "strong",
  "em",
  "small",
  "form",
  "fieldset",
]);

const ALIGN: Record<string, string> = {
  start: "flex-start",
  center: "center",
  end: "flex-end",
  stretch: "stretch",
  baseline: "baseline",
};

const JUSTIFY: Record<string, string> = {
  start: "flex-start",
  center: "center",
  end: "flex-end",
  between: "space-between",
  around: "space-around",
  evenly: "space-evenly",
};

function stringOf(value: PropValue | undefined): string | undefined {
  return value?.kind === "string" ? value.value : undefined;
}

function boolOf(value: PropValue | undefined): boolean | undefined {
  return value?.kind === "bool" ? value.value : undefined;
}

/** The modes an artboard's tokens resolve in. */
export function artboardModes(
  library: Library,
  artboard: Artboard,
): ModeChoice {
  return effectiveModes(library, artboard.modes ?? {});
}

/** A token's CSS value in the given modes. */
function tokenCss(value: PropValue, ctx: StyleContext): string | undefined {
  if (value.kind !== "token") return undefined;
  const resolved = resolveVariable(ctx.library, value.variableId, ctx.modes);
  if (!resolved) return undefined;
  const css = resolvedValueCss(resolved);
  return css === undefined ? undefined : safeCssValue(css);
}

/**
 * A length. Pixel values stay numbers so the canvas can read and move
 * absolutely placed layers.
 */
function length(
  value: PropValue | undefined,
  ctx: StyleContext,
): StyleValue | undefined {
  if (!value) return undefined;
  if (value.kind === "number") {
    if (!Number.isFinite(value.value)) return undefined;
    if (value.unit === "px" || value.unit === "none") return value.value;
    return lengthCss(value.value, value.unit);
  }
  return tokenCss(value, ctx);
}

function color(
  value: PropValue | undefined,
  ctx: StyleContext,
): string | undefined {
  if (!value) return undefined;
  if (value.kind === "color" || value.kind === "string") {
    return safeCssValue(value.value);
  }
  return tokenCss(value, ctx);
}

/** Inline styles for one node's base properties. */
export function nodeStyle(node: Node, ctx: StyleContext): Style {
  const style: Style = { boxSizing: "border-box" };
  if (node.kind === "group") return { display: "contents" };

  // Base keys only: a breakpoint key changes the design at other widths.
  const props: Record<string, PropValue> = {};
  for (const [key, value] of Object.entries(node.props)) {
    if (propKeyBreakpoint(key)) continue;
    props[key] = value;
  }
  const get = (key: string) => props[key];

  const absolute = stringOf(get("position")) === "absolute";
  if (absolute) {
    style.position = "absolute";
    const left = length(get("x"), ctx);
    const top = length(get("y"), ctx);
    style.left = left ?? 0;
    style.top = top ?? 0;
  } else if (ctx.hasAbsoluteChild) {
    style.position = "relative";
  }

  const parentLayout = ctx.parent?.layout ?? "none";
  const parentDirection = ctx.parent?.direction ?? "row";

  const widthMode = stringOf(get("widthMode"));
  if (widthMode === "hug") style.width = "fit-content";
  else if (widthMode === "fill") {
    if (parentLayout === "flex" && parentDirection === "row") {
      style.flex = "1 1 0%";
      style.minWidth = 0;
    } else if (parentLayout === "flex") style.alignSelf = "stretch";
    else style.width = "100%";
  } else {
    const width = length(get("width"), ctx);
    if (width !== undefined) style.width = width;
  }

  const heightMode = stringOf(get("heightMode"));
  if (heightMode === "hug") style.height = "fit-content";
  else if (heightMode === "fill") {
    if (parentLayout === "flex" && parentDirection === "column") {
      style.flex = "1 1 0%";
      style.minHeight = 0;
    } else if (parentLayout === "flex") style.alignSelf = "stretch";
    else style.height = "100%";
  } else {
    const height = length(get("height"), ctx);
    if (height !== undefined) style.height = height;
  }

  for (const [key, cssKey] of [
    ["minWidth", "minWidth"],
    ["maxWidth", "maxWidth"],
    ["minHeight", "minHeight"],
    ["maxHeight", "maxHeight"],
    ["gap", "gap"],
    ["rowGap", "rowGap"],
    ["columnGap", "columnGap"],
    ["paddingTop", "paddingTop"],
    ["paddingRight", "paddingRight"],
    ["paddingBottom", "paddingBottom"],
    ["paddingLeft", "paddingLeft"],
    ["radius", "borderRadius"],
    ["fontSize", "fontSize"],
    ["letterSpacing", "letterSpacing"],
  ] as const) {
    const value = length(get(key), ctx);
    if (value !== undefined) style[cssKey] = value;
  }

  const layout = stringOf(get("layout"));
  if (layout === "flex") {
    style.display = "flex";
    style.flexDirection =
      stringOf(get("direction")) === "column" ? "column" : "row";
    if (boolOf(get("wrap"))) style.flexWrap = "wrap";
  } else if (layout === "grid") {
    style.display = "grid";
    for (const [key, cssKey] of [
      ["gridColumns", "gridTemplateColumns"],
      ["gridRows", "gridTemplateRows"],
    ] as const) {
      const value = get(key);
      if (value?.kind !== "number") continue;
      const count = Math.round(value.value);
      if (count >= 1 && count <= 64) {
        style[cssKey] = `repeat(${count}, minmax(0, 1fr))`;
      }
    }
  }
  const align = ALIGN[stringOf(get("alignItems")) ?? ""];
  if (align) style.alignItems = align;
  const justify = JUSTIFY[stringOf(get("justifyContent")) ?? ""];
  if (justify) style.justifyContent = justify;

  if (boolOf(get("clip"))) style.overflow = "hidden";

  const fill = color(get("fill"), ctx);
  if (fill !== undefined) style.background = fill;

  const stroke = color(get("stroke"), ctx);
  if (stroke !== undefined) {
    style.borderStyle = "solid";
    style.borderColor = stroke;
    style.borderWidth = length(get("strokeWidth"), ctx) ?? 1;
  }

  if (node.kind === "shape" && stringOf(get("shapeType")) === "ellipse") {
    style.borderRadius = "9999px";
  }

  const opacity = get("opacity");
  if (opacity?.kind === "number") {
    const amount =
      opacity.unit === "percent" ? opacity.value / 100 : opacity.value;
    style.opacity = Math.min(1, Math.max(0, amount));
  } else if (opacity) {
    const css = tokenCss(opacity, ctx);
    if (css !== undefined) style.opacity = css;
  }

  const shadow = get("shadow");
  if (shadow?.kind === "shadows") {
    const css = safeCssValue(shadowsCss(shadow.value));
    if (css !== undefined) style.boxShadow = css;
  } else if (shadow) {
    const css = tokenCss(shadow, ctx);
    if (css !== undefined) style.boxShadow = css;
  }

  const rotation = get("rotation");
  if (rotation?.kind === "number" && rotation.value !== 0) {
    style.transform = `rotate(${rotation.value}deg)`;
  }

  const textColor = color(get("color"), ctx);
  if (textColor !== undefined) style.color = textColor;

  const family = get("fontFamily");
  if (family?.kind === "string") {
    const css = safeCssValue(family.value);
    if (css !== undefined) style.fontFamily = css;
  } else if (family) {
    const css = tokenCss(family, ctx);
    if (css !== undefined) style.fontFamily = css;
  }

  const weight = get("fontWeight");
  if (weight?.kind === "number") style.fontWeight = Math.round(weight.value);
  else if (weight) {
    const css = tokenCss(weight, ctx);
    if (css !== undefined) style.fontWeight = css;
  }

  const lineHeight = get("lineHeight");
  if (lineHeight?.kind === "number") {
    style.lineHeight =
      lineHeight.unit === "none"
        ? String(lineHeight.value)
        : numberCss(lineHeight.value, lineHeight.unit);
  } else if (lineHeight) {
    const css = tokenCss(lineHeight, ctx);
    if (css !== undefined) style.lineHeight = css;
  }

  const textStyle = get("textStyle");
  if (textStyle?.kind === "token") {
    const resolved = resolveVariable(
      ctx.library,
      textStyle.variableId,
      ctx.modes,
    );
    if (resolved?.kind === "typography") {
      for (const [field] of TYPOGRAPHY_PARTS) {
        if (style[field] !== undefined) continue;
        const css = typographyPartCss(resolved[field], field, ctx);
        if (css !== undefined) style[field] = css;
      }
    }
  }

  const textAlign = stringOf(get("textAlign"));
  if (textAlign && ["left", "center", "right", "justify"].includes(textAlign)) {
    style.textAlign = textAlign;
  }
  const textWrap = stringOf(get("textWrap"));
  if (textWrap === "nowrap") style.whiteSpace = "nowrap";
  else if (textWrap === "balance") style.textWrap = "balance";
  else if (textWrap === "truncate") {
    style.overflow = "hidden";
    style.textOverflow = "ellipsis";
    style.whiteSpace = "nowrap";
  }
  if (node.kind === "text" && style.whiteSpace === undefined) {
    style.whiteSpace = "pre-wrap";
  }

  if (node.kind === "image") {
    if (style.background === undefined) {
      style.background =
        "repeating-linear-gradient(45deg, rgb(127 127 127 / 0.14) 0 8px, rgb(127 127 127 / 0.06) 8px 16px)";
    }
    const fit = stringOf(get("objectFit"));
    if (fit) style.backgroundSize = fit === "fill" ? "100% 100%" : fit;
  }

  return style;
}

/**
 * Inline styles for a linked instance's own element: only its place in the
 * layout, since the component's rendering inside it carries every other
 * style. It lays its one child, the component's root, out as a column, and
 * sits in a line of text when that root does.
 */
export function instanceStyle(node: Node, ctx: StyleContext): Style {
  const full = nodeStyle(node, ctx);
  const style: Style = {};
  for (const key of HOST_STYLE_KEYS) {
    const value = full[key];
    if (value !== undefined) style[key] = value;
  }
  const definition = instanceDefinition(ctx.library, node);
  const inline = definition
    ? instanceIsInline(
        definition,
        instanceClassName(definition, node, ctx.library, ctx.hasAbsoluteChild),
      )
    : false;
  style.display = inline ? "inline-flex" : "flex";
  style.flexDirection = "column";
  return style;
}

/** One field of a type style: a literal or another token. */
function typographyPartCss(
  value: PropValue,
  field: string,
  ctx: StyleContext,
): string | undefined {
  switch (value.kind) {
    case "token":
      return tokenCss(value, ctx);
    case "number":
      if (field === "fontWeight") return String(Math.round(value.value));
      if (field === "lineHeight") return numberCss(value.value, value.unit);
      return lengthCss(value.value, value.unit);
    case "string":
      return safeCssValue(value.value);
    default:
      return undefined;
  }
}

function nodeTag(node: Node): string {
  const tag = stringOf(node.props.tag);
  if (tag && SAFE_TAGS.has(tag)) return tag;
  if (node.kind === "text") return "p";
  return "div";
}

function nodeAttrs(node: Node): Record<string, string> | undefined {
  const attrs: Record<string, string> = {};
  const aria = stringOf(node.props.ariaLabel);
  if (aria) attrs["aria-label"] = aria;
  if (node.kind === "image") {
    const alt = stringOf(node.props.alt);
    attrs.role = "img";
    attrs["aria-label"] = alt || node.name;
  }
  return Object.keys(attrs).length > 0 ? attrs : undefined;
}

function textOf(node: Node): string | undefined {
  if (node.kind !== "text") return undefined;
  return stringOf(node.props.content) ?? "";
}

/** The canvas record for one protocol node. */
export function toCanvasNode(
  node: Node,
  parentId: string,
  ctx: StyleContext,
): Omit<CanvasNode, "children"> {
  const record: Omit<CanvasNode, "children"> = {
    id: node.id,
    kind:
      node.kind === "text"
        ? "text"
        : node.kind === "instance"
          ? "instance"
          : "element",
    name: node.name,
    parentId,
    tag: node.kind === "instance" ? "div" : nodeTag(node),
    style:
      node.kind === "instance"
        ? instanceStyle(node, ctx)
        : nodeStyle(node, ctx),
  };
  if (ctx.inInstance) record.slot = node.slot ?? DEFAULT_SLOT;
  const text = textOf(node);
  if (text !== undefined) record.text = text;
  const attrs = nodeAttrs(node);
  if (attrs) record.attrs = attrs;
  if (!node.visible) record.hidden = true;
  if (node.locked) record.locked = true;
  if (node.instance) {
    record.componentId = node.instance.componentId;
    record.props = {
      ...node.instance.variants,
      ...node.instance.props,
    };
  }
  return record;
}

/** The canvas record for an artboard. */
export function toCanvasArtboard(
  artboard: Artboard,
  background: string | undefined,
): Omit<CanvasNode, "children"> {
  const record: Omit<CanvasNode, "children"> = {
    id: artboard.id,
    kind: "artboard",
    name: artboard.name,
    parentId: null,
    frame: {
      x: artboard.x,
      y: artboard.y,
      width: artboard.width,
      height: artboard.height,
    },
  };
  if (background !== undefined) record.style = { background };
  if (artboard.locked) record.locked = true;
  return record;
}
