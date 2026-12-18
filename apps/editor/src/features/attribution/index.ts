// Attribution: who changed what. A feed of every change and checkpoint
// with the agent, client, model and reasoning effort behind it, filters by
// agent and client kind, "last changed by" for a layer, and an outline of
// one agent's changes on the canvas.

export {
  AttributionPanel,
  type AttributionPanelProps,
} from "./attribution-panel";
export { AttributionHighlightLayer, outlineBoxes } from "./highlight-layer";
export {
  AttributionRequestError,
  attributionPath,
  createHttpAttributionSource,
  feedSearch,
  parseFeedPage,
} from "./http-source";
export {
  LiveAttributionOverlay,
  type LiveAttributionOverlayProps,
  LiveAttributionSlot,
} from "./live";
export {
  actorLine,
  actorMatches,
  actorsIn,
  clientKindsIn,
  entryArtboards,
  feedItems,
  itemActor,
  itemMatches,
  lastChangeFor,
  mergeEntries,
  NodeTouchLog,
  nodeHistory,
  summarizeCheckpoint,
  summarizeEntry,
  touchedBy,
} from "./model";
export {
  NodeAttributionCard,
  type NodeAttributionCardProps,
  NodeHistoryPopover,
  type NodeHistoryPopoverProps,
} from "./node-attribution";
export {
  ActorHeader,
  ChangeRow,
  CheckpointRow,
} from "./rows";
export {
  type AttributionState,
  type AttributionStore,
  createAttributionStore,
  useAttributionState,
} from "./store";
export type {
  AttributionDocument,
  AttributionSource,
  FeedItem,
  FeedPage,
  FeedQuery,
  HighlightLayerProps,
  NodeTouches,
} from "./types";
export {
  FEED_PAGE,
  type FeedControls,
  type FeedState,
  type NodeAttributionState,
  useFeed,
  useNodeAttribution,
} from "./use-feed";
