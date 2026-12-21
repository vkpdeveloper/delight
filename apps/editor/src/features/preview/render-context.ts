import type {
  ComponentDefinition,
  Library,
  Node,
  NodeId,
  ScalarValue,
} from "@delight/protocol";
import { createContext, type ReactNode } from "react";
import type { AssetUrlResolver, ModeChoice, StageMode } from "./types";

/** What every node in one rendered artboard shares. */
export interface RenderEnvironment {
  library: Library;
  modes: ModeChoice;
  mode: StageMode;
  selection: ReadonlySet<NodeId>;
  assetUrl?: AssetUrlResolver;
  /**
   * Layers a prototype responds to in Preview. Those a keyboard can't
   * reach on their own get a tab stop and the button role, so the prototype
   * can be tried without a pointer.
   */
  hotspots?: ReadonlySet<NodeId>;
}

export const RenderContext = createContext<RenderEnvironment | null>(null);

/** The attributes every rendered node carries on its root element. */
export interface NodeAttributes {
  "data-node-id": NodeId;
  "data-name": string;
  "data-delight-selected"?: "";
  /** A layer a prototype responds to, in Preview. */
  "data-prototype-hotspot"?: "";
  tabIndex?: number;
  role?: "button";
}

/**
 * What a trusted component renderer receives for one linked instance: the
 * definition's classes already merged (base, chosen variants, then local
 * overrides), the declared properties with their defaults, and the
 * instance's children rendered per slot.
 */
export interface TrustedComponentProps {
  node: Node;
  definition: ComponentDefinition;
  className: string;
  props: Readonly<Record<string, ScalarValue>>;
  slots: ReadonlyMap<string, ReactNode>;
  attributes: NodeAttributes;
  /** False in edit mode: controls show their values but do nothing. */
  interactive: boolean;
}
