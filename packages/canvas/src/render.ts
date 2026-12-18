import type { Camera } from "./camera";
import type { PreviewEntry } from "./preview";
import type { Guide } from "./snapping";
import type { CanvasTheme } from "./theme";
import type { NodeId, Rect, Size } from "./types";

type Ctx = CanvasRenderingContext2D;

export interface OverviewItem {
  id: NodeId;
  frame: Rect;
  alpha: number;
  preview: PreviewEntry | undefined;
}

/**
 * The layer under the DOM: artboards that aren't mounted, drawn as their
 * cached picture, or as a plain white box when they are too small to show
 * anything or have no picture yet.
 */
export function drawOverview(
  ctx: Ctx,
  dpr: number,
  viewport: Size,
  camera: Camera,
  theme: CanvasTheme,
  items: readonly OverviewItem[],
): void {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "medium";
  const z = camera.zoom;
  for (const item of items) {
    const x = item.frame.x * z + camera.x;
    const y = item.frame.y * z + camera.y;
    const w = Math.max(1 / dpr, item.frame.width * z);
    const h = Math.max(1 / dpr, item.frame.height * z);
    if (x > viewport.width || y > viewport.height || x + w < 0 || y + h < 0)
      continue;
    ctx.globalAlpha = item.alpha;
    ctx.fillStyle = theme.artboard;
    ctx.fillRect(x, y, w, h);
    const preview = item.preview;
    if (preview && w >= 16 && preview.width > 1) {
      ctx.drawImage(
        preview.surface,
        0,
        0,
        preview.width,
        preview.height,
        x,
        y,
        w,
        h,
      );
    }
  }
  ctx.globalAlpha = 1;
}

export interface ArtboardChrome {
  id: NodeId;
  frame: Rect;
  name: string;
  selected: boolean;
  /** Screen width taken by agent tags on the right of the label line. */
  tagWidth: number;
}

export interface WriteChrome {
  rect: Rect;
  color: string;
  alpha: number;
  dashed: boolean;
}

export interface ChromeScene {
  camera: Camera;
  viewport: Size;
  theme: CanvasTheme;
  dpr: number;
  artboards: readonly ArtboardChrome[];
  labels: boolean;
  hover: Rect | null;
  selection: readonly Rect[];
  /** Outline around a multiple selection. */
  selectionBounds: Rect | null;
  /** Box drawn with resize handles, for a single resizable selection. */
  handlesFor: Rect | null;
  /** Size shown under the selection. */
  badge: { text: string; rect: Rect } | null;
  marquee: Rect | null;
  guides: readonly Guide[];
  writes: readonly WriteChrome[];
}

export interface LabelHit {
  id: NodeId;
  x: number;
  y: number;
  width: number;
  height: number;
}

export const LABEL_FONT_SIZE = 12;
const HANDLE = 8;
/** The corner of a resize handle. */
const HANDLE_RADIUS = 2;

const fitCache = new Map<string, string>();

function fitText(ctx: Ctx, text: string, maxWidth: number): string {
  if (maxWidth <= 8) return "";
  const key = `${ctx.font}|${text}|${Math.floor(maxWidth / 4)}`;
  const cached = fitCache.get(key);
  if (cached !== undefined) return cached;
  if (fitCache.size > 4000) fitCache.clear();
  let result = text;
  if (ctx.measureText(text).width > maxWidth) {
    let lo = 0;
    let hi = text.length;
    while (lo < hi) {
      const mid = Math.ceil((lo + hi) / 2);
      if (ctx.measureText(`${text.slice(0, mid)}…`).width <= maxWidth) lo = mid;
      else hi = mid - 1;
    }
    result = lo === 0 ? "" : `${text.slice(0, lo).trimEnd()}…`;
  }
  fitCache.set(key, result);
  return result;
}

/** Snap a screen rect so a 1px line lands on whole device pixels. */
function crisp(r: Rect, dpr: number): Rect {
  const lineDevice = Math.max(1, Math.round(dpr));
  const half = lineDevice % 2 === 1 ? 0.5 / dpr : 0;
  const x1 = Math.round(r.x * dpr) / dpr + half;
  const y1 = Math.round(r.y * dpr) / dpr + half;
  const x2 = Math.round((r.x + r.width) * dpr) / dpr + half;
  const y2 = Math.round((r.y + r.height) * dpr) / dpr + half;
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

function toScreen(camera: Camera, r: Rect): Rect {
  return {
    x: r.x * camera.zoom + camera.x,
    y: r.y * camera.zoom + camera.y,
    width: r.width * camera.zoom,
    height: r.height * camera.zoom,
  };
}

/**
 * The layer over the DOM: artboard rings and names, hover and selection
 * outlines, handles, the marquee, snap guides and agent write outlines.
 * Returns where each artboard name was drawn, for hit testing.
 */
export function drawChrome(ctx: Ctx, scene: ChromeScene): LabelHit[] {
  const { camera, viewport, theme, dpr } = scene;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.lineWidth = Math.max(1, Math.round(dpr)) / dpr;
  const labels: LabelHit[] = [];

  // Artboard hairline rings, one path for all of them.
  ctx.beginPath();
  for (const a of scene.artboards) {
    const s = toScreen(camera, a.frame);
    if (
      s.x > viewport.width ||
      s.y > viewport.height ||
      s.x + s.width < 0 ||
      s.y + s.height < 0
    ) {
      continue;
    }
    if (s.width < 2 || s.height < 2) continue;
    const c = crisp(s, dpr);
    ctx.rect(c.x, c.y, c.width, c.height);
  }
  ctx.strokeStyle = theme.hairline;
  ctx.stroke();

  // Artboard names just above the top-left corner.
  if (scene.labels) {
    ctx.font = `${LABEL_FONT_SIZE}px ${theme.font}`;
    ctx.textBaseline = "bottom";
    for (const a of scene.artboards) {
      const s = toScreen(camera, a.frame);
      if (s.width < 40) continue;
      if (s.x > viewport.width || s.x + s.width < 0) continue;
      if (s.y < -4 || s.y - 20 > viewport.height) continue;
      const text = fitText(ctx, a.name, s.width - a.tagWidth - 8);
      if (text === "") continue;
      ctx.fillStyle = a.selected ? theme.iris : theme.muted;
      const x = Math.round(s.x);
      const y = Math.round(s.y - 5);
      ctx.fillText(text, x, y);
      const width = ctx.measureText(text).width;
      labels.push({ id: a.id, x, y: y - 16, width, height: 18 });
    }
  }

  // Agent writes: dashed while the agent is writing, then solid and fading.
  for (const w of scene.writes) {
    const c = crisp(toScreen(camera, w.rect), dpr);
    ctx.globalAlpha = w.alpha;
    ctx.strokeStyle = w.color;
    ctx.setLineDash(w.dashed ? [4, 3] : []);
    ctx.strokeRect(c.x, c.y, c.width, c.height);
  }
  ctx.setLineDash([]);
  ctx.globalAlpha = 1;

  // Hover, then selection, in iris.
  ctx.strokeStyle = theme.iris;
  if (scene.hover) {
    const c = crisp(toScreen(camera, scene.hover), dpr);
    ctx.strokeRect(c.x, c.y, c.width, c.height);
  }
  if (scene.selection.length > 0) {
    ctx.beginPath();
    for (const r of scene.selection) {
      const c = crisp(toScreen(camera, r), dpr);
      ctx.rect(c.x, c.y, c.width, c.height);
    }
    ctx.stroke();
  }

  if (scene.selectionBounds) {
    const c = crisp(toScreen(camera, scene.selectionBounds), dpr);
    ctx.strokeRect(c.x, c.y, c.width, c.height);
  }

  if (scene.handlesFor) {
    const c = crisp(toScreen(camera, scene.handlesFor), dpr);
    const xs = [c.x, c.x + c.width / 2, c.x + c.width];
    const ys = [c.y, c.y + c.height / 2, c.y + c.height];
    const showEdges = c.width > HANDLE * 3 && c.height > HANDLE * 3;
    ctx.fillStyle = "#ffffff";
    const round = typeof ctx.roundRect === "function";
    for (let i = 0; i < 3; i++) {
      for (let j = 0; j < 3; j++) {
        if (i === 1 && j === 1) continue;
        const edge = i === 1 || j === 1;
        if (edge && !showEdges) continue;
        const hx = Math.round(((xs[i] ?? 0) - HANDLE / 2) * dpr) / dpr;
        const hy = Math.round(((ys[j] ?? 0) - HANDLE / 2) * dpr) / dpr;
        const half = Math.max(1, Math.round(dpr)) % 2 === 1 ? 0.5 / dpr : 0;
        // Handles are softly rounded squares: white, with the iris edge.
        if (round) {
          ctx.beginPath();
          ctx.roundRect(hx + half, hy + half, HANDLE, HANDLE, HANDLE_RADIUS);
          ctx.fill();
          ctx.stroke();
        } else {
          ctx.fillRect(hx, hy, HANDLE, HANDLE);
          ctx.strokeRect(hx + half, hy + half, HANDLE, HANDLE);
        }
      }
    }
  }
  if (scene.badge)
    drawBadge(ctx, scene.badge.text, toScreen(camera, scene.badge.rect), theme);

  // Marquee.
  if (scene.marquee) {
    const c = crisp(toScreen(camera, scene.marquee), dpr);
    ctx.fillStyle = theme.iris;
    ctx.globalAlpha = 0.08;
    ctx.fillRect(c.x, c.y, c.width, c.height);
    ctx.globalAlpha = 1;
    ctx.strokeRect(c.x, c.y, c.width, c.height);
  }

  // Snap guides.
  if (scene.guides.length > 0) {
    ctx.beginPath();
    for (const g of scene.guides) {
      const x1 = g.x1 * camera.zoom + camera.x;
      const y1 = g.y1 * camera.zoom + camera.y;
      const x2 = g.x2 * camera.zoom + camera.x;
      const y2 = g.y2 * camera.zoom + camera.y;
      const half = Math.max(1, Math.round(dpr)) % 2 === 1 ? 0.5 / dpr : 0;
      if (x1 === x2) {
        const x = Math.round(x1 * dpr) / dpr + half;
        ctx.moveTo(x, y1);
        ctx.lineTo(x, y2);
      } else {
        const y = Math.round(y1 * dpr) / dpr + half;
        ctx.moveTo(x1, y);
        ctx.lineTo(x2, y);
      }
    }
    ctx.stroke();
  }
  return labels;
}

/** The size pill under a selection: W × H on iris, a full pill. */
function drawBadge(ctx: Ctx, text: string, s: Rect, theme: CanvasTheme): void {
  ctx.font = `500 11px ${theme.font}`;
  const w = Math.ceil(ctx.measureText(text).width) + 14;
  const h = 18;
  const x = Math.round(s.x + s.width / 2 - w / 2);
  const y = Math.round(s.y + s.height + 8);
  ctx.fillStyle = theme.iris;
  ctx.beginPath();
  if (typeof ctx.roundRect === "function") ctx.roundRect(x, y, w, h, h / 2);
  else ctx.rect(x, y, w, h);
  ctx.fill();
  ctx.fillStyle = theme.onIris;
  ctx.textBaseline = "middle";
  ctx.textAlign = "center";
  ctx.fillText(text, x + w / 2, y + h / 2 + 0.5);
  ctx.textAlign = "start";
}
