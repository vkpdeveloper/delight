// What the attribution view takes from its neighbours. Live data (W2-02)
// fills these in from the runtime; tests use fixtures.

import type {
  Actor,
  ActorId,
  Artboard,
  ArtboardId,
  Checkpoint,
  ClientKind,
  HistoryEntry,
  Node,
  NodeId,
} from "@delight/protocol";
import type { Box, CanvasTransform, ResolveNodeBox } from "@/features/presence";

/** A filter over the activity feed. Every field that is set must match. */
export interface FeedQuery {
  /** Only changes by this actor. */
  actorId?: ActorId;
  /** Only changes by agents that connected with this client. */
  clientKind?: ClientKind;
  /** Only changes to this artboard. */
  artboardId?: ArtboardId;
  /** The `nextCursor` of the previous page. */
  cursor?: string;
  /** Most changes to return. */
  limit?: number;
}

/** One page of the feed, newest first, as the runtime answers it. */
export interface FeedPage {
  /** Committed writes, newest first, each with its actor as it was. */
  entries: HistoryEntry[];
  /**
   * Checkpoints matching the query, newest first. Only the first page (no
   * cursor) carries them.
   */
  checkpoints: Checkpoint[];
  /** Pass back as `cursor` for the next, older page. */
  nextCursor?: string;
}

/**
 * Where the feed's data comes from. The live editor reads the runtime's
 * attribution API, which answers from the same activity log as the MCP
 * `history` tool.
 */
export interface AttributionSource {
  list(query: FeedQuery, signal?: AbortSignal): Promise<FeedPage>;
}

/** One row of the feed: a change or a checkpoint. */
export type FeedItem =
  | { kind: "change"; key: string; at: string; entry: HistoryEntry }
  | { kind: "checkpoint"; key: string; at: string; checkpoint: Checkpoint };

/** What the feed needs to name artboards and find nodes. */
export interface AttributionDocument {
  /** Artboards the editor knows, by ID. */
  artboards: ReadonlyMap<ArtboardId, Artboard>;
  /** Finds a loaded node by ID. */
  findNode(id: NodeId): Node | undefined;
}

/**
 * Changes this editor saw arrive live, by node: the operation IDs of the
 * patches that upserted or removed each node, oldest first. It fills in a
 * node's earlier changes that the activity log does not list per node.
 */
export interface NodeTouches {
  operationsFor(nodeId: NodeId): readonly string[];
}

/** Draws the highlight for one agent's changes on the canvas. */
export interface HighlightLayerProps {
  /** The actor whose changes are highlighted, for its color and name. */
  actor: Actor;
  /** The nodes to outline, each with the artboard it lives on. */
  targets: readonly { artboardId: ArtboardId; nodeId: NodeId }[];
  /** Canvas-space boxes from the canvas (W2-02 passes the engine's). */
  resolveNodeBox: ResolveNodeBox;
  /** Canvas to screen, as the presence layers use it. */
  transform: CanvasTransform;
  /** Forces reduced motion; otherwise the person's setting decides. */
  reducedMotion?: boolean;
}

export type { Box };
