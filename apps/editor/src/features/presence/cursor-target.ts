// Turns a presence cursor into a point on the canvas.

import type { CursorTarget } from "@delight/protocol";
import type { Point, ResolveArtboardBox, ResolveNodeBox } from "./types";

/** How far inside a node's box an agent's cursor tip rests. */
export const NODE_CURSOR_INSET = 12;
/** Where a cursor waits on an artboard for a node that is not drawn yet. */
export const ARTBOARD_CURSOR_INSET = 24;

export interface ResolvedCursor {
  point: Point;
  /** Changes whenever the cursor's target does, even if the point does not. */
  key: string;
  /** True when the node is not drawn yet and the cursor waits on its artboard. */
  pending: boolean;
}

/**
 * The canvas point for a cursor. A `node` target rests just inside the node's
 * rendered box. When the node is not drawn yet (an agent's presence arrives
 * before the patch that creates it), the cursor heads for the artboard's
 * corner and moves on to the node once it appears. A `point` is relative to
 * its artboard. Returns undefined when there is no real position to show.
 */
export function resolveCursorTarget(
  cursor: CursorTarget,
  resolveNodeBox: ResolveNodeBox,
  resolveArtboardBox: ResolveArtboardBox,
): ResolvedCursor | undefined {
  if (cursor.kind === "node") {
    const box = resolveNodeBox(cursor.artboardId, cursor.nodeId);
    if (box !== undefined) {
      return {
        point: {
          x: box.x + Math.min(box.width / 2, NODE_CURSOR_INSET),
          y: box.y + Math.min(box.height / 2, NODE_CURSOR_INSET),
        },
        key: `node:${cursor.artboardId}:${cursor.nodeId}`,
        pending: false,
      };
    }
    const artboard = resolveArtboardBox(cursor.artboardId);
    if (artboard === undefined) {
      return undefined;
    }
    return {
      point: {
        x: artboard.x + Math.min(artboard.width / 2, ARTBOARD_CURSOR_INSET),
        y: artboard.y + Math.min(artboard.height / 2, ARTBOARD_CURSOR_INSET),
      },
      key: `pending:${cursor.artboardId}:${cursor.nodeId}`,
      pending: true,
    };
  }
  const artboard = resolveArtboardBox(cursor.artboardId);
  if (artboard === undefined) {
    return undefined;
  }
  return {
    point: { x: artboard.x + cursor.x, y: artboard.y + cursor.y },
    key: `point:${cursor.artboardId}:${cursor.x}:${cursor.y}`,
    pending: false,
  };
}

/** A canvas point on screen. */
export function toScreen(
  point: Point,
  transform: { x: number; y: number; scale: number },
): Point {
  return {
    x: point.x * transform.scale + transform.x,
    y: point.y * transform.scale + transform.y,
  };
}
