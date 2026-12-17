import type { Actor, Artboard, Node, Op } from "@delight/protocol";
import type { ReactNode } from "react";

/** Draws an actor badge. W2-02 passes W1-16's `ActorBadge`. */
export type RenderActor = (actor: Actor) => ReactNode;

/** Everything the layers panel needs. Data comes in, edits leave as ops. */
export interface LayersPanelProps {
  /** Artboards on the current page, in any order. */
  artboards: readonly Artboard[];
  /** The nodes of those artboards, stored flat as in the document model. */
  nodes: readonly Node[];
  /** Known actors by ID, used to resolve `lastEditedBy`. */
  actors: ReadonlyMap<string, Actor>;
  /** Selected node and artboard IDs. */
  selection: readonly string[];
  onSelectionChange: (ids: string[]) => void;
  /** Edits leave as ops with a short label; W2-02 sends them as one write. */
  onWrite: (ops: Op[], label: string) => void;
  /** Copies layers to the editor clipboard. */
  onCopy?: (nodeIds: string[]) => void;
  /** Shows who last edited a layer, on hover or focus. */
  renderActor: RenderActor;
  /** Expands every branch on first render, for fixtures and tests. */
  defaultExpandAll?: boolean;
  /** Viewport height to use when the panel cannot be measured. */
  viewportHeight?: number;
}
