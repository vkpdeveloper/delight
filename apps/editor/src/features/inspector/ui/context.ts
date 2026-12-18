// The inspector's shared state, so fields read the selection and send edits
// without passing them through every section.

import type {
  Actor,
  ActorId,
  Artboard,
  ComponentId,
  Library,
  Node,
  NodeId,
  Op,
} from "@delight/protocol";
import { createContext, type ReactNode, useContext } from "react";
import type { TailwindBridge } from "../tailwind/bridge";
import type { ActiveBreakpoint } from "../types";

export interface InspectorContextValue {
  nodes: readonly Node[];
  artboard?: Artboard;
  library: Library;
  breakpoint: ActiveBreakpoint;
  tailwind: TailwindBridge;
  getActor: (id: ActorId) => Actor | undefined;
  getChildren?: (id: NodeId) => readonly Node[];
  renderActor: (actor: Actor) => ReactNode;
  onLocateDefinition?: (componentId: ComponentId) => void;
  onSelectNode?: (nodeId: NodeId) => void;
  /** Sends one edit. Empty op lists are dropped. */
  emit: (ops: Op[], label: string) => void;
}

export const InspectorContext = createContext<InspectorContextValue | null>(
  null,
);

export function useInspector(): InspectorContextValue {
  const value = useContext(InspectorContext);
  if (value === null) {
    throw new Error("useInspector must be used inside the Inspector");
  }
  return value;
}
