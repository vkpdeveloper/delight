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
}

export const RenderContext = createContext<RenderEnvironment | null>(null);

/** The attributes every rendered node carries on its root element. */
export interface NodeAttributes {
  "data-node-id": NodeId;
  "data-name": string;
  "data-delight-selected"?: "";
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
