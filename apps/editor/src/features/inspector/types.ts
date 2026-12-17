// The inspector's inputs and outputs. The inspector holds no document data
// of its own: the shell passes the selection, the library and an actor
// lookup in, and edits leave as protocol ops through `onEdit`. Wave 2 (W2-02)
// wires these to the live store and the write path.

import type {
  Actor,
  ActorId,
  Artboard,
  Breakpoint,
  ComponentId,
  Library,
  Node,
  NodeId,
  Op,
} from "@delight/protocol";
import type { ReactNode } from "react";
import type { TailwindBridge } from "./tailwind/bridge";

/** The width the inspector edits at: `base` or a responsive breakpoint. */
export type ActiveBreakpoint = "base" | Breakpoint;

/**
 * One edit: the ops of a single write. A drag on a field, a typing session
 * that ends with Enter or leaving the field, or one pick from a menu is one
 * edit, so it is one undo step.
 */
export interface InspectorEdit {
  ops: Op[];
  /** What the edit does in a few words, at most 80 characters. */
  label: string;
}

/** What the inspector reads. */
export interface InspectorData {
  /** The selected nodes, in selection order. Empty means nothing selected. */
  nodes: readonly Node[];
  /** The artboard of the selection, for its chosen modes. */
  artboard?: Artboard;
  library: Library;
  /** Looks up the actor named in `Node.lastEditedBy`. */
  getActor: (id: ActorId) => Actor | undefined;
  /** Children of a node, for an instance's slots. */
  getChildren?: (id: NodeId) => readonly Node[];
}

export interface InspectorProps extends InspectorData {
  /** Receives every edit as ops for one write. */
  onEdit: (edit: InspectorEdit) => void;
  /**
   * Draws an actor wherever the inspector names one. The shared badge from
   * the presence feature is passed in by the shell; tests pass a fixture.
   */
  renderActor: (actor: Actor) => ReactNode;
  /** Tailwind mapping. Defaults to the local stand-in until W1-05 merges. */
  tailwind?: TailwindBridge;
  /** Controlled breakpoint. Leave out to let the inspector keep its own. */
  breakpoint?: ActiveBreakpoint;
  onBreakpointChange?: (breakpoint: ActiveBreakpoint) => void;
  /** Opens a component's definition. */
  onLocateDefinition?: (componentId: ComponentId) => void;
  /** Selects another node, such as the child filling a slot. */
  onSelectNode?: (nodeId: NodeId) => void;
}
