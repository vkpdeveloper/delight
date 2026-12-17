import type {
  Artboard,
  ArtboardId,
  AssetId,
  CollectionId,
  Library,
  ModeId,
  Node,
  NodeId,
} from "@delight/protocol";

/**
 * Everything the preview needs to draw one artboard: the artboard, its nodes
 * (flat, as the runtime stores them) and the project library. Wave 2 feeds
 * this from the live sync client; Wave 1 tests use fixtures.
 */
export interface PreviewSource {
  artboard: Artboard;
  nodes: readonly Node[];
  library: Library;
}

/** Edit intercepts the pointer to select; Preview runs the design as UI. */
export type StageMode = "edit" | "preview";

/** The mode chosen per collection, such as Color: Dark, Density: Compact. */
export type ModeChoice = Record<CollectionId, ModeId>;

/**
 * Preview conditions: the width the artboard is shown at and the modes it is
 * shown in. They belong to the preview only and never change the saved
 * artboard.
 */
export interface PreviewConditions {
  /** CSS pixels. Defaults to the artboard's saved width. */
  width: number;
  /** Overrides on top of the artboard's own modes. */
  modes: ModeChoice;
}

/** What one interactive control holds while someone tries the design. */
export interface ControlState {
  value?: string;
  checked?: boolean;
  open?: boolean;
}

/** The interactive state of a preview, by node. */
export interface PreviewStateSnapshot {
  controls: Record<NodeId, ControlState>;
}

/**
 * A preview state saved on purpose, so it can be shown again as an example
 * (an open dialog, a filled form) at the same width and modes.
 */
export interface PreviewExample {
  name: string;
  artboardId: ArtboardId;
  width: number;
  modes: ModeChoice;
  state: PreviewStateSnapshot;
}

/** Turns an asset ID into a URL the preview may load, or nothing. */
export type AssetUrlResolver = (assetId: AssetId) => string | undefined;

/** The three stylesheets the Tailwind compiler starts from. */
export interface TailwindSources {
  theme: string;
  preflight: string;
  utilities: string;
}

/** Loads the Tailwind sources; the editor bundles them, tests read files. */
export type TailwindSourceLoader = () => Promise<TailwindSources>;

/** Whether the artboard's styles are compiled yet. */
export type StylesStatus = "loading" | "ready" | "failed";
