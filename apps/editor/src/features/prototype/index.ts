// Prototypes: what layers do when people use them, played in Preview,
// edited in the Prototype tab and drawn over the canvas.
//
// The player is in three layers, so a new Preview can reuse it as it is:
// `player.ts` is the state machine (plain data, no React), the
// `usePrototypePlayer` hook runs it against a `PrototypeSource`, and
// `PrototypeViewport` draws the screens and overlays and listens to them.
// Chrome such as Back, Restart and flows sits outside, in `PlayerControls`.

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
export { PlayerControls, type PlayerControlsProps } from "./player-controls";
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
