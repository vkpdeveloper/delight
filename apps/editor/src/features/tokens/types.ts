import type {
  ArtboardId,
  Library,
  NodeId,
  PropKey,
  VariableId,
  VariableType,
} from "@delight/protocol";
import type { ArtboardSummary, LibraryWrite } from "@/features/library/types";

export type { ArtboardSummary, LibraryWrite };

/** A layer property bound to a token. */
export interface TokenUsage {
  artboardId: ArtboardId;
  artboardName: string;
  nodeId: NodeId;
  nodeName: string;
  propKey: PropKey;
  /** True when the layer is a linked component instance. */
  instance: boolean;
}

/** A property of a selected layer that can take a token. */
export interface BindTarget {
  artboardId: ArtboardId;
  nodeId: NodeId;
  nodeName: string;
  propKey: PropKey;
  /** The variable types this property accepts. */
  accepts: VariableType[];
}

/** Everything the token editor needs. */
export interface TokensEditorProps {
  library: Library;
  artboards: ArtboardSummary[];
  write: LibraryWrite;
  /** Layers bound to a variable, found by the runtime. */
  findUsages: (variableId: VariableId) => Promise<TokenUsage[]>;
  /** Bindable properties of the current selection. */
  selection?: BindTarget[];
  /** Opens with this variable shown and its value editor ready. */
  initialVariableId?: VariableId;
}
