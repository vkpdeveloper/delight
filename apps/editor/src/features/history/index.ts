// Version history: save named versions, look back at one read-only,
// compare two side by side, restore a whole version for everyone, or bring
// one artboard back as a copy. Who made each version is shown with
// ActorBadge, and the views move on the motion tokens.

export {
  createHistoryApi,
  type HistoryApi,
  type HistoryApiOptions,
  HistoryError,
  isStaleGeneration,
  parseContent,
  type RecoverRequest,
  type SaveRequest,
} from "./api";
export {
  ArtboardView,
  type DrawArtboard,
  DrawArtboardContext,
  type DrawArtboardProps,
} from "./artboard-view";
export { RecoverDialog, RestoreDialog } from "./history-dialogs";
export {
  HistoryFeature,
  type HistoryFeatureProps,
  useHistoryController,
} from "./history-feature";
export {
  type HistoryLayout,
  HistoryList,
  HistoryPanel,
  type HistoryPanelProps,
} from "./history-panel";
export { CompareView, HistoricalView } from "./history-views";
export {
  type ContentEntry,
  createdArtboard,
  createHistoryController,
  formatBytes,
  type HistoryController,
  type HistoryState,
  type HistoryView,
  type RecoverState,
  type RestoreScope,
  type RestoreState,
} from "./store";
export type {
  CheckpointContent,
  CurrentDesign,
  HistoryHost,
  NoticeTone,
  VersionArtboard,
} from "./types";
