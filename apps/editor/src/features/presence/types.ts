// Data the presence feature takes from its neighbours. The canvas (W1-10)
// and live data (W2-02) fill these in; tests use fixture boxes.

import type {
  ActorId,
  ArtboardId,
  NodeId,
  PresenceState,
} from "@delight/protocol";

/** A point in canvas space (the page's own coordinates, before zoom). */
export interface Point {
  x: number;
  y: number;
}

/** A rectangle in canvas space. */
export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

/**
 * Canvas space to screen space: `screen = canvas * scale + (x, y)`, in CSS
 * pixels relative to the overlay the presence layers are mounted in.
 */
export interface CanvasTransform {
  x: number;
  y: number;
  scale: number;
}

/** The rendered box of a node in canvas space, if it is on screen. */
export type ResolveNodeBox = (
  artboardId: ArtboardId,
  nodeId: NodeId,
) => Box | undefined;

/** The box of an artboard in canvas space. */
export type ResolveArtboardBox = (artboardId: ArtboardId) => Box | undefined;

/**
 * Clock, frame and timer source. The browser one is the default; tests pass
 * a manual one so motion can be checked frame by frame.
 */
export interface FrameScheduler {
  now(): number;
  requestFrame(callback: (time: number) => void): number;
  cancelFrame(handle: number): void;
  setTimeout(callback: () => void, ms: number): number;
  clearTimeout(handle: number): void;
}

/** One actor's presence as the editor shows it. */
export interface PresenceEntry {
  readonly state: PresenceState;
  /** True while the actor's cursor fades out after `presenceRemoved`. */
  readonly leaving: boolean;
}

/** The read side of presence that the components subscribe to. */
export interface PresenceStore {
  subscribe(listener: () => void): () => void;
  /** A stable array that changes identity only when presence changes. */
  getEntries(): readonly PresenceEntry[];
  /** The cursor layer reports that an actor's cursor reached its target. */
  cursorLanded(actorId: ActorId): void;
}

/**
 * Lets an agent's new layer be laid out before its cursor gets there. When an
 * agent's patch arrives and the node its cursor points at is not drawn yet,
 * the store applies the patch at once inside a hold: the canvas lays the new
 * layers out but keeps them hidden, the cursor glides to where they will be,
 * and they appear when it lands or when the hold runs out.
 */
export interface ArrivalGate {
  /** Whether the node is drawn, so the cursor can find it. */
  isDrawn(artboardId: ArtboardId, nodeId: NodeId): boolean;
  /**
   * Keeps the actor's new layers hidden until the returned release runs or
   * `maxMs` passes, whichever is first.
   */
  hold(actorId: ActorId, maxMs: number): () => void;
}
