// The history feature as one piece the editor mounts: the version sheet,
// the read-only and side-by-side views over the canvas, and the restore
// and recover confirmations, all sharing one controller per project.

import type { CheckpointId } from "@delight/protocol";
import { AnimatePresence } from "motion/react";
import { useEffect, useMemo } from "react";
import { installFrameProbe } from "@/motion";
import { RecoverDialog, RestoreDialog } from "./history-dialogs";
import { type HistoryLayout, HistoryPanel } from "./history-panel";
import { CompareView, HistoricalView } from "./history-views";
import { createHistoryController, type HistoryController } from "./store";
import type { HistoryHost } from "./types";
import { useHistoryState } from "./use-history";

export interface HistoryFeatureProps {
  host: HistoryHost;
  /** Whether the version sheet is open. */
  open: boolean;
  onOpenChange(open: boolean): void;
  /** The shell's layout; the sheet rises from the bottom on a phone. */
  layout?: HistoryLayout;
  /** A version to show read-only straight away, from a `?checkpoint=` link. */
  initialCheckpoint?: CheckpointId;
}

/** One controller for the host's project, following its restores. */
export function useHistoryController(host: HistoryHost): HistoryController {
  const controller = useMemo(() => createHistoryController(host), [host]);
  useEffect(() => controller.attach(), [controller]);
  return controller;
}

export function HistoryFeature({
  host,
  open,
  onOpenChange,
  layout,
  initialCheckpoint,
}: HistoryFeatureProps) {
  const controller = useHistoryController(host);
  const state = useHistoryState(controller);

  // Tests read frame times while views come and go.
  useEffect(() => {
    if (typeof window !== "undefined") installFrameProbe();
  }, []);

  // The list is read when the sheet opens, and again after a restore.
  useEffect(() => {
    if (open) void controller.refresh();
  }, [open, controller]);

  useEffect(() => {
    if (!initialCheckpoint) return;
    void controller.refresh();
    controller.open(initialCheckpoint);
  }, [initialCheckpoint, controller]);

  const view = state.view;
  return (
    <>
      <HistoryPanel
        host={host}
        controller={controller}
        open={open}
        onOpenChange={onOpenChange}
        layout={layout}
      />
      <AnimatePresence initial={false}>
        {view.kind === "checkpoint" ? (
          <HistoricalView
            key={`checkpoint:${view.checkpointId}`}
            host={host}
            controller={controller}
            state={state}
          />
        ) : null}
        {view.kind === "compare" ? (
          <CompareView
            key={`compare:${view.checkpointId}`}
            host={host}
            controller={controller}
            state={state}
          />
        ) : null}
      </AnimatePresence>
      <RestoreDialog host={host} controller={controller} state={state} />
      <RecoverDialog host={host} controller={controller} state={state} />
    </>
  );
}
