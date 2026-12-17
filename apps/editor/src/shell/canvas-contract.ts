/**
 * The contract between the editor shell and the canvas engine.
 *
 * The shell owns the frame around the canvas (islands, dock, drawers, the
 * bottom sheet) and the canvas engine fills the slot in the middle. The two
 * talk only through these types, so either side can change on its own. The
 * shell ships with a stand-in canvas that implements the same props.
 */

export type EditorTool =
  | "select"
  | "pan"
  | "artboard"
  | "frame"
  | "text"
  | "rectangle"
  | "ellipse"
  | "line";

/** Edit shows handles and agent overlays; Preview shows the page as built. */
export type EditorMode = "edit" | "preview";

/**
 * How much of each edge the floating chrome covers, in CSS pixels. Fit
 * keeps content clear of it, so an open drawer or the bottom sheet never
 * hides what was fitted.
 */
export interface CanvasInsets {
  top: number;
  right: number;
  bottom: number;
  left: number;
}

/** Commands the shell sends to the canvas. */
export interface CanvasController {
  zoomIn(): void;
  zoomOut(): void;
  /** Zoom around the centre of the visible area; 1 is 100%. */
  zoomTo(zoom: number): void;
  fitPage(): void;
  fitSelection(): void;
  /** Brings a node into view without changing the selection. */
  reveal(nodeId: string): void;
}

export interface CanvasSlotProps {
  pageId: string;
  tool: EditorTool;
  mode: EditorMode;
  presenting: boolean;
  insets: CanvasInsets;
  selection: readonly string[];
  /** Agent the viewport keeps in view while Follow is on, or null. */
  followActorId: string | null;
  /** Agent overlays (outlines, tags, cursors) animate unless this is off. */
  agentMotion: boolean;
  onSelectionChange(ids: string[]): void;
  onZoomChange(zoom: number): void;
  /** Any manual pan, zoom or select ends Follow. */
  onUserNavigate(): void;
  onToolChange(tool: EditorTool): void;
  onReady(controller: CanvasController | null): void;
}

export const ZOOM_MIN = 0.02;
export const ZOOM_MAX = 64;
export const ZOOM_STEPS = [
  0.02, 0.05, 0.1, 0.25, 0.33, 0.5, 0.67, 0.75, 1, 1.5, 2, 3, 4, 6, 8, 12, 16,
  32, 64,
] as const;

export function nextZoomStep(zoom: number, direction: 1 | -1): number {
  if (direction > 0) {
    return ZOOM_STEPS.find((step) => step > zoom + 0.001) ?? ZOOM_MAX;
  }
  for (let i = ZOOM_STEPS.length - 1; i >= 0; i--) {
    const step = ZOOM_STEPS[i];
    if (step !== undefined && step < zoom - 0.001) return step;
  }
  return ZOOM_MIN;
}

export function clampZoom(zoom: number): number {
  return Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, zoom));
}
