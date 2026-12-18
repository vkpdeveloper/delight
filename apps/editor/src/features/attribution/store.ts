// The attribution view's own state, shared by the feed panel and the
// canvas highlight: the filters, whose changes are highlighted, and the
// changes loaded so far.

import type { Actor, HistoryEntry } from "@delight/protocol";
import { useSyncExternalStore } from "react";
import { NodeTouchLog } from "./model";
import type { FeedQuery } from "./types";

export interface AttributionState {
  /** The feed's agent and client filters. */
  filter: Pick<FeedQuery, "actorId" | "clientKind">;
  /** The actor whose changes are outlined on the canvas, if any. */
  highlight?: Actor;
  /** Every change loaded so far, newest first. */
  entries: readonly HistoryEntry[];
}

export interface AttributionStore {
  getState(): AttributionState;
  subscribe(listener: () => void): () => void;
  setFilter(filter: AttributionState["filter"]): void;
  setHighlight(actor: Actor | undefined): void;
  setEntries(entries: readonly HistoryEntry[]): void;
  /** Which operations touched which nodes, as this editor saw them. */
  readonly touches: NodeTouchLog;
}

const EMPTY: AttributionState = { filter: {}, entries: [] };

export function createAttributionStore(): AttributionStore {
  let state = EMPTY;
  const listeners = new Set<() => void>();
  const touches = new NodeTouchLog();
  const set = (next: AttributionState) => {
    if (next === state) return;
    state = next;
    for (const listener of [...listeners]) listener();
  };
  return {
    touches,
    getState: () => state,
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setFilter(filter) {
      if (
        filter.actorId === state.filter.actorId &&
        filter.clientKind === state.filter.clientKind
      ) {
        return;
      }
      // An outline follows the agent filter: choosing another clears it.
      const highlight =
        state.highlight && state.highlight.id === filter.actorId
          ? state.highlight
          : undefined;
      set({ ...state, filter: { ...filter }, highlight });
    },
    setHighlight(actor) {
      if (actor?.id === state.highlight?.id) return;
      set({ ...state, highlight: actor });
    },
    setEntries(entries) {
      if (entries === state.entries) return;
      set({ ...state, entries });
    },
  };
}

/** Re-renders when the attribution state changes. */
export function useAttributionState(store: AttributionStore): AttributionState {
  return useSyncExternalStore(store.subscribe, store.getState, store.getState);
}
