// What the agents-at-work overlay needs from the canvas. The canvas engine
// fits this shape as it is; the overlay names only what it uses so tests
// can pass a small fake.

import type { ActorId, NodeId } from "@delight/protocol";

/** A rectangle on the page, in canvas space. */
export interface CanvasRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Where the canvas is looking: `screen = page * zoom + (x, y)`. */
export interface CanvasCamera {
  x: number;
  y: number;
  zoom: number;
}

/** How the person moved around the canvas themselves. */
export type CanvasNavigation = "pan" | "zoom" | "select";

export interface AgentCanvas {
  readonly store: {
    has(id: NodeId): boolean;
    onChange(listener: () => void): () => void;
  };
  getCamera(): CanvasCamera;
  subscribeCamera(listener: () => void): () => void;
  /** Every pan, zoom and selection the person makes, and nothing else. */
  subscribeUserNavigation(
    listener: (kind: CanvasNavigation) => void,
  ): () => void;
  /** A node's drawn rect, or null when it is not drawn. */
  measure(id: NodeId): CanvasRect | null;
  /** An artboard's frame as drawn now. */
  displayFrame(id: NodeId): CanvasRect | undefined;
  /** Whether a node is drawn, so a cursor can find it. */
  isDrawn(id: NodeId): boolean;
  /** Keeps an actor's new layers hidden until release or `maxMs`. */
  holdArrivals(actorId: ActorId, maxMs?: number): () => void;
  /** Pans the least needed to bring these nodes into view. */
  scrollIntoView(ids: readonly NodeId[]): void;
}
