import type {
  ArtboardId,
  CollectionId,
  ComponentDefinition,
  ComponentId,
  Library,
  ModeId,
  Op,
  Parent,
  Position,
  WriteResult,
} from "@delight/protocol";
import type { ReactNode } from "react";

/**
 * One batch of library or node ops sent through the editor's single write
 * path. The data layer (W2-02) adds the project ID, a fresh operation ID and
 * the expected revisions, and rejects with a `ProtocolError` on failure.
 */
export interface LibraryWriteRequest {
  ops: Op[];
  /** Validate and report impact without committing anything. */
  dryRun: boolean;
  /** What the person is doing, in a few words. */
  label?: string;
}

export type LibraryWrite = (
  request: LibraryWriteRequest,
) => Promise<WriteResult>;

/** The part of an artboard the library views need: its name and modes. */
export interface ArtboardSummary {
  id: ArtboardId;
  name: string;
  /** The mode chosen per collection; absent collections use their default. */
  modes: Record<CollectionId, ModeId>;
}

/** Where an inserted instance goes when the person uses the keyboard. */
export interface InsertTarget {
  parent: Parent;
  position: Position;
}

/** One cell of a component's specimen grid. */
export interface SpecimenCell {
  key: string;
  /** Chosen option per variant axis. */
  variants: Record<string, string>;
  /** `rest` or one of the definition's example states. */
  state: string;
  /** Which content extreme the cell shows. */
  content: "short" | "long";
  modeId?: ModeId;
}

/** Draws a component for a specimen cell or a library thumbnail. */
export type RenderSpecimen = (
  definition: ComponentDefinition,
  cell: SpecimenCell,
) => ReactNode;

/**
 * Draws a small picture of a component with the chosen variants, for a row
 * of the component list. The picture is decorative; the row names it.
 */
export type RenderThumbnail = (
  definition: ComponentDefinition,
  variants: Readonly<Record<string, string>>,
) => ReactNode;

/** Everything the library panel needs. */
export interface LibraryPanelProps {
  library: Library;
  /** Where Enter or Insert places an instance; absent disables keyboard insert. */
  insertTarget?: InsertTarget;
  /** Receives the `insertNodes` op for a linked instance. */
  onInsert: (op: Op) => void;
  /** Opens the component's definition, or its specimen artboard if it has one. */
  onLocateDefinition: (component: ComponentDefinition) => void;
  /** Opens the definition editor for a component. */
  onEditComponent?: (componentId: ComponentId) => void;
  /** Opens the token editor. */
  onOpenTokens?: () => void;
  renderPreview?: RenderSpecimen;
  /** Draws each component and variant option as a thumbnail. */
  renderThumbnail?: RenderThumbnail;
}
