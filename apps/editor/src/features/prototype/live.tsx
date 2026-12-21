// The prototype on the live project: Preview playing it from the artboard
// in focus, the Prototype tab editing it through writes, and its lines
// drawn over the canvas while that tab is open.

import type {
  Artboard,
  ArtboardId,
  CollectionId,
  ModeId,
  Node,
  NodeId,
  Op,
} from "@delight/protocol";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { assetPath } from "@/data/live/assets";
import { useLiveSession, useLiveView } from "@/data/live/context";
import type { LiveSession, LiveView } from "@/data/live/session";
import type { Box, CanvasTransform } from "@/features/presence";
import { useReducedMotion } from "@/features/preview/motion";
import { effectiveModes } from "@/features/preview/tokens";
import {
  PreviewToolbar,
  type ToolbarCollection,
} from "@/features/preview/toolbar";
import type { ModeChoice } from "@/features/preview/types";
import type { CanvasInsets } from "@/shell/canvas-contract";
import { useEditor, useEditorState } from "@/shell/context";
import type { PanelSlotProps } from "@/shell/slots";
import { PrototypeConnections } from "./connections";
import { flowsOf } from "./model";
import { PlayerControls } from "./player-controls";
import { PrototypePanel } from "./prototype-panel";
import { PrototypeViewport } from "./prototype-viewport";
import {
  type PrototypeSource,
  usePrototypePlayer,
} from "./use-prototype-player";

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
  insets: CanvasInsets;
}

/**
 * Preview on the live canvas: the prototype playing from the artboard in
 * focus, with the width and mode controls and Back, Restart and flows.
 */
export function LivePrototypePreview({
  pageId,
  selection,
  artboards,
  insets,
}: LivePrototypePreviewProps) {
  const view = useLiveView();
  const focusId = useMemo(
    () => focusedArtboard(view, selection, artboards[0]?.id),
    [view, selection, artboards],
  );
  const frame = {
    paddingTop: insets.top,
    paddingRight: insets.right,
    paddingBottom: insets.bottom,
    paddingLeft: insets.left,
  };
  if (!focusId) {
    return (
      <div
        className="absolute inset-0 grid place-items-center bg-background text-sm text-muted-foreground"
        style={frame}
      >
        This page has no artboards to preview.
      </div>
    );
  }
  return (
    <div
      className="absolute inset-0 bg-background"
      style={frame}
      data-page-id={pageId}
    >
      <PrototypeStage start={focusId} />
    </div>
  );
}

const NO_OVERRIDES: ModeChoice = {};

function PrototypeStage({ start }: { start: ArtboardId }) {
  const session = useLiveSession();
  const view = useLiveView();
  const { actions } = useEditor();
  const source = useLivePrototypeSource();
  const player = usePrototypePlayer(source, start);
  const reducedMotion = useReducedMotion();
  const { state } = player;
  const showing = state.history[state.history.length - 1];
  const current = showing ? view.artboards.get(showing.artboardId) : undefined;
  const first = view.artboards.get(state.start);

  // Width and modes are preview conditions; the saved artboards never change.
  const [chosenWidth, setChosenWidth] = useState<number | null>(null);
  const [overrides, setOverrides] = useState<ModeChoice>(NO_OVERRIDES);
  const savedWidth = current?.width ?? first?.width ?? 1280;
  const width = chosenWidth ?? savedWidth;

  const collections = useMemo<ToolbarCollection[]>(
    () =>
      [...view.library.collections]
        .sort((a, b) => (a.order < b.order ? -1 : a.order > b.order ? 1 : 0))
        .map(({ id, name, modes }) => ({
          id,
          name,
          modes: modes.map((item) => ({ id: item.id, name: item.name })),
        })),
    [view.library.collections],
  );
  const shownModes = useMemo(
    () => effectiveModes(view.library, current?.modes ?? {}, overrides),
    [view.library, current?.modes, overrides],
  );
  const flows = useMemo(
    () => flowsOf(view.pages, view.artboards.values()),
    [view.pages, view.artboards],
  );

  // The stage fits the viewport: never wider than the room, and as tall as
  // the first screen or the room, whichever is less, like a device.
  const stageRef = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState<{ width: number; height: number } | null>(
    null,
  );
  useEffect(() => {
    const stage = stageRef.current;
    if (!stage || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (entry) {
        setRoom({
          width: entry.contentRect.width,
          height: entry.contentRect.height,
        });
      }
    });
    observer.observe(stage);
    return () => observer.disconnect();
  }, []);
  const scale = room && room.width > 0 ? Math.min(1, room.width / width) : 1;
  const deviceHeight = first?.height ?? current?.height ?? 800;
  const height =
    room && room.height > 0
      ? Math.min(deviceHeight, room.height / scale)
      : deviceHeight;

  const assetUrl = useCallback(
    (assetId: string) => assetPath(session.projectId, assetId),
    [session.projectId],
  );

  return (
    <section
      aria-label="Prototype preview"
      className="flex h-full min-w-0 flex-col gap-3"
    >
      <PreviewToolbar
        mode="preview"
        onModeChange={(mode) => {
          if (mode === "edit") actions.setMode("edit");
        }}
        width={width}
        savedWidth={savedWidth}
        onWidthChange={(next) => setChosenWidth(next)}
        collections={collections}
        modes={shownModes}
        onModeChoice={(collectionId: CollectionId, modeId: ModeId) =>
          setOverrides((modes) => ({ ...modes, [collectionId]: modeId }))
        }
        reducedMotion={reducedMotion}
      />
      <PlayerControls
        player={player}
        screenName={current?.name ?? "A missing screen"}
        flows={flows}
        selectedScreen={start}
      />
      <div ref={stageRef} className="min-h-0 min-w-0 flex-1 overflow-hidden">
        <PrototypeViewport
          player={player}
          source={source}
          width={width}
          height={height}
          scale={scale}
          modes={overrides}
          assetUrl={assetUrl}
          reducedMotion={reducedMotion}
          className="rounded-sm shadow-lg hairline-over [--hairline:var(--ring)]"
        />
      </div>
    </section>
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
