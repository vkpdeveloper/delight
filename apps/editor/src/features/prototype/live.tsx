// The prototype on the live project: Preview playing it full window from
// the screen in focus, the Prototype tab editing it through writes, and its lines
// drawn over the canvas while that tab is open.

import type { Artboard, ArtboardId, Node, NodeId, Op } from "@delight/protocol";
import { useCallback, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { assetPath } from "@/data/live/assets";
import { useLiveSession, useLiveView } from "@/data/live/context";
import type { LiveSession, LiveView } from "@/data/live/session";
import type { Box, CanvasTransform } from "@/features/presence";
import { useEditor, useEditorState } from "@/shell/context";
import type { PanelSlotProps } from "@/shell/slots";
import { PrototypeConnections } from "./connections";
import { flowsOf } from "./model";
import { PreviewErrorBoundary } from "./preview/preview-error-boundary";
import { PrototypePreview } from "./preview/prototype-preview";
import { pageScreens } from "./preview/screens";
import { PrototypePanel } from "./prototype-panel";
import type { PrototypeSource } from "./use-prototype-player";

const NO_NODES: readonly Node[] = [];

/** One stable array per layer map, so screens redraw only when they change. */
const nodeArrays = new WeakMap<ReadonlyMap<NodeId, Node>, readonly Node[]>();

function nodeArray(map: ReadonlyMap<NodeId, Node>): readonly Node[] {
  if (map.size === 0) return NO_NODES;
  let array = nodeArrays.get(map);
  if (!array) {
    array = [...map.values()];
    nodeArrays.set(map, array);
  }
  return array;
}

/** A screen's layers once they have arrived, or undefined. */
function liveNodes(
  session: LiveSession,
  view: LiveView,
  artboardId: ArtboardId,
): readonly Node[] | undefined {
  const map = view.nodes.get(artboardId);
  if (map && map.size > 0) return nodeArray(map);
  return session.hasNodes(artboardId)
    ? map
      ? nodeArray(map)
      : NO_NODES
    : undefined;
}

/** The live project as a prototype source. */
export function useLivePrototypeSource(): PrototypeSource {
  const session = useLiveSession();
  const view = useLiveView();
  return useMemo<PrototypeSource>(
    () => ({
      library: view.library,
      artboard: (id) => view.artboards.get(id),
      nodes: (id) => liveNodes(session, view, id),
      node: (id) => session.findNode(id, view),
      load: (ids) => session.watchArtboards(ids),
    }),
    [session, view],
  );
}

/** The artboard a selection is in, or the page's first. */
function focusedArtboard(
  view: LiveView,
  selection: readonly string[],
  fallback: ArtboardId | undefined,
): ArtboardId | undefined {
  for (const id of selection) {
    if (view.artboards.has(id)) return id;
    for (const [artboardId, nodes] of view.nodes) {
      if (nodes.has(id)) return artboardId;
    }
  }
  return fallback;
}

// ---- Preview

export interface LivePrototypePreviewProps {
  pageId: string;
  selection: readonly string[];
  artboards: readonly Artboard[];
}

/** Where Preview opens: the selected screen, the page's first flow, or its first screen. */
function openingScreen(
  view: LiveView,
  pageId: string,
  selection: readonly string[],
  artboards: readonly Artboard[],
): ArtboardId | undefined {
  const selected = focusedArtboard(view, selection, undefined);
  if (selected) return selected;
  const flow = flowsOf(view.pages, artboards).find(
    (item) => item.pageId === pageId,
  );
  if (flow) return flow.artboardId;
  return pageScreens(artboards, pageId)[0];
}

/**
 * Preview on the live project: the prototype playing full window from the
 * selected screen, a flow on this page, or its first screen.
 */
export function LivePrototypePreview({
  pageId,
  selection,
  artboards,
}: LivePrototypePreviewProps) {
  const session = useLiveSession();
  const view = useLiveView();
  const { actions } = useEditor();
  const source = useLivePrototypeSource();
  // Preview opens where people were; later selection changes don't move it.
  const [start] = useState(() =>
    openingScreen(view, pageId, selection, artboards),
  );
  const allArtboards = useMemo(() => [...view.artboards.values()], [view]);
  const assetUrl = useCallback(
    (assetId: string) => assetPath(session.projectId, assetId),
    [session.projectId],
  );
  const close = useCallback(() => actions.setMode("edit"), [actions]);

  if (!start) {
    return (
      <div className="absolute inset-0 z-30 grid place-items-center bg-canvas text-center">
        <div className="flex flex-col items-center gap-3">
          <p className="text-muted-foreground text-sm">
            This page has no screens to preview yet.
          </p>
          <Button variant="secondary" onClick={close}>
            Back to editing
          </Button>
        </div>
      </div>
    );
  }
  return (
    <PreviewErrorBoundary onClose={close}>
      <PrototypePreview
        source={source}
        pages={view.pages}
        artboards={allArtboards}
        start={start}
        assetUrl={assetUrl}
        onClose={close}
      />
    </PreviewErrorBoundary>
  );
}

// ---- the Prototype tab

export function LivePrototypeSlot({ place }: PanelSlotProps) {
  const session = useLiveSession();
  const view = useLiveView();
  const { actions } = useEditor();
  const selection = useEditorState((s) => s.selection);
  const pageId = useEditorState((s) => s.pageId);
  const artboards = useMemo(() => [...view.artboards.values()], [view]);
  const nodesOf = useCallback(
    (artboardId: ArtboardId) => liveNodes(session, view, artboardId),
    [session, view],
  );

  const write = useCallback(
    (ops: Op[], label: string) => {
      session.write(ops, label);
    },
    [session],
  );

  return (
    <PrototypePanel
      selection={selection}
      pages={view.pages}
      artboards={artboards}
      nodesOf={nodesOf}
      library={view.library}
      currentPageId={pageId}
      onWrite={write}
      onSelect={(id) => actions.focusNode(id)}
      idPrefix={`prototype-${place}`}
    />
  );
}

// ---- lines over the canvas

export interface LivePrototypeConnectionsProps {
  pageId: string;
  selection: readonly string[];
  transform: CanvasTransform;
  resolve: (id: string) => Box | undefined;
}

export function LivePrototypeConnections({
  pageId,
  selection,
  transform,
  resolve,
}: LivePrototypeConnectionsProps) {
  const session = useLiveSession();
  const view = useLiveView();
  const artboards = useMemo(
    () => session.artboardsOnPage(pageId, view),
    [session, pageId, view],
  );
  const nodesOf = useCallback(
    (artboardId: ArtboardId) => liveNodes(session, view, artboardId),
    [session, view],
  );
  const artboardOf = useCallback(
    (artboardId: ArtboardId) => view.artboards.get(artboardId),
    [view],
  );
  return (
    <PrototypeConnections
      artboards={artboards}
      nodesOf={nodesOf}
      artboardOf={artboardOf}
      resolve={resolve}
      transform={transform}
      selection={selection}
    />
  );
}
