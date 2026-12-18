// Measures a drawn artboard: every node's box and scroll size, the colors
// its own text was drawn in, and the fonts that text used. The runtime turns
// these numbers into findings, so nothing here decides what is wrong.

import type { NodeId } from "@delight/protocol";
import { colorReader, over, WHITE } from "./color";
import type { NodeMetrics, Rgba, TextSample } from "./types";

export interface Measurements {
  /** The artboard's drawn height, at least its saved height. */
  height: number;
  nodes: NodeMetrics[];
  text: TextSample[];
  fonts: string[];
}

const GENERIC_FAMILIES = new Set([
  "serif",
  "sans-serif",
  "monospace",
  "cursive",
  "fantasy",
  "system-ui",
  "ui-serif",
  "ui-sans-serif",
  "ui-monospace",
  "ui-rounded",
  "math",
  "emoji",
  "fangsong",
]);

function round(value: number): number {
  return Math.round(value * 100) / 100;
}

/** The first family of a computed `font-family`, without quotes. */
export function firstFamily(fontFamily: string): string {
  const first = fontFamily.split(",")[0] ?? "";
  return first.trim().replace(/^["']|["']$/g, "");
}

/** The families the document has loaded as web fonts. */
function loadedFamilies(doc: Document): Set<string> {
  const loaded = new Set<string>();
  const fonts = (doc as Document & { fonts?: FontFaceSet }).fonts;
  if (!fonts) return loaded;
  try {
    fonts.forEach((face) => {
      if (face.status === "loaded") loaded.add(firstFamily(face.family));
    });
  } catch {
    // Some engines don't let a font set be iterated; report families as is.
  }
  return loaded;
}

/** How a family was drawn: a web font, a generic family, or not loaded. */
export function describeFamily(family: string, loaded: Set<string>): string {
  if (loaded.has(family)) return family;
  if (GENERIC_FAMILIES.has(family.toLowerCase())) return `${family} (generic)`;
  return `${family} (not loaded)`;
}

/** The text a node draws itself, not its children's. */
export function ownText(element: Element): string {
  let text = "";
  for (const child of Array.from(element.childNodes)) {
    if (child.nodeType === 3) text += child.textContent ?? "";
  }
  return text.replace(/\s+/g, " ").trim();
}

function nodeIdOf(element: Element | null | undefined): NodeId | undefined {
  const id = element?.getAttribute("data-node-id");
  return id ? (id as NodeId) : undefined;
}

/** Measures every node under `root`, the artboard's element. */
export function measure(root: HTMLElement, savedHeight: number): Measurements {
  const doc = root.ownerDocument;
  const view = doc.defaultView;
  if (!view) throw new Error("The artboard isn't in a window.");
  const style = (element: Element) => view.getComputedStyle(element);
  const color = colorReader(doc);
  const origin = root.getBoundingClientRect();
  const loaded = loadedFamilies(doc);

  const nodes: NodeMetrics[] = [];
  const text: TextSample[] = [];
  const fonts = new Set<string>();
  const seen = new Set<string>();

  for (const element of Array.from(
    root.querySelectorAll<HTMLElement>("[data-node-id]"),
  )) {
    const nodeId = nodeIdOf(element);
    if (!nodeId || seen.has(nodeId)) continue;
    seen.add(nodeId);
    const computed = style(element);
    const rect = element.getBoundingClientRect();
    const parent = element.parentElement?.closest("[data-node-id]");
    const parentId =
      parent && root.contains(parent) ? nodeIdOf(parent) : undefined;
    const shown =
      computed.display !== "none" &&
      computed.visibility !== "hidden" &&
      element.getClientRects().length > 0;
    nodes.push({
      nodeId,
      ...(parentId ? { parentId } : {}),
      x: round(rect.left - origin.left),
      y: round(rect.top - origin.top),
      width: round(rect.width),
      height: round(rect.height),
      clientWidth: element.clientWidth,
      clientHeight: element.clientHeight,
      scrollWidth: element.scrollWidth,
      scrollHeight: element.scrollHeight,
      overflowX: computed.overflowX || "visible",
      overflowY: computed.overflowY || "visible",
      textOverflow: computed.textOverflow || "clip",
      outOfFlow:
        computed.position === "absolute" || computed.position === "fixed",
      shown,
    });

    const words = ownText(element);
    if (!shown || words === "") continue;
    const family = firstFamily(computed.fontFamily);
    if (family) fonts.add(describeFamily(family, loaded));
    text.push({
      nodeId,
      text: words.slice(0, 200),
      ...drawnColors(element, root, style, color),
      fontSize: Number.parseFloat(computed.fontSize) || 16,
      fontWeight: Number.parseFloat(computed.fontWeight) || 400,
    });
  }

  const height = Math.max(
    savedHeight,
    Math.ceil(origin.height),
    root.scrollHeight,
  );
  return { height, nodes, text, fonts: [...fonts].sort() };
}

/**
 * The text's color and the background it sits on: every background from
 * the document down to the element, painted in order over white. Opacity
 * on the way down fades the text too.
 */
export function drawnColors(
  element: Element,
  root: Element,
  style: (element: Element) => CSSStyleDeclaration,
  color: (value: string) => Rgba,
): Pick<TextSample, "color" | "background" | "backgroundKnown"> {
  const chain: Element[] = [];
  for (let at: Element | null = element; at; at = at.parentElement) {
    chain.push(at);
  }
  chain.reverse();
  let background = WHITE;
  let backgroundKnown = true;
  let opacity = 1;
  for (const at of chain) {
    const computed = style(at);
    if (computed.backgroundImage && computed.backgroundImage !== "none") {
      backgroundKnown = false;
    }
    background = over(color(computed.backgroundColor), background);
    const own = Number.parseFloat(computed.opacity);
    if (Number.isFinite(own) && (at === root || root.contains(at))) {
      opacity *= own;
    }
  }
  const text = color(style(element).color);
  return {
    color: { ...text, a: text.a * opacity },
    background,
    backgroundKnown,
  };
}
