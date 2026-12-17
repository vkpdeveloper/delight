import type { CanvasNode, StyleValue } from "./types";

/**
 * Artboard content is a design, not a program. Before a node becomes DOM, its
 * tag, attributes and styles are checked against allow lists so nothing in a
 * file can run script, load a page or reach outside the canvas.
 */

const HTML_TAGS = new Set([
  "div",
  "span",
  "p",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "a",
  "button",
  "img",
  "input",
  "textarea",
  "select",
  "option",
  "label",
  "ul",
  "ol",
  "li",
  "section",
  "header",
  "footer",
  "nav",
  "main",
  "article",
  "aside",
  "figure",
  "figcaption",
  "strong",
  "em",
  "b",
  "i",
  "u",
  "s",
  "small",
  "mark",
  "code",
  "pre",
  "blockquote",
  "hr",
  "br",
  "table",
  "thead",
  "tbody",
  "tfoot",
  "tr",
  "td",
  "th",
  "form",
  "fieldset",
  "legend",
  "details",
  "summary",
  "progress",
  "time",
  "abbr",
  "sup",
  "sub",
]);

const SVG_TAGS = new Set([
  "svg",
  "g",
  "path",
  "circle",
  "ellipse",
  "rect",
  "line",
  "polyline",
  "polygon",
]);

export const VOID_TAGS = new Set(["img", "input", "hr", "br"]);

const GLOBAL_ATTRS: Record<string, string> = {
  title: "title",
  role: "role",
  lang: "lang",
  dir: "dir",
};

const TAG_ATTRS: Record<string, Record<string, string>> = {
  a: { href: "href" },
  img: { src: "src", alt: "alt", width: "width", height: "height" },
  input: {
    type: "type",
    placeholder: "placeholder",
    value: "defaultValue",
    checked: "defaultChecked",
    disabled: "disabled",
    name: "name",
    min: "min",
    max: "max",
    step: "step",
  },
  textarea: {
    placeholder: "placeholder",
    value: "defaultValue",
    rows: "rows",
    cols: "cols",
    disabled: "disabled",
  },
  select: { disabled: "disabled", name: "name" },
  option: { value: "value", selected: "selected" },
  button: { type: "type", disabled: "disabled" },
  label: { for: "htmlFor" },
  td: { colspan: "colSpan", rowspan: "rowSpan" },
  th: { colspan: "colSpan", rowspan: "rowSpan", scope: "scope" },
  progress: { value: "value", max: "max" },
  time: { datetime: "dateTime" },
  details: { open: "open" },
};

const SVG_ATTRS: Record<string, string> = {
  viewbox: "viewBox",
  width: "width",
  height: "height",
  fill: "fill",
  stroke: "stroke",
  "stroke-width": "strokeWidth",
  "stroke-linecap": "strokeLinecap",
  "stroke-linejoin": "strokeLinejoin",
  "stroke-dasharray": "strokeDasharray",
  "fill-rule": "fillRule",
  "clip-rule": "clipRule",
  opacity: "opacity",
  d: "d",
  cx: "cx",
  cy: "cy",
  r: "r",
  rx: "rx",
  ry: "ry",
  x: "x",
  y: "y",
  x1: "x1",
  y1: "y1",
  x2: "x2",
  y2: "y2",
  points: "points",
  transform: "transform",
  xmlns: "xmlns",
};

const BOOLEAN_PROPS = new Set([
  "disabled",
  "defaultChecked",
  "selected",
  "open",
]);

export function safeTag(tag: string | undefined): string {
  const t = (tag ?? "div").toLowerCase();
  if (HTML_TAGS.has(t) || SVG_TAGS.has(t)) return t;
  return "div";
}

const SAFE_SCHEME = /^(https?:|mailto:|tel:)/i;
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

/** Links and image sources: web, mail and phone links, inline images, paths. */
export function safeUrl(value: string, allowImageData: boolean): string | null {
  // Browsers ignore whitespace and control characters inside a scheme.
  let compact = "";
  for (const ch of value) if (ch.charCodeAt(0) > 32) compact += ch;
  if (compact === "") return null;
  if (
    allowImageData &&
    /^data:image\/(png|jpe?g|gif|webp|avif|svg\+xml);/i.test(compact)
  ) {
    return value.trim();
  }
  if (SAFE_SCHEME.test(compact)) return value.trim();
  if (HAS_SCHEME.test(compact)) return null;
  return value.trim();
}

const URL_IN_CSS = /url\(\s*(['"]?)(.*?)\1\s*\)/gi;
const UNSAFE_CSS =
  /expression\s*\(|javascript:|vbscript:|-moz-binding|behavior\s*:|@import/i;

export function safeStyleValue(value: StyleValue): StyleValue | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (UNSAFE_CSS.test(value)) return null;
  for (const match of value.matchAll(URL_IN_CSS)) {
    if (safeUrl(match[2] ?? "", true) === null) return null;
  }
  return value;
}

export function safeStyle(
  style: Readonly<Record<string, StyleValue>> | undefined,
): Record<string, StyleValue> | undefined {
  if (!style) return undefined;
  const out: Record<string, StyleValue> = {};
  for (const key in style) {
    const value = style[key];
    if (value === undefined) continue;
    // Custom properties and camelCase longhands only; no behaviors.
    if (!/^(--[\w-]+|[a-zA-Z]+)$/.test(key)) continue;
    const safe = safeStyleValue(value);
    if (safe !== null) out[key] = safe;
  }
  return out;
}

/** React props for a node's own attributes. */
export function safeAttrs(
  node: Pick<CanvasNode, "tag" | "attrs">,
): Record<string, string | boolean> {
  const out: Record<string, string | boolean> = {};
  const attrs = node.attrs;
  if (!attrs) return out;
  const tag = safeTag(node.tag);
  const svg = SVG_TAGS.has(tag);
  const allowed = TAG_ATTRS[tag];
  for (const rawKey in attrs) {
    const raw = attrs[rawKey];
    if (raw === undefined) continue;
    const key = rawKey.toLowerCase();
    if (key.startsWith("on")) continue;
    let prop: string | undefined;
    if (key.startsWith("aria-")) prop = key;
    else if (svg) prop = SVG_ATTRS[key];
    else prop = allowed?.[key] ?? GLOBAL_ATTRS[key];
    if (!prop) continue;
    if (prop === "href" || prop === "src") {
      const url = safeUrl(raw, prop === "src");
      if (url === null) continue;
      out[prop] = url;
      continue;
    }
    if (BOOLEAN_PROPS.has(prop)) {
      out[prop] = raw !== "false";
      continue;
    }
    out[prop] = raw;
  }
  if (tag === "img") {
    out.decoding = "async";
    out.draggable = "false";
  }
  return out;
}
