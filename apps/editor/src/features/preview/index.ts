// Preview mode and the artboard renderer: draws an artboard as real React
// with Tailwind classes in an isolated frame, and lets people try it as
// working UI without leaving the canvas.

export {
  ArtboardRenderer,
  type ArtboardRendererProps,
  SELECTION_COLOR,
} from "./artboard-renderer";
export {
  ArtboardThumbnail,
  type ArtboardThumbnailProps,
} from "./artboard-thumbnail";
export { componentKind, trustedComponent } from "./components";
export { PreviewFrame, type PreviewFrameProps } from "./frame";
export { PreviewStage, type PreviewStageProps } from "./preview-stage";
export { createPreviewState, type PreviewStateStore } from "./state";
export { loadBundledTailwind } from "./tailwind";
export {
  ComponentThumbnail,
  type ComponentThumbnailProps,
  ThumbnailProvider,
  type ThumbnailProviderProps,
} from "./thumbnail";
export { type ThumbnailTheme, thumbnailModes } from "./thumbnail-css";
export {
  createDrawQueue,
  type DrawQueue,
  FIT_PADDING,
  type Fit,
  fitArtboard,
  PAGE_WIDTH,
} from "./thumbnail-layout";
export {
  clampWidth,
  MAX_PREVIEW_WIDTH,
  MIN_PREVIEW_WIDTH,
  PREVIEW_WIDTHS,
  PreviewToolbar,
  type PreviewToolbarProps,
} from "./toolbar";
export type {
  AssetUrlResolver,
  ControlState,
  ModeChoice,
  PreviewConditions,
  PreviewExample,
  PreviewSource,
  PreviewStateSnapshot,
  StageMode,
  StylesStatus,
  TailwindSourceLoader,
  TailwindSources,
} from "./types";
