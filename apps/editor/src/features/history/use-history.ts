// React hooks over the history controller and the host's current design.

import { useSyncExternalStore } from "react";
import type { HistoryController, HistoryState } from "./store";
import type { CurrentDesign, HistoryHost } from "./types";

export function useHistoryState(controller: HistoryController): HistoryState {
  return useSyncExternalStore(
    controller.subscribe,
    controller.getState,
    controller.getState,
  );
}

export function useCurrentDesign(host: HistoryHost): CurrentDesign {
  return useSyncExternalStore(host.subscribe, host.current, host.current);
}
