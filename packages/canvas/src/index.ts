export {
  clientLabel,
  generateAgentName,
  shortAgentName,
} from "./agents";
export {
  type Camera,
  MAX_ZOOM,
  MIN_ZOOM,
  ZOOM_STEPS,
} from "./camera";
export {
  DEMO_AGENTS,
  DEMO_ARTBOARD_SIZE,
  type DemoAgent,
  type FakeAgentsOptions,
  type FakeAgentsRun,
  fakeAgentsArea,
  runFakeAgents,
} from "./demo/fake-agent";
export {
  type AlignEdge,
  CanvasEngine,
  type CanvasEngineOptions,
  type CanvasStats,
  type DetailEntry,
  type FrameNote,
  type HitResult,
  type MotionPreference,
  type UserNavigation,
} from "./engine";
export { KEYBOARD_FOCUS_ATTR, trackKeyboardFocus } from "./focus-ring";
export { invertOps } from "./history";
export { DEFAULT_LOD_CONFIG, type LodConfig } from "./lod";
export {
  type RenderInstance,
  useCanvasEngine,
  useInstanceRoot,
} from "./react/context";
export { DelightCanvas, type DelightCanvasProps } from "./react/DelightCanvas";
export {
  useCanvasCamera,
  useCanvasFollowing,
  useCanvasMode,
  useCanvasSelection,
  useCanvasStats,
  useCanvasZoomPercent,
} from "./react/hooks";
export { CANVAS_CSS } from "./react/styles";
export {
  type ApplyResult,
  CanvasStore,
  createCanvasStore,
  type StoreChange,
} from "./store";
export {
  type GeneratedPage,
  type GeneratePageOptions,
  generatePage,
} from "./testing/generate-page";
export { type CanvasTheme, DARK_THEME, LIGHT_THEME } from "./theme";
export type {
  AgentColor,
  AgentPresence,
  AgentStatus,
  CanvasCommit,
  CanvasIntent,
  CanvasMode,
  CanvasNode,
  CanvasOp,
  CanvasPageSnapshot,
  CanvasTool,
  ChangeOrigin,
  Insets,
  NodeId,
  NodeKind,
  NodePatch,
  Point,
  Rect,
  Size,
  StyleValue,
} from "./types";
