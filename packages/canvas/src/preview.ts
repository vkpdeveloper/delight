import type { NodeId, Size } from "./types";

/**
 * Cached pictures of artboards, drawn on the overview layer when an artboard
 * is too far away or too small to be worth real DOM.
 *
 * A picture is built from a mounted artboard: the canvas reads each
 * element's box, background, border and text runs (bounded and spread over
 * idle time), then draws them into a small offscreen bitmap. It needs no
 * server and no headless browser, and the cache keeps total bitmap memory
 * under a limit by dropping the least recently drawn pictures.
 */

export type DisplayItem =
  | {
      kind: "box";
      x: number;
      y: number;
      w: number;
      h: number;
      fill: string | null;
      stroke: string | null;
      strokeWidth: number;
      radius: number;
    }
  | { kind: "text"; x: number; y: number; w: number; h: number; color: string }
  | {
      kind: "image";
      x: number;
      y: number;
      w: number;
      h: number;
      image: HTMLImageElement;
    };

export type PreviewSurface = HTMLCanvasElement | OffscreenCanvas;

export interface PreviewEntry {
  surface: PreviewSurface;
  width: number;
  height: number;
  bytes: number;
  /** The artboard version the picture was taken at. */
  version: number;
  lastUsed: number;
}

export class PreviewCache {
  private readonly entries = new Map<NodeId, PreviewEntry>();
  private total = 0;
  maxBytes: number;

  constructor(maxBytes = 64 * 1024 * 1024) {
    this.maxBytes = maxBytes;
  }

  get bytes(): number {
    return this.total;
  }

  get count(): number {
    return this.entries.size;
  }

  get(id: NodeId, now: number): PreviewEntry | undefined {
    const entry = this.entries.get(id);
    if (entry) entry.lastUsed = now;
    return entry;
  }

  /** The artboards that have a picture. */
  ids(): IterableIterator<NodeId> {
    return this.entries.keys();
  }

  peek(id: NodeId): PreviewEntry | undefined {
    return this.entries.get(id);
  }

  set(id: NodeId, entry: PreviewEntry): void {
    this.delete(id);
    this.entries.set(id, entry);
    this.total += entry.bytes;
    this.evict(id);
  }

  delete(id: NodeId): void {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.total -= entry.bytes;
    this.entries.delete(id);
    releaseSurface(entry.surface);
  }

  clear(): void {
    for (const entry of this.entries.values()) releaseSurface(entry.surface);
    this.entries.clear();
    this.total = 0;
  }

  /** Drop the least recently used pictures until under the limit. */
  evict(keep?: NodeId): void {
    if (this.total <= this.maxBytes) return;
    const byAge = [...this.entries.entries()].sort(
      (a, b) => a[1].lastUsed - b[1].lastUsed,
    );
    for (const [id] of byAge) {
      if (this.total <= this.maxBytes) break;
      if (id !== keep) this.delete(id);
    }
  }
}

function releaseSurface(surface: PreviewSurface): void {
  // Shrinking the backing store frees the bitmap memory right away.
  surface.width = 0;
  surface.height = 0;
}

const TRANSPARENT = /^(transparent|rgba\([^)]*,\s*0\)|#0000|#00000000)$/i;

function isVisibleColor(color: string): boolean {
  return color !== "" && !TRANSPARENT.test(color.replace(/\s+/g, " ").trim());
}

/**
 * Read an artboard's boxes and text runs. A generator, so the caller can stop
 * between slices when its idle time runs out; it yields every `slice`
 * elements and returns the items.
 */
export function* captureDisplayList(
  artboardEl: HTMLElement,
  artboardSize: Size,
  maxItems = 2500,
  slice = 150,
): Generator<undefined, DisplayItem[], undefined> {
  const items: DisplayItem[] = [];
  const root = artboardEl.getBoundingClientRect();
  const scale = root.width > 0 ? root.width / artboardSize.width : 1;
  const range = document.createRange();
  const stack: Element[] = [];
  pushChildren(artboardEl, stack);
  let visited = 0;
  while (stack.length > 0 && items.length < maxItems) {
    const el = stack.pop();
    if (!el) break;
    visited++;
    if (visited % slice === 0) yield;
    const cs = getComputedStyle(el);
    if (
      cs.display === "none" ||
      cs.visibility === "hidden" ||
      cs.opacity === "0"
    ) {
      continue;
    }
    const r = el.getBoundingClientRect();
    const x = (r.left - root.left) / scale;
    const y = (r.top - root.top) / scale;
    const w = r.width / scale;
    const h = r.height / scale;
    if (
      w < 0.5 ||
      h < 0.5 ||
      x > artboardSize.width ||
      y > artboardSize.height ||
      x + w < 0 ||
      y + h < 0
    ) {
      // Still look inside: children can overflow a zero-size parent.
      pushChildren(el, stack);
      continue;
    }
    const fill = isVisibleColor(cs.backgroundColor) ? cs.backgroundColor : null;
    const strokeWidth = Number.parseFloat(cs.borderTopWidth) || 0;
    const stroke =
      strokeWidth > 0 &&
      cs.borderTopStyle !== "none" &&
      isVisibleColor(cs.borderTopColor)
        ? cs.borderTopColor
        : null;
    if (fill || stroke) {
      const radius = Math.min(
        Number.parseFloat(cs.borderTopLeftRadius) || 0,
        w / 2,
        h / 2,
      );
      items.push({
        kind: "box",
        x,
        y,
        w,
        h,
        fill,
        stroke,
        strokeWidth,
        radius,
      });
    }
    if (el instanceof HTMLImageElement && el.complete && el.naturalWidth > 0) {
      items.push({ kind: "image", x, y, w, h, image: el });
    }
    for (const child of el.childNodes) {
      if (child.nodeType !== 3 || !child.textContent?.trim()) continue;
      range.selectNodeContents(child);
      for (const line of range.getClientRects()) {
        items.push({
          kind: "text",
          x: (line.left - root.left) / scale,
          y: (line.top - root.top) / scale,
          w: line.width / scale,
          h: line.height / scale,
          color: cs.color,
        });
      }
    }
    pushChildren(el, stack);
  }
  range.detach();
  return items;
}

/**
 * Queue the elements drawn inside `el`, in the order they draw. A shadow
 * host draws its shadow tree, and a `<slot>` draws the elements assigned to
 * it (or its own fallback when none are), so a linked instance's drawing and
 * the layers slotted into it are both captured.
 */
function pushChildren(el: Element, stack: Element[]): void {
  let children: ArrayLike<Element> = el.shadowRoot?.children ?? el.children;
  if (el instanceof HTMLSlotElement) {
    const assigned = el.assignedElements({ flatten: true });
    if (assigned.length > 0) children = assigned;
  }
  for (let i = children.length - 1; i >= 0; i--) {
    const child = children[i];
    if (child) stack.push(child);
  }
}

export interface RasterOptions {
  maxWidth?: number;
  maxHeight?: number;
  background?: string;
}

function createSurface(width: number, height: number): PreviewSurface | null {
  if (typeof OffscreenCanvas !== "undefined") {
    return new OffscreenCanvas(width, height);
  }
  if (typeof document === "undefined") return null;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/** Draw a display list into a small bitmap. */
export function rasterize(
  items: readonly DisplayItem[],
  size: Size,
  version: number,
  now: number,
  options: RasterOptions = {},
): PreviewEntry | null {
  const maxWidth = options.maxWidth ?? 480;
  const maxHeight = options.maxHeight ?? 1600;
  const scale = Math.min(1, maxWidth / size.width, maxHeight / size.height);
  const width = Math.max(1, Math.ceil(size.width * scale));
  const height = Math.max(1, Math.ceil(size.height * scale));
  const surface = createSurface(width, height);
  if (!surface) return null;
  // Both canvas kinds take "2d"; call it through one type so TypeScript
  // doesn't have to pick between the two sets of overloads.
  const ctx = (surface as HTMLCanvasElement).getContext("2d") as
    | CanvasRenderingContext2D
    | OffscreenCanvasRenderingContext2D
    | null;
  if (!ctx) return null;
  ctx.scale(scale, scale);
  ctx.fillStyle = "#ffffff";
  if (options.background) ctx.fillStyle = options.background;
  ctx.fillRect(0, 0, size.width, size.height);
  for (const item of items) {
    if (item.kind === "box") {
      ctx.beginPath();
      if (item.radius > 0 && typeof ctx.roundRect === "function") {
        ctx.roundRect(item.x, item.y, item.w, item.h, item.radius);
      } else {
        ctx.rect(item.x, item.y, item.w, item.h);
      }
      if (item.fill) {
        ctx.fillStyle = item.fill;
        ctx.fill();
      }
      if (item.stroke) {
        ctx.strokeStyle = item.stroke;
        ctx.lineWidth = Math.max(item.strokeWidth, 1 / scale);
        ctx.stroke();
      }
    } else if (item.kind === "text") {
      // Text is drawn as soft bars: at preview size, words aren't readable,
      // but the rhythm of the layout is.
      const bar = Math.max(1 / scale, item.h * 0.5);
      ctx.globalAlpha = 0.45;
      ctx.fillStyle = item.color;
      ctx.fillRect(item.x, item.y + (item.h - bar) / 2, item.w, bar);
      ctx.globalAlpha = 1;
    } else {
      try {
        ctx.drawImage(item.image, item.x, item.y, item.w, item.h);
      } catch {
        // A broken image leaves its box empty.
      }
    }
  }
  return {
    surface,
    width,
    height,
    bytes: width * height * 4,
    version,
    lastUsed: now,
  };
}
