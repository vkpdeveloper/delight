// A version's artboards and library, whether it is a saved checkpoint or
// the design as it is now, in one shape the views can draw from.

import type {
  ArtboardId,
  CheckpointId,
  Comparison,
  ComponentId,
  Library,
  Page,
  VariableId,
  VersionRef,
} from "@delight/protocol";
import type { ContentEntry } from "./store";
import type { CurrentDesign, VersionArtboard } from "./types";

export interface VersionSource {
  status: "loading" | "ready" | "failed";
  message?: string;
  label: string;
  pages: readonly Page[];
  artboards: readonly VersionArtboard[];
  library?: Library;
  /** The checkpoint this version is, so its assets load as they were saved. */
  checkpointId?: CheckpointId;
}

export function fromCheckpoint(
  entry: ContentEntry | undefined,
  label: string,
  checkpointId?: CheckpointId,
): VersionSource {
  if (!entry || entry.status === "loading") {
    return { status: "loading", label, pages: [], artboards: [], checkpointId };
  }
  if (entry.status === "failed") {
    return {
      status: "failed",
      message: entry.message,
      label,
      pages: [],
      artboards: [],
      checkpointId,
    };
  }
  const { content } = entry;
  return {
    status: "ready",
    label,
    checkpointId,
    pages: content.pages,
    artboards: content.artboards.map((snapshot) => ({
      artboard: snapshot.artboard,
      nodes: snapshot.nodes,
    })),
    library: content.library,
  };
}

export function fromCurrent(current: CurrentDesign): VersionSource {
  return {
    status: "ready",
    label: "Current",
    pages: current.pages,
    artboards: current.artboards.map((artboard) => ({
      artboard,
      nodes: current.nodesOf(artboard.id),
    })),
    library: current.library,
  };
}

export function versionSource(
  ref: VersionRef,
  current: CurrentDesign,
  contents: ReadonlyMap<CheckpointId, ContentEntry>,
  nameOf: (id: CheckpointId) => string,
): VersionSource {
  return ref.kind === "current"
    ? fromCurrent(current)
    : fromCheckpoint(
        contents.get(ref.checkpointId),
        nameOf(ref.checkpointId),
        ref.checkpointId,
      );
}

/** Artboards in page order, then in their order on the page. */
export function orderedArtboards(source: VersionSource): VersionArtboard[] {
  const pageOrder = new Map(
    [...source.pages]
      .sort((a, b) => a.order.localeCompare(b.order))
      .map((page, index) => [page.id, index]),
  );
  return [...source.artboards].sort((a, b) => {
    const page =
      (pageOrder.get(a.artboard.pageId) ?? 0) -
      (pageOrder.get(b.artboard.pageId) ?? 0);
    return page !== 0 ? page : a.artboard.order.localeCompare(b.artboard.order);
  });
}

export function findArtboard(
  source: VersionSource,
  id: ArtboardId | undefined,
): VersionArtboard | undefined {
  return id ? source.artboards.find((a) => a.artboard.id === id) : undefined;
}

/** Names for the changed definitions, from whichever library knows them. */
export function changedDefinitions(
  comparison: Comparison,
  libraries: readonly (Library | undefined)[],
): { components: string[]; variables: string[] } {
  const componentName = (id: ComponentId) =>
    libraries
      .map((library) => library?.components.find((c) => c.id === id)?.name)
      .find(Boolean) ?? id;
  const variableName = (id: VariableId) =>
    libraries
      .map((library) => library?.variables.find((v) => v.id === id)?.name)
      .find(Boolean) ?? id;
  return {
    components: comparison.components.map(componentName),
    variables: comparison.variables.map(variableName),
  };
}

export const CHANGE_WORDS = {
  added: "Added",
  removed: "Removed",
  changed: "Changed",
  moved: "Moved",
} as const;
