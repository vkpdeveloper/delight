import type { NodeId, Rect } from "./types";

const OFFSET = 32768;
const SPAN = 65536;

/**
 * A uniform grid of artboard bounds. Queries cost a few cell lookups however
 * many artboards the page holds, so culling stays cheap on every frame.
 */
export class SpatialIndex {
  private readonly cellSize: number;
  private readonly cells = new Map<number, Set<NodeId>>();
  private readonly rects = new Map<NodeId, Rect>();
  private readonly keysById = new Map<NodeId, number[]>();
  private boundsCache: Rect | null | undefined;

  constructor(cellSize = 2048) {
    this.cellSize = cellSize;
  }

  get size(): number {
    return this.rects.size;
  }

  get(id: NodeId): Rect | undefined {
    return this.rects.get(id);
  }

  ids(): IterableIterator<NodeId> {
    return this.rects.keys();
  }

  set(id: NodeId, r: Rect): void {
    this.remove(id);
    this.rects.set(id, r);
    const keys = this.cellKeys(r);
    this.keysById.set(id, keys);
    for (const key of keys) {
      let cell = this.cells.get(key);
      if (!cell) {
        cell = new Set();
        this.cells.set(key, cell);
      }
      cell.add(id);
    }
    this.boundsCache = undefined;
  }

  remove(id: NodeId): void {
    const keys = this.keysById.get(id);
    if (!keys) return;
    for (const key of keys) {
      const cell = this.cells.get(key);
      if (!cell) continue;
      cell.delete(id);
      if (cell.size === 0) this.cells.delete(key);
    }
    this.keysById.delete(id);
    this.rects.delete(id);
    this.boundsCache = undefined;
  }

  clear(): void {
    this.cells.clear();
    this.rects.clear();
    this.keysById.clear();
    this.boundsCache = undefined;
  }

  /** Ids whose bounds intersect `area`, in no particular order. */
  query(area: Rect): NodeId[] {
    const out: NodeId[] = [];
    const x0 = this.cellCoord(area.x);
    const y0 = this.cellCoord(area.y);
    const x1 = this.cellCoord(area.x + area.width);
    const y1 = this.cellCoord(area.y + area.height);
    const cellCount = (x1 - x0 + 1) * (y1 - y0 + 1);
    if (cellCount > this.cells.size) {
      // Zoomed far out: scanning every rect is cheaper than every cell.
      for (const [id, r] of this.rects) if (intersects(r, area)) out.push(id);
      return out;
    }
    const seen = new Set<NodeId>();
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) {
        const cell = this.cells.get(key(cx, cy));
        if (!cell) continue;
        for (const id of cell) {
          if (seen.has(id)) continue;
          seen.add(id);
          const r = this.rects.get(id);
          if (r && intersects(r, area)) out.push(id);
        }
      }
    }
    return out;
  }

  /** Union of every rect, or null when empty. */
  bounds(): Rect | null {
    if (this.boundsCache !== undefined) return this.boundsCache;
    let minX = Number.POSITIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (const r of this.rects.values()) {
      minX = Math.min(minX, r.x);
      minY = Math.min(minY, r.y);
      maxX = Math.max(maxX, r.x + r.width);
      maxY = Math.max(maxY, r.y + r.height);
    }
    this.boundsCache =
      this.rects.size === 0
        ? null
        : { x: minX, y: minY, width: maxX - minX, height: maxY - minY };
    return this.boundsCache;
  }

  private cellCoord(v: number): number {
    const c = Math.floor(v / this.cellSize);
    return c < -OFFSET ? -OFFSET : c > OFFSET - 1 ? OFFSET - 1 : c;
  }

  private cellKeys(r: Rect): number[] {
    const keys: number[] = [];
    const x0 = this.cellCoord(r.x);
    const y0 = this.cellCoord(r.y);
    const x1 = this.cellCoord(r.x + r.width);
    const y1 = this.cellCoord(r.y + r.height);
    for (let cx = x0; cx <= x1; cx++) {
      for (let cy = y0; cy <= y1; cy++) keys.push(key(cx, cy));
    }
    return keys;
  }
}

function key(cx: number, cy: number): number {
  return (cx + OFFSET) * SPAN + (cy + OFFSET);
}

function intersects(a: Rect, b: Rect): boolean {
  return (
    a.x <= b.x + b.width &&
    b.x <= a.x + a.width &&
    a.y <= b.y + b.height &&
    b.y <= a.y + a.height
  );
}
