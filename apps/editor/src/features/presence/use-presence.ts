import { useSyncExternalStore } from "react";
import type { PresenceEntry, PresenceStore } from "./types";

/** Every actor's presence, re-rendering only when presence changes. */
export function usePresenceEntries(
  store: PresenceStore,
): readonly PresenceEntry[] {
  return useSyncExternalStore(
    store.subscribe,
    store.getEntries,
    store.getEntries,
  );
}
