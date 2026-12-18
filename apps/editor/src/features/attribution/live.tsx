// The attribution view on the live project: the Activity slot in the right
// island and the sheet, and the outline of one agent's changes over the
// canvas. Both share one store per session, which also records which
// changes touched which layers as patches arrive.

import type { Node, NodeId } from "@delight/protocol";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import {
  useActors,
  useLiveSession,
  useLiveVersion,
  useLiveView,
} from "@/data/live/context";
import type { LiveSession } from "@/data/live/session";
import type { CanvasTransform, ResolveNodeBox } from "@/features/presence";
import { useEditor, useEditorState } from "@/shell/context";
import type { PanelSlotProps } from "@/shell/slots";
import { AttributionPanel } from "./attribution-panel";
import { AttributionHighlightLayer } from "./highlight-layer";
import { createHttpAttributionSource } from "./http-source";
import { touchedBy } from "./model";
import {
  type AttributionStore,
  createAttributionStore,
  useAttributionState,
} from "./store";
import type { AttributionDocument, AttributionSource } from "./types";

interface LiveAttribution {
  store: AttributionStore;
  source: AttributionSource;
  /** Counts committed changes seen live, to refresh the feed. */
  changes: { count: number; listeners: Set<() => void> };
}

const bySession = new WeakMap<LiveSession, LiveAttribution>();

/** The attribution state for a session, made on first use. */
function liveAttribution(session: LiveSession): LiveAttribution {
  const known = bySession.get(session);
  if (known) return known;
  const made: LiveAttribution = {
    store: createAttributionStore(),
    source: createHttpAttributionSource(session.projectId),
    changes: { count: 0, listeners: new Set() },
  };
  bySession.set(session, made);
  // Lives as long as the session's client: no events once it is disposed.
  session.client.onEvent((event) => {
    if (event.type !== "patch") return;
    const { operationId, changes } = event.patch;
    if (operationId === undefined) return;
    const touched: NodeId[] = [];
    for (const change of changes) {
      if (change.type === "nodeUpserted") touched.push(change.node.id);
      else if (change.type === "nodeRemoved") touched.push(change.id);
    }
    if (touched.length > 0) made.store.touches.record(operationId, touched);
    made.changes.count += 1;
    for (const listener of [...made.changes.listeners]) listener();
  });
  return made;
}

/** A number that changes whenever a committed change arrives live. */
function useChangeCount(live: LiveAttribution): number {
  const subscribe = useCallback(
    (listener: () => void) => {
      live.changes.listeners.add(listener);
      return () => {
        live.changes.listeners.delete(listener);
      };
    },
    [live],
  );
  const read = useCallback(() => live.changes.count, [live]);
  return useSyncExternalStore(subscribe, read, read);
}

/** The Activity slot: who changed what, on the live project. */
export function LiveAttributionSlot({ place }: PanelSlotProps) {
  const session = useLiveSession();
  const live = liveAttribution(session);
  const view = useLiveView();
  const actors = useActors(session);
  const { actions } = useEditor();
  const selection = useEditorState((s) => s.selection);
  const changes = useChangeCount(live);

  const document = useMemo<AttributionDocument>(
    () => ({
      artboards: view.artboards,
      findNode: (id) => session.findNode(id, view),
    }),
    [session, view],
  );
  const onlyId = selection.length === 1 ? selection[0] : undefined;
  const selectedNode =
    onlyId === undefined ? undefined : session.findNode(onlyId, view);

  return (
    <AttributionPanel
      source={live.source}
      store={live.store}
      document={document}
      selectedNode={selectedNode}
      refreshKey={changes}
      getActor={(id) => actors.get(id)}
      onLocate={(artboardId) => actions.focusNode(artboardId)}
      place={place}
    />
  );
}

export interface LiveAttributionOverlayProps {
  pageId: string;
  resolveNodeBox: ResolveNodeBox;
  transform: CanvasTransform;
  reducedMotion?: boolean;
}

/** Outlines the highlighted agent's changes on the current page. */
export function LiveAttributionOverlay({
  pageId,
  resolveNodeBox,
  transform,
  reducedMotion,
}: LiveAttributionOverlayProps) {
  const session = useLiveSession();
  const live = liveAttribution(session);
  const { highlight, entries } = useAttributionState(live.store);
  const version = useLiveVersion(session);
  const changes = useChangeCount(live);

  // biome-ignore lint/correctness/useExhaustiveDependencies: version and changes mark new nodes and touches
  const targets = useMemo(() => {
    if (!highlight) return [];
    const view = session.view();
    const nodes: Node[] = [];
    for (const artboard of session.artboardsOnPage(pageId, view)) {
      const map = view.nodes.get(artboard.id);
      if (map) nodes.push(...map.values());
    }
    return touchedBy(highlight.id, nodes, entries, live.store.touches);
  }, [highlight, entries, session, pageId, live, version, changes]);

  if (!highlight) return null;
  return (
    <AttributionHighlightLayer
      actor={highlight}
      targets={targets}
      resolveNodeBox={resolveNodeBox}
      transform={transform}
      reducedMotion={reducedMotion}
    />
  );
}
