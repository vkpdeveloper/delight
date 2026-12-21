// Prototypes: what layers do when people use them, played in Preview,
// edited in the Prototype tab and drawn over the canvas.
//
// The player is in three layers: `player.ts` is the state machine (plain
// data, no React), the `usePrototypePlayer` hook runs it against a
// `PrototypeSource`, and `PrototypeViewport` draws the screens and overlays
// and listens to them. `PrototypePreview` is the full-window Preview around
// them: devices, flows, stepping through screens and Preview's own keys.

export {
  buildConnections,
  type Connection,
  type Connector,
  connectorPath,
  PrototypeConnections,
  type PrototypeConnectionsProps,
  stubPath,
  toScreen,
} from "./connections";
export {
  flowOp,
  interactionsOp,
  newInteraction,
  problemWith,
  removeFlowOp,
  screenGroups,
} from "./edit";
export {
  describeInteraction,
  type FlowEntry,
  flowsOf,
  hotspotIds,
  matchesShortcut,
  type PrototypeNames,
  patchNodes,
} from "./model";
export {
  canGoBack,
  currentVisit,
  type PlayerChange,
  type PlayerState,
  runAction,
  startPlayer,
} from "./player";
export {
  DEVICES,
  type DeviceChoice,
  type ScaleMode,
  stageLayout,
} from "./preview/devices";
export {
  PREVIEW_KEYS,
  PrototypePreview,
  type PrototypePreviewProps,
} from "./preview/prototype-preview";
export { flowScreens, pageScreens } from "./preview/screens";
export { PrototypePanel, type PrototypePanelProps } from "./prototype-panel";
export {
  PrototypeViewport,
  type PrototypeViewportProps,
  placeOverlay,
} from "./prototype-viewport";
export {
  type PrototypePlayer,
  type PrototypeSource,
  usePrototypePlayer,
} from "./use-prototype-player";
