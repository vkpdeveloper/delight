import { type Camera, viewportPageRect } from "./camera";
import { expandRect, rectsIntersect } from "./geometry";
import type { NodeId, Rect, Size } from "./types";

/**
 * Level of detail for one artboard.
 *
 * - `detail`: real DOM, mounted near the viewport.
 * - `preview`: a cached picture drawn on the overview layer.
 * - `bounds`: a plain rectangle, for far zoom levels.
 */
export type ArtboardLod = "detail" | "preview" | "bounds";

export interface LodConfig {
  /** Most nodes mounted as DOM at once, across artboards. */
  nodeBudget: number;
  /** Most artboards mounted as DOM at once. */
  maxDetailArtboards: number;
  /** Below this zoom, artboards show previews instead of DOM. */
  minDetailZoom: number;
  /** Below this on-screen width (px), artboards are plain bounds. */
  minPreviewScreenWidth: number;
  /** Extra margin around the viewport, as a fraction of its size, to mount ahead. */
  mountMargin: number;
  /** Larger margin within which already-mounted artboards stay mounted. */
  keepMargin: number;
  /** New mounts allowed per plan while the camera is moving. */
  maxNewWhileMoving: number;
  /** New mounts allowed per plan while the camera is still. */
  maxNewWhileIdle: number;
}

export const DEFAULT_LOD_CONFIG: LodConfig = {
  nodeBudget: 24_000,
  maxDetailArtboards: 32,
  minDetailZoom: 0.2,
  minPreviewScreenWidth: 40,
  mountMargin: 0.25,
  keepMargin: 1,
  maxNewWhileMoving: 1,
  maxNewWhileIdle: 6,
};

export interface LodCandidate {
  id: NodeId;
  frame: Rect;
  nodeCount: number;
  selected: boolean;
}

export interface LodInput {
  camera: Camera;
  viewport: Size;
  /** Artboards inside the keep area (callers query the spatial index). */
  candidates: readonly LodCandidate[];
  /** Artboards mounted as DOM right now. */
  mounted: ReadonlySet<NodeId>;
  moving: boolean;
  config?: LodConfig;
}

export interface LodPlan {
  detail: Set<NodeId>;
  /** Detail-worthy artboards that didn't fit the budget this time. */
  deferred: number;
}

/** The area, in page space, around which the planner works. */
export function keepArea(
  camera: Camera,
  viewport: Size,
  config: LodConfig = DEFAULT_LOD_CONFIG,
): Rect {
  const view = viewportPageRect(camera, viewport);
  return expandRect(
    view,
    view.width * config.keepMargin,
    view.height * config.keepMargin,
  );
}

/**
 * Decide which artboards get real DOM. Selected artboards come first, then
 * those on screen nearest the center. Artboards already mounted keep their
 * place while they stay in the keep area, so small camera moves don't churn
 * the DOM. A single artboard larger than the whole budget is still mounted
 * when it's the top priority, so one huge artboard never blocks editing.
 */
export function planDetail(input: LodInput): LodPlan {
  const config = input.config ?? DEFAULT_LOD_CONFIG;
  const { camera, viewport } = input;
  const view = viewportPageRect(camera, viewport);
  const near = expandRect(
    view,
    view.width * config.mountMargin,
    view.height * config.mountMargin,
  );
  const keep = expandRect(
    view,
    view.width * config.keepMargin,
    view.height * config.keepMargin,
  );
  const cx = view.x + view.width / 2;
  const cy = view.y + view.height / 2;
  const zoomOk = camera.zoom >= config.minDetailZoom;

  interface Scored {
    c: LodCandidate;
    score: number;
    mounted: boolean;
  }
  const scored: Scored[] = [];
  for (const c of input.candidates) {
    const screenWidth = c.frame.width * camera.zoom;
    if (!zoomOk || screenWidth < config.minPreviewScreenWidth) continue;
    const mounted = input.mounted.has(c.id);
    const inNear = rectsIntersect(c.frame, near);
    if (!inNear && !(mounted && rectsIntersect(c.frame, keep))) continue;
    const onScreen = rectsIntersect(c.frame, view);
    const dx = clampToRange(cx, c.frame.x, c.frame.x + c.frame.width) - cx;
    const dy = clampToRange(cy, c.frame.y, c.frame.y + c.frame.height) - cy;
    const distance = Math.sqrt(dx * dx + dy * dy) * camera.zoom;
    // Lower scores win. Selection first, then on-screen, then mounted, then near.
    let score = distance;
    if (!onScreen) score += 1e6;
    if (!inNear) score += 1e7;
    if (mounted) score -= 1e5;
    if (c.selected) score -= 1e9;
    scored.push({ c, score, mounted });
  }
  scored.sort((a, b) => a.score - b.score);

  const detail = new Set<NodeId>();
  let nodes = 0;
  let added = 0;
  let deferred = 0;
  const maxNew = input.moving
    ? config.maxNewWhileMoving
    : config.maxNewWhileIdle;
  for (const { c, mounted } of scored) {
    const fits =
      detail.size < config.maxDetailArtboards &&
      (nodes + c.nodeCount <= config.nodeBudget || detail.size === 0);
    if (!fits) {
      deferred++;
      continue;
    }
    if (!mounted) {
      if (added >= maxNew) {
        deferred++;
        continue;
      }
      added++;
    }
    detail.add(c.id);
    nodes += c.nodeCount;
  }
  return { detail, deferred };
}

/** How an artboard that isn't mounted should be drawn. */
export function overviewLod(
  frame: Rect,
  zoom: number,
  config = DEFAULT_LOD_CONFIG,
): ArtboardLod {
  return frame.width * zoom < config.minPreviewScreenWidth
    ? "bounds"
    : "preview";
}

function clampToRange(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}
