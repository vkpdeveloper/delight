// Version history for the live project: the history feature, given the
// live session as its host. Fills the shell's `history` slot.

import {
  type Artboard,
  type ArtboardId,
  type CheckpointId,
  type Node,
  type NodeId,
  type PageId,
  parseDesignLink,
} from "@delight/protocol";
import { useMemo, useState } from "react";
import {
  type CurrentDesign,
  createHistoryApi,
  HistoryFeature,
  type HistoryHost,
} from "@/features/history";
import { compareOrder } from "@/features/preview/tree";
import { useEditor } from "@/shell/context";
import type { ShellLayout } from "@/shell/layout";
import { SaveState } from "@/shell/save-state";
import { useLiveSession } from "./context";
import type { LiveSession, LiveView } from "./session";

/** The props the shell passes to its `history` slot. */
export interface LiveHistorySlotProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  layout: ShellLayout;
}

function byOrder(a: Node, b: Node): number {
  const order = compareOrder(a.order, b.order);
  return order !== 0 ? order : compareOrder(a.id, b.id);
}

/**
 * The design as the session holds it, the same object while nothing in it
 * changed, so the feature's views only redraw on a real change.
 */
function currentDesignOf(session: LiveSession): () => CurrentDesign {
  let last:
    | {
        view: LiveView;
        generation: number;
        document: number;
        library: number;
        design: CurrentDesign;
      }
    | undefined;
  const nodeLists = new WeakMap<ReadonlyMap<NodeId, Node>, readonly Node[]>();
  return () => {
    const view = session.view();
    const state = session.state;
    const generation = state.generation ?? state.project?.generation ?? 0;
    const document = state.project?.documentRevision ?? 0;
    const library =
      state.library?.revision ?? state.project?.libraryRevision ?? 0;
    if (
      last &&
      last.view === view &&
      last.generation === generation &&
      last.document === document &&
      last.library === library
    ) {
      return last.design;
    }
    const artboards: Artboard[] = [...view.artboards.values()];
    const design: CurrentDesign = {
      pages: view.pages,
      artboards,
      nodesOf(artboardId: ArtboardId) {
        const nodes = view.nodes.get(artboardId);
        if (!nodes) return undefined;
        let list = nodeLists.get(nodes);
        if (!list) {
          list = [...nodes.values()].sort(byOrder);
          nodeLists.set(nodes, list);
        }
        return list;
      },
      library: view.library,
      generation,
      documentRevision: document,
      libraryRevision: library,
    };
    last = { view, generation, document, library, design };
    return design;
  };
}

/** The checkpoint a `?checkpoint=` link named when the editor opened. */
function linkedCheckpoint(): CheckpointId | undefined {
  if (typeof window === "undefined") return undefined;
  return parseDesignLink(window.location.pathname + window.location.search)
    ?.checkpointId;
}

export function LiveHistorySlot({
  open,
  onOpenChange,
  layout,
}: LiveHistorySlotProps) {
  const session = useLiveSession();
  const { actions } = useEditor();
  // Read before the editor rewrites the address bar to the current page.
  const [initialCheckpoint] = useState(linkedCheckpoint);

  const host = useMemo<HistoryHost>(
    () => ({
      projectId: session.projectId as HistoryHost["projectId"],
      api: createHistoryApi(),
      current: currentDesignOf(session),
      subscribe: session.subscribe,
      watchArtboards: (ids) => session.watchArtboards(ids),
      onGenerationChanged: (listener) =>
        session.client.onEvent((event) => {
          if (event.type === "generationChanged") listener();
        }),
      notify: (message, tone) =>
        actions.toast(message, tone === "error" ? "error" : "default"),
      openArtboard: (artboardId: ArtboardId, pageId: PageId) => {
        session.watchArtboards([artboardId]);
        actions.setPage(pageId);
        actions.select([artboardId]);
      },
      saveState: <SaveState />,
    }),
    [session, actions],
  );

  return (
    <HistoryFeature
      host={host}
      open={open}
      onOpenChange={onOpenChange}
      layout={layout}
      initialCheckpoint={initialCheckpoint}
    />
  );
}
