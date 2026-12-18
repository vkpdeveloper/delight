// The history feature's own types: what the server sends for a checkpoint's
// content, and what the editor gives the feature (the host) so it can show
// the current design beside a historical one.

import type {
  Artboard,
  ArtboardId,
  ArtboardSnapshot,
  AssetId,
  Checkpoint,
  CheckpointId,
  Generation,
  Library,
  Node,
  Page,
  PageId,
  Project,
  ProjectId,
  Revision,
} from "@delight/protocol";
import type { ReactNode } from "react";
import type { HistoryApi } from "./api";

/** Everything a checkpoint recorded that the editor draws, as saved. */
export interface CheckpointContent {
  checkpoint: Checkpoint;
  project: Project;
  pages: Page[];
  artboards: ArtboardSnapshot[];
  library: Library;
}

/** One artboard of a version, with its nodes when they are loaded. */
export interface VersionArtboard {
  artboard: Artboard;
  /** Missing while the current design hasn't loaded this artboard yet. */
  nodes: readonly Node[] | undefined;
}

/** The design as it is now, as the editor holds it. */
export interface CurrentDesign {
  pages: readonly Page[];
  artboards: readonly Artboard[];
  /** An artboard's nodes, or undefined while they aren't loaded yet. */
  nodesOf(artboardId: ArtboardId): readonly Node[] | undefined;
  library: Library;
  generation: Generation;
  documentRevision: Revision;
  libraryRevision: Revision;
}

export type NoticeTone = "info" | "error";

/** What the editor gives the history feature. */
export interface HistoryHost {
  projectId: ProjectId;
  api: HistoryApi;
  /** The design now. Called often; return the same object while unchanged. */
  current(): CurrentDesign;
  /** Calls `listener` whenever `current()` may have changed. */
  subscribe(listener: () => void): () => void;
  /** Asks the editor to load these artboards' nodes for a comparison. */
  watchArtboards?(ids: readonly ArtboardId[]): void;
  /** Calls `listener` after someone restores a checkpoint. */
  onGenerationChanged(listener: () => void): () => void;
  /** A short message for the person, such as "Saved Billing approved". */
  notify(message: string, tone?: NoticeTone): void;
  /** Opens an artboard on the canvas, after recovering it. */
  openArtboard?(artboardId: ArtboardId, pageId: PageId): void;
  /** Where an asset's bytes load from, as saved in `checkpointId` if given. */
  assetUrl?(assetId: AssetId, checkpointId?: CheckpointId): string | undefined;
  /** The live save state (Saved, Saving… or a failure with Retry). */
  saveState?: ReactNode;
}
