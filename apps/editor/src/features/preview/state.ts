import type { NodeId } from "@delight/protocol";
import {
  createContext,
  useCallback,
  useContext,
  useSyncExternalStore,
} from "react";
import type { ControlState, PreviewStateSnapshot } from "./types";

/**
 * The interactive state of one preview session: what people typed, ticked
 * and opened. A new store starts every time Preview is entered, which is how
 * preview state resets on exit.
 */
export interface PreviewStateStore {
  get(nodeId: NodeId): ControlState | undefined;
  set(nodeId: NodeId, patch: ControlState): void;
  snapshot(): PreviewStateSnapshot;
  subscribe(listener: () => void): () => void;
}

export function createPreviewState(
  initial?: PreviewStateSnapshot,
): PreviewStateStore {
  let controls: Record<NodeId, ControlState> = { ...initial?.controls };
  const listeners = new Set<() => void>();
  return {
    get: (nodeId) => controls[nodeId],
    set: (nodeId, patch) => {
      controls = { ...controls, [nodeId]: { ...controls[nodeId], ...patch } };
      for (const listener of listeners) listener();
    },
    snapshot: () => ({ controls: JSON.parse(JSON.stringify(controls)) }),
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/** Edit mode has no live state: controls show their saved values. */
const EMPTY_STORE = createPreviewState();

export const PreviewStateContext =
  createContext<PreviewStateStore>(EMPTY_STORE);

/** One control's state in the current preview, and a way to change it. */
export function useControlState(
  nodeId: NodeId,
): [ControlState | undefined, (patch: ControlState) => void] {
  const store = useContext(PreviewStateContext);
  const state = useSyncExternalStore(
    store.subscribe,
    () => store.get(nodeId),
    () => store.get(nodeId),
  );
  const update = useCallback(
    (patch: ControlState) => store.set(nodeId, patch),
    [store, nodeId],
  );
  return [state, update];
}
