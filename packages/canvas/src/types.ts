/**
 * Internal model the canvas renders from.
 *
 * The shared document contracts (document model, edits and revisions, live
 * sync) are being written in a separate package. Until they land, the canvas
 * talks to the rest of Delight only through the small types in this file, so
 * switching to the contracts means writing one adapter, not touching the
 * engine.
 */

export type NodeId = string;

export interface Point {
  x: number;
  y: number;
}

export interface Size {
  width: number;
  height: number;
}

export interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface Insets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/**
 * - `artboard`: a bounded design placed on the page. Has a page-space `frame`.
 * - `element`: an HTML element inside an artboard (div, button, img, ...).
 * - `text`: an element whose content is plain text.
 * - `instance`: a linked component instance; drawn by the host's
 *   `renderInstance` in the instance's own shadow root when given, otherwise
 *   as a plain element.
 */
export type NodeKind = "artboard" | "element" | "text" | "instance";

export type StyleValue = string | number;

export interface CanvasNode {
  id: NodeId;
  kind: NodeKind;
  name: string;
  /** `null` for artboards, which sit directly on the page. */
  parentId: NodeId | null;
  /** Child ids in paint order (first is painted first). */
  children: readonly NodeId[];
  /** HTML tag for element, text and instance nodes. Defaults to `div`. */
  tag?: string;
  /** Utility classes (Tailwind) as authored. */
  className?: string;
  /** Inline styles in React's camelCase form. */
  style?: Readonly<Record<string, StyleValue>>;
  /** Text content for `text` nodes. */
  text?: string;
  /** Safe attributes such as `alt`, `placeholder`, `type`. */
  attrs?: Readonly<Record<string, string>>;
  /** Page-space position and size. Required for artboards. */
  frame?: Rect;
  hidden?: boolean;
  locked?: boolean;
  /** Linked component id, for `instance` nodes. */
  componentId?: string;
  /** Declared component properties, for `instance` nodes. */
  props?: Readonly<Record<string, unknown>>;
  /**
   * For a child of an `instance` node: the slot it fills in the instance's
   * drawing, matched by `<slot name>` in what `renderInstance` returns.
   */
  slot?: string;
}

export interface CanvasPageSnapshot {
  pageId: string;
  name: string;
  /** Artboard ids from back to front. */
  artboards: readonly NodeId[];
  /** Every node on the page, artboards included. */
  nodes: readonly CanvasNode[];
}

export type NodePatch = Partial<
  Omit<CanvasNode, "id" | "children" | "parentId" | "kind">
>;

/**
 * One change to the page. A batch of ops is applied atomically and produces
 * one notification per frame.
 *
 * - `insert` adds a node with no children; insert a subtree parent first.
 * - `update` replaces the listed fields; `style` and `attrs` are replaced
 *   whole, so send the full object.
 * - `move` changes parent and/or position among siblings.
 * - `delete` removes the node and its whole subtree.
 */
export type CanvasOp =
  | {
      op: "insert";
      node: Omit<CanvasNode, "children"> & { children?: readonly NodeId[] };
      index?: number;
    }
  | { op: "update"; id: NodeId; patch: NodePatch }
  | { op: "move"; id: NodeId; parentId: NodeId | null; index?: number }
  | { op: "delete"; id: NodeId };

/** Who made a change. Agent changes get arrival and move animations. */
export type ChangeOrigin =
  { kind: "local" } | { kind: "remote"; actorId?: string; agentId?: string };

export interface CanvasCommit {
  ops: CanvasOp[];
  /** Ops that undo this commit, worked out before it applied. */
  inverse: CanvasOp[];
  /** Plain-language label for history, such as "Move Billing". */
  label: string;
  /**
   * Edits that share a gesture id belong to one undo step (a drag, or a run
   * of arrow-key nudges).
   */
  gestureId: string;
}

export type CanvasMode = "edit" | "preview";

export type CanvasTool = "select" | "pan";

/** What the person asked for that the canvas can't do by itself. */
export type CanvasIntent =
  | { type: "nudge-flow"; ids: NodeId[]; dx: number; dy: number }
  | { type: "edit-text"; id: NodeId }
  | { type: "context-menu"; ids: NodeId[]; screen: Point }
  | { type: "agent"; agentId: string };

export type AgentStatus = "reading" | "writing" | "checking" | "done" | "idle";

/** One of the six agent colors in the Delight design system. */
export type AgentColor = 1 | 2 | 3 | 4 | 5 | 6;

export interface AgentPresence {
  id: string;
  /** Short display name. Long names are cut to two words, like "Teal Heron". */
  name: string;
  /**
   * The agent's client, such as "Codex" or "Claude", shown on the cursor so
   * two agents on one file are easy to tell apart.
   */
  client?: string;
  model?: string;
  reasoning?: string;
  color?: AgentColor;
  status: AgentStatus;
  /** The artboard the agent is working on, for its tag. */
  artboardId?: NodeId | null;
  /** The node the agent is touching; its cursor follows this node. */
  nodeId?: NodeId | null;
  /** A real page-space pointer position, when the agent has one. */
  cursor?: Point | null;
}
