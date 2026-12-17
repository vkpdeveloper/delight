import type { Rect } from "./types";

/** A guide line in page space, from (x1, y1) to (x2, y2). */
export interface Guide {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

export interface SnapResult {
  dx: number;
  dy: number;
  guides: Guide[];
}

export type ResizeHandle = "n" | "s" | "e" | "w" | "ne" | "nw" | "se" | "sw";

interface AxisMatch {
  delta: number;
  at: number;
  others: Rect[];
}

function edges(r: Rect, axis: "x" | "y"): [number, number, number] {
  return axis === "x"
    ? [r.x, r.x + r.width / 2, r.x + r.width]
    : [r.y, r.y + r.height / 2, r.y + r.height];
}

function bestOnAxis(
  moving: readonly number[],
  candidates: readonly Rect[],
  axis: "x" | "y",
  threshold: number,
): AxisMatch | null {
  let best: AxisMatch | null = null;
  for (const c of candidates) {
    for (const target of edges(c, axis)) {
      for (const value of moving) {
        const delta = target - value;
        if (Math.abs(delta) > threshold) continue;
        if (!best || Math.abs(delta) < Math.abs(best.delta) - 1e-9) {
          best = { delta, at: target, others: [c] };
        } else if (Math.abs(delta - best.delta) < 1e-9 && best.at === target) {
          best.others.push(c);
        }
      }
    }
  }
  return best;
}

function guideFor(match: AxisMatch, moved: Rect, axis: "x" | "y"): Guide {
  const all = [moved, ...match.others];
  if (axis === "x") {
    const y1 = Math.min(...all.map((r) => r.y));
    const y2 = Math.max(...all.map((r) => r.y + r.height));
    return { x1: match.at, y1, x2: match.at, y2 };
  }
  const x1 = Math.min(...all.map((r) => r.x));
  const x2 = Math.max(...all.map((r) => r.x + r.width));
  return { x1, y1: match.at, x2, y2: match.at };
}

/**
 * Snap a moving rect's edges and center to nearby rects. `threshold` is in
 * page units (screen pixels divided by zoom).
 */
export function snapMove(
  rect: Rect,
  candidates: readonly Rect[],
  threshold: number,
): SnapResult {
  const mx = bestOnAxis(edges(rect, "x"), candidates, "x", threshold);
  const my = bestOnAxis(edges(rect, "y"), candidates, "y", threshold);
  const dx = mx?.delta ?? 0;
  const dy = my?.delta ?? 0;
  const moved = { ...rect, x: rect.x + dx, y: rect.y + dy };
  const guides: Guide[] = [];
  if (mx) guides.push(guideFor(mx, moved, "x"));
  if (my) guides.push(guideFor(my, moved, "y"));
  return { dx, dy, guides };
}

/** Resize from a handle, snapping only the edges that move. */
export function resizeRect(
  start: Rect,
  handle: ResizeHandle,
  dx: number,
  dy: number,
  options: {
    keepAspect?: boolean;
    fromCenter?: boolean;
    candidates?: readonly Rect[];
    threshold?: number;
    minSize?: number;
  } = {},
): { rect: Rect; guides: Guide[] } {
  const minSize = options.minSize ?? 1;
  let left = start.x;
  let top = start.y;
  let right = start.x + start.width;
  let bottom = start.y + start.height;
  const movesW = handle.includes("w");
  const movesE = handle.includes("e");
  const movesN = handle.includes("n");
  const movesS = handle.includes("s");
  if (movesW) left += dx;
  if (movesE) right += dx;
  if (movesN) top += dy;
  if (movesS) bottom += dy;

  const guides: Guide[] = [];
  const candidates = options.candidates ?? [];
  const threshold = options.threshold ?? 0;
  if (candidates.length > 0 && threshold > 0) {
    const movingX = [movesW ? left : null, movesE ? right : null].filter(
      (v): v is number => v !== null,
    );
    const movingY = [movesN ? top : null, movesS ? bottom : null].filter(
      (v): v is number => v !== null,
    );
    const mx = bestOnAxis(movingX, candidates, "x", threshold);
    const my = bestOnAxis(movingY, candidates, "y", threshold);
    if (mx) {
      if (movesW) left += mx.delta;
      else right += mx.delta;
    }
    if (my) {
      if (movesN) top += my.delta;
      else bottom += my.delta;
    }
    const moved = {
      x: left,
      y: top,
      width: right - left,
      height: bottom - top,
    };
    if (mx) guides.push(guideFor(mx, moved, "x"));
    if (my) guides.push(guideFor(my, moved, "y"));
  }

  if (options.fromCenter) {
    const cx = start.x + start.width / 2;
    const cy = start.y + start.height / 2;
    if (movesW || movesE) {
      const half = movesE ? right - cx : cx - left;
      left = cx - half;
      right = cx + half;
    }
    if (movesN || movesS) {
      const half = movesS ? bottom - cy : cy - top;
      top = cy - half;
      bottom = cy + half;
    }
  }

  let width = right - left;
  let height = bottom - top;
  if (options.keepAspect && start.width > 0 && start.height > 0) {
    const ratio = start.width / start.height;
    const horizontal = movesW || movesE;
    const vertical = movesN || movesS;
    if (horizontal && !vertical) height = Math.abs(width) / ratio;
    else if (vertical && !horizontal) width = Math.abs(height) * ratio;
    else if (Math.abs(width) / ratio > Math.abs(height)) {
      height = (Math.abs(width) / ratio) * Math.sign(height || 1);
    } else {
      width = Math.abs(height) * ratio * Math.sign(width || 1);
    }
    if (movesW) left = right - width;
    if (movesN) top = bottom - height;
  }

  // Dragging past the opposite edge flips the rect, like other design tools.
  const x = width < 0 ? left + width : left;
  const y = height < 0 ? top + height : top;
  return {
    rect: {
      x: Math.round(x),
      y: Math.round(y),
      width: Math.max(minSize, Math.round(Math.abs(width))),
      height: Math.max(minSize, Math.round(Math.abs(height))),
    },
    guides,
  };
}

/** Which handle sits under a screen point, if any. */
export function handleAt(
  screenRect: Rect,
  x: number,
  y: number,
  hitSize = 8,
): ResizeHandle | null {
  const { x: l, y: t, width: w, height: h } = screenRect;
  const r = l + w;
  const b = t + h;
  const near = (a: number, b2: number) => Math.abs(a - b2) <= hitSize;
  const within = (v: number, lo: number, hi: number) => v >= lo && v <= hi;
  if (near(x, l) && near(y, t)) return "nw";
  if (near(x, r) && near(y, t)) return "ne";
  if (near(x, l) && near(y, b)) return "sw";
  if (near(x, r) && near(y, b)) return "se";
  if (w > hitSize * 3 && h > hitSize * 3) {
    if (near(y, t) && within(x, l, r)) return "n";
    if (near(y, b) && within(x, l, r)) return "s";
    if (near(x, l) && within(y, t, b)) return "w";
    if (near(x, r) && within(y, t, b)) return "e";
  }
  return null;
}

export function cursorForHandle(handle: ResizeHandle): string {
  switch (handle) {
    case "n":
    case "s":
      return "ns-resize";
    case "e":
    case "w":
      return "ew-resize";
    case "ne":
    case "sw":
      return "nesw-resize";
    default:
      return "nwse-resize";
  }
}
