// The shell's panel slots filled from the live project: pages and layers,
// the inspector, the library with its token editor, assets and who is here.
// Every edit leaves as a write through the session.

import {
  type Actor,
  type ActorId,
  type Artboard,
  type ArtboardId,
  type ComponentDefinition,
  type Node,
  type NodeId,
  newPageId,
  type Op,
  type VariableId,
} from "@delight/protocol";
import { ChevronLeft } from "lucide-react";
import { useCallback, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { AssetsPanel } from "@/features/assets";
import { LiveAttributionSlot } from "@/features/attribution/live";
import { Inspector, type InspectorEdit } from "@/features/inspector";
import { LayersPanel } from "@/features/layers";
import {
  type InsertTarget,
  LibraryPanel,
  type RenderThumbnail,
} from "@/features/library";
import { PagesPanel } from "@/features/pages";
import { PresenceList } from "@/features/presence";
import {
  ComponentThumbnail,
  ThumbnailProvider,
  thumbnailModes,
} from "@/features/preview";
import { LivePrototypeSlot } from "@/features/prototype/live";
import { TokensEditor, type TokenUsage } from "@/features/tokens";
import { useEditor, useEditorState } from "@/shell/context";
import type {
  PanelSlotProps,
  PresenceSlotProps,
  ShellSlots,
} from "@/shell/slots";
import { assetPath } from "./assets";
import { LiveCanvasSlot } from "./canvas-slot";
import {
  renderActor,
  useActors,
  useLiveSession,
  useLiveVersion,
  useLiveView,
} from "./context";
import { LiveHistorySlot } from "./history";
import { LiveIssuesSlot } from "./issues-slot";
import type { LiveView } from "./session";

const NO_NODES: readonly Node[] = [];

function nodesOn(view: LiveView, artboards: readonly Artboard[]): Node[] {
  const out: Node[] = [];
  for (const artboard of artboards) {
    const nodes = view.nodes.get(artboard.id);
    if (nodes) for (const node of nodes.values()) out.push(node);
  }
  return out;
}

/** The artboards on the shell's current page, in their order. */
function usePageArtboards(view: LiveView): Artboard[] {
  const session = useLiveSession();
  const pageId = useEditorState((s) => s.pageId);
  return useMemo(
    () => session.artboardsOnPage(pageId, view),
    [session, pageId, view],
  );
}

function useActorMap(): ReadonlyMap<string, Actor> {
  const session = useLiveSession();
  const actors = useActors(session);
  const version = actors.getVersion();
  // biome-ignore lint/correctness/useExhaustiveDependencies: version marks a change in the directory
  return useMemo(() => new Map(actors.all()), [actors, version]);
}

// ---- pages and layers

function LayersSlot(_props: PanelSlotProps) {
  const session = useLiveSession();
  const view = useLiveView();
  const { actions } = useEditor();
  const pageId = useEditorState((s) => s.pageId);
  const selection = useEditorState((s) => s.selection);
  const artboards = usePageArtboards(view);
  const nodes = useMemo(() => nodesOn(view, artboards), [view, artboards]);
  const actors = useActorMap();
  const allArtboards = useMemo(() => [...view.artboards.values()], [view]);
  const presenceMap = session.state.presence;
  const presence = useMemo(() => [...presenceMap.values()], [presenceMap]);
  const write = useCallback(
    (ops: Op[], label: string) => {
      session.write(ops, label);
    },
    [session],
  );

  return (
    <div className="flex h-full min-h-0 flex-col">
      {/* Pages take up to 40% of the panel and scroll under their title;
          one hairline separates them from the layers. */}
      <div className="flex max-h-[40%] shrink-0 flex-col">
        <PagesPanel
          pages={view.pages}
          artboards={allArtboards}
          presence={presence}
          currentPageId={pageId}
          onOpenPage={(id) => actions.setPage(id)}
          onWrite={write}
          renderActor={renderActor}
          createId={newPageId}
        />
      </div>
      <div className="min-h-0 flex-1 border-t pt-1">
        <LayersPanel
          artboards={artboards}
          nodes={nodes}
          actors={actors}
          selection={selection}
          onSelectionChange={(ids) => actions.select(ids)}
          onWrite={write}
          renderActor={renderActor}
        />
      </div>
    </div>
  );
}

// ---- inspector

interface Selected {
  nodes: Node[];
  artboard?: Artboard;
}

function selectedIn(view: LiveView, ids: readonly string[]): Selected {
  const nodes: Node[] = [];
  let artboard: Artboard | undefined;
  for (const id of ids) {
    const asArtboard = view.artboards.get(id as ArtboardId);
    if (asArtboard) {
      artboard ??= asArtboard;
      continue;
    }
    for (const [artboardId, map] of view.nodes) {
      const node = map.get(id as NodeId);
      if (node) {
        nodes.push(node);
        artboard ??= view.artboards.get(artboardId);
        break;
      }
    }
  }
  return { nodes, artboard };
}

function childrenOf(view: LiveView, id: NodeId): Node[] {
  for (const map of view.nodes.values()) {
    const parent = map.get(id);
    if (!parent) continue;
    const children: Node[] = [];
    for (const node of map.values()) {
      if (node.parentId === id) children.push(node);
    }
    return children.sort((a, b) =>
      a.order < b.order ? -1 : a.order > b.order ? 1 : 0,
    );
  }
  return [];
}

function InspectorSlot(_props: PanelSlotProps) {
  const session = useLiveSession();
  const view = useLiveView();
  const { actions } = useEditor();
  const selection = useEditorState((s) => s.selection);
  const actors = useActors(session);
  const selected = useMemo(
    () => selectedIn(view, selection),
    [view, selection],
  );

  const onEdit = useCallback(
    (edit: InspectorEdit) => {
      if (edit.ops.length > 0) session.write(edit.ops, edit.label);
    },
    [session],
  );
  const onLocateDefinition = useCallback(
    (componentId: string) => {
      const definition = view.library.components.find(
        (c) => c.id === componentId,
      );
      if (definition?.specimenArtboardId) {
        actions.focusNode(definition.specimenArtboardId);
      } else {
        actions.toast("This component has no specimen artboard yet.");
      }
    },
    [view, actions],
  );

  return (
    <Inspector
      nodes={selected.nodes.length > 0 ? selected.nodes : NO_NODES}
      artboard={selected.artboard}
      library={view.library}
      getActor={(id: ActorId) => actors.get(id)}
      getChildren={(id: NodeId) => childrenOf(view, id)}
      onEdit={onEdit}
      renderActor={renderActor}
      onLocateDefinition={onLocateDefinition}
      onSelectNode={(id) => actions.select([id])}
    />
  );
}

// ---- library and tokens

function insertTargetFor(
  view: LiveView,
  selection: readonly string[],
  pageArtboards: readonly Artboard[],
): InsertTarget | undefined {
  const { nodes, artboard } = selectedIn(view, selection);
  const node = nodes[0];
  if (node && (node.kind === "frame" || node.kind === "group")) {
    return {
      parent: { artboardId: node.artboardId, nodeId: node.id },
      position: { kind: "end" },
    };
  }
  if (node) {
    return {
      parent: node.parentId
        ? { artboardId: node.artboardId, nodeId: node.parentId }
        : { artboardId: node.artboardId },
      position: { kind: "after", siblingId: node.id },
    };
  }
  const target = artboard ?? pageArtboards[0];
  if (!target) return undefined;
  return { parent: { artboardId: target.id }, position: { kind: "end" } };
}

/** Layers bound to a variable, among the artboards this editor has loaded. */
function usagesIn(view: LiveView, variableId: VariableId): TokenUsage[] {
  const usages: TokenUsage[] = [];
  for (const [artboardId, map] of view.nodes) {
    const artboard = view.artboards.get(artboardId);
    if (!artboard) continue;
    for (const node of map.values()) {
      for (const [propKey, value] of Object.entries(node.props)) {
        if (value.kind === "token" && value.variableId === variableId) {
          usages.push({
            artboardId,
            artboardName: artboard.name,
            nodeId: node.id,
            nodeName: node.name,
            propKey: propKey as TokenUsage["propKey"],
            instance: node.kind === "instance",
          });
        }
      }
    }
  }
  return usages;
}

function LibrarySlot(_props: PanelSlotProps) {
  const session = useLiveSession();
  const view = useLiveView();
  const { actions } = useEditor();
  const selection = useEditorState((s) => s.selection);
  const pageArtboards = usePageArtboards(view);
  const [tokensOpen, setTokensOpen] = useState(false);
  const theme = useEditorState((s) => s.theme);
  const thumbnailModesFor = useMemo(
    () => thumbnailModes(view.library, theme),
    [view.library, theme],
  );

  const insertTarget = useMemo(
    () => insertTargetFor(view, selection, pageArtboards),
    [view, selection, pageArtboards],
  );
  const summaries = useMemo(
    () =>
      [...view.artboards.values()].map((a) => ({
        id: a.id,
        name: a.name,
        modes: a.modes,
      })),
    [view],
  );
  const onLocateDefinition = useCallback(
    (component: ComponentDefinition) => {
      if (component.specimenArtboardId) {
        actions.focusNode(component.specimenArtboardId);
      } else {
        actions.toast("This component has no specimen artboard yet.");
      }
    },
    [actions],
  );
  const findUsages = useCallback(
    (variableId: VariableId) =>
      Promise.resolve(usagesIn(session.view(), variableId)),
    [session],
  );

  if (tokensOpen) {
    return (
      <div className="flex h-full min-h-0 flex-col">
        <Button
          variant="ghost"
          size="sm"
          className="mx-2 mt-1 mb-1 self-start pl-1.5 text-muted-foreground hover:text-foreground"
          onClick={() => setTokensOpen(false)}
        >
          <Icon icon={ChevronLeft} />
          Components
        </Button>
        <div className="min-h-0 flex-1">
          <TokensEditor
            library={view.library}
            artboards={summaries}
            write={session.writeForResult}
            findUsages={findUsages}
          />
        </div>
      </div>
    );
  }

  return (
    <ThumbnailProvider library={view.library} modes={thumbnailModesFor}>
      <LibraryPanel
        library={view.library}
        insertTarget={insertTarget}
        onInsert={(op) => {
          session.write([op], "Insert component");
        }}
        onLocateDefinition={onLocateDefinition}
        onOpenTokens={() => setTokensOpen(true)}
        renderThumbnail={renderThumbnail}
      />
    </ThumbnailProvider>
  );
}

/** Each component as a live picture, in the editor's theme. */
const renderThumbnail: RenderThumbnail = (definition, variants) => (
  <ComponentThumbnail
    definition={definition}
    variants={variants}
    className="size-full"
  />
);

// ---- assets

function uploadUnavailable(): Promise<never> {
  return Promise.reject(
    new Error(
      "Uploading files from the editor isn't available yet. An agent can add images and fonts to the library.",
    ),
  );
}

function AssetsSlot(_props: PanelSlotProps) {
  const session = useLiveSession();
  const view = useLiveView();
  return (
    <AssetsPanel
      library={view.library}
      assetUrl={(asset) => assetPath(session.projectId, asset.id)}
      write={session.writeForResult}
      upload={uploadUnavailable}
    />
  );
}

// ---- who is here

function PresenceSlot({ className }: PresenceSlotProps) {
  const session = useLiveSession();
  useLiveVersion(session);
  const { actions } = useEditor();
  const following = useEditorState((s) => s.following);
  return (
    <PresenceList
      store={session.presence}
      selfActorId={session.selfActorId}
      followingId={following ?? undefined}
      onToggleFollow={(actorId) =>
        actions.follow(following === actorId ? null : actorId)
      }
      className={className}
    />
  );
}

/** Every live slot. A module constant, so the shell never redraws them all. */
export const LIVE_SLOTS: ShellSlots = {
  canvas: LiveCanvasSlot,
  layers: LayersSlot,
  library: LibrarySlot,
  assets: AssetsSlot,
  inspector: InspectorSlot,
  prototype: LivePrototypeSlot,
  activity: LiveAttributionSlot,
  presence: PresenceSlot,
  issues: LiveIssuesSlot,
  history: LiveHistorySlot,
};
