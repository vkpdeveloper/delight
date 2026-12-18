// What the render page receives and sends back. These mirror
// `delight_render::report` in the runtime, which turns the raw measurements
// into findings; the page itself decides nothing.

import type {
  Artboard,
  InspectCheck,
  Library,
  ModeSelection,
  Node,
  NodeId,
  ProjectId,
} from "@delight/protocol";

/** One render the runtime asks for. */
export interface RenderPayload {
  jobId: string;
  projectId: ProjectId;
  artboard: Artboard;
  nodes: Node[];
  library: Library;
  /** CSS pixels the artboard is laid out at. */
  width: number;
  /** Requested modes, on top of the artboard's own. */
  modes: ModeSelection;
  state?: string;
  /** Check only this node and what is inside it. */
  nodeId?: NodeId;
  checks: InspectCheck[];
  /** Whether the page should paint a PNG (viewers never do). */
  screenshot?: boolean;
}

export interface Rgba {
  r: number;
  g: number;
  b: number;
  a: number;
}

export interface Viewport {
  width: number;
  height: number;
  deviceScaleFactor: number;
}

/** Where one node was drawn, relative to the artboard's top left. */
export interface NodeMetrics {
  nodeId: NodeId;
  parentId?: NodeId;
  x: number;
  y: number;
  width: number;
  height: number;
  clientWidth: number;
  clientHeight: number;
  scrollWidth: number;
  scrollHeight: number;
  overflowX: string;
  overflowY: string;
  textOverflow: string;
  /** Absolutely or fixed positioned: its parent doesn't contain it. */
  outOfFlow: boolean;
  /** False when hidden, so it is not checked. */
  shown: boolean;
}

/** A node's own text and the colors it was drawn in. */
export interface TextSample {
  nodeId: NodeId;
  text: string;
  color: Rgba;
  background: Rgba;
  /** False when the text sits on an image or gradient. */
  backgroundKnown: boolean;
  fontSize: number;
  fontWeight: number;
}

export interface AxeNode {
  nodeId?: NodeId;
  summary: string;
}

export interface AxeViolation {
  id: string;
  impact?: string;
  help: string;
  nodes: AxeNode[];
}

/** A rectangle of the page, in CSS pixels. */
export interface Clip {
  x: number;
  y: number;
  width: number;
  height: number;
}

/** Everything the page measured. */
export interface PageReport {
  jobId: string;
  width: number;
  height: number;
  viewport: Viewport;
  /** The font families the text used, marked when a fallback was drawn. */
  fonts: string[];
  nodes: NodeMetrics[];
  text: TextSample[];
  /** Absent when axe-core didn't run. */
  accessibility?: AxeViolation[];
  accessibilityError?: string;
  /** A PNG data URL, only when asked for and the page can paint one. */
  screenshot?: string;
  /** Where the artboard is on the page, for a screenshot. */
  clip?: Clip;
}

export type PageAnswer =
  | ({ status: "rendered" } & PageReport)
  | { status: "failed"; reason: string };

declare global {
  interface Window {
    /** Installed by the runtime before the render page loads. */
    __delightRenderJob?: RenderPayload;
    /** Published by the render page; settles with its answer. */
    __delightRender?: Promise<PageAnswer>;
  }
}
