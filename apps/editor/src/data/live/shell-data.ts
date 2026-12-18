// The shell's own summary of the project (name, pages, components, who is
// here), kept from the live session. The shell reads one data object for
// the life of the editor, so this fills that object in place and reports
// whether anything the shell shows actually changed.

import type { Activity, Node, NodeId, PresenceState } from "@delight/protocol";
import { agentBrandLabel, agentBrandOf } from "@/components/agent-logo";
import type {
  AgentState,
  ArtboardSummary,
  Collaborator,
  ComponentSummary,
  LayerNode,
  NodeKind,
  ShellData,
} from "@/data/model";
import { compareOrder } from "@/features/layers/tree";
import type { LiveSession } from "./session";

export function emptyShellData(projectId: string): ShellData {
  return {
    project: { id: projectId, name: "", componentCount: 0, tokenCount: 0 },
    pages: [],
    components: [],
    assets: [],
    collaborators: [],
    activity: [],
    issues: [],
    checkpoints: [],
  };
}

function agentState(activity: Activity): AgentState {
  switch (activity) {
    case "writing":
      return "writing";
    case "reading":
      return "reading";
    case "inspecting":
    case "reviewing":
      return "checking";
    default:
      return "idle";
  }
}

/** A stable color slot from an actor's color, so the shell's chips agree. */
function colorSlot(color: string): 1 | 2 | 3 | 4 | 5 | 6 {
  let hash = 0;
  for (const char of color) hash = (hash * 31 + char.charCodeAt(0)) >>> 0;
  return ((hash % 6) + 1) as 1 | 2 | 3 | 4 | 5 | 6;
}

function collaborator(state: PresenceState): Collaborator {
  const actor = state.actor;
  const agent = actor.agent;
  const brand = agent
    ? agentBrandOf(agent.clientKind, agent.client.name)
    : undefined;
  return {
    id: actor.id,
    kind: actor.kind === "agent" ? "agent" : "person",
    name: actor.displayName,
    client:
      brand === undefined
        ? undefined
        : brand === "other" && agent?.client.name
          ? agent.client.name
          : agentBrandLabel(brand),
    brand,
    model: agent?.model,
    colorSlot: colorSlot(actor.color),
    state: agentState(state.activity),
    artboardId: state.cursor?.artboardId ?? state.artboardId,
    activity: state.label,
  };
}

const LAYER_KINDS: Record<Node["kind"], NodeKind> = {
  frame: "frame",
  group: "group",
  text: "text",
  shape: "rectangle",
  image: "image",
  instance: "instance",
};

/**
 * The layer tree of one artboard this editor has loaded, in sibling order.
 * Built only when something reads it, such as a search in the command
 * menu, so a patch never pays for it.
 */
export function layersOf(
  nodes: ReadonlyMap<NodeId, Node> | undefined,
): LayerNode[] {
  if (!nodes) return [];
  const byParent = new Map<string, Node[]>();
  for (const node of nodes.values()) {
    // A node whose parent is not loaded here sits at the artboard root,
    // as in the layers panel, so search still finds it.
    const key =
      node.parentId !== undefined && nodes.has(node.parentId)
        ? node.parentId
        : "";
    const siblings = byParent.get(key);
    if (siblings) siblings.push(node);
    else byParent.set(key, [node]);
  }
  const build = (parentId: string): LayerNode[] =>
    (byParent.get(parentId) ?? []).sort(compareOrder).map((node) => {
      const children = build(node.id);
      return {
        id: node.id,
        name: node.name,
        kind: LAYER_KINDS[node.kind],
        hidden: node.visible === false || undefined,
        locked: node.locked || undefined,
        componentId: node.instance?.componentId,
        children: children.length > 0 ? children : undefined,
      };
    });
  return build("");
}

/** One layer tree per nodes map, since a view keeps its maps until it changes. */
const layerTrees = new WeakMap<ReadonlyMap<NodeId, Node>, LayerNode[]>();

function cachedLayersOf(
  nodes: ReadonlyMap<NodeId, Node> | undefined,
): LayerNode[] {
  if (!nodes) return [];
  let tree = layerTrees.get(nodes);
  if (!tree) {
    tree = layersOf(nodes);
    layerTrees.set(nodes, tree);
  }
  return tree;
}

/**
 * Fills `data` from the session. Returns a key that changes only when
 * something the shell draws changed, so the app redraws the shell rarely.
 */
export function fillShellData(data: ShellData, session: LiveSession): string {
  const state = session.state;
  const view = session.view();
  const library = view.library;

  data.project.id = session.projectId;
  data.project.name = state.project?.name ?? "";
  data.project.componentCount = library.components.length;
  data.project.tokenCount = library.variables.length;

  data.pages = view.pages.map((page) => ({
    id: page.id,
    name: page.name,
    artboards: session.artboardsOnPage(page.id, view).map(
      (artboard): ArtboardSummary => ({
        id: artboard.id,
        name: artboard.name,
        kind: "artboard",
        x: artboard.x,
        y: artboard.y,
        width: artboard.width,
        height: artboard.height,
        locked: artboard.locked || undefined,
        // The current layers each time it is read, so the command menu
        // finds every layer of the loaded artboards.
        get children() {
          return cachedLayersOf(session.view().nodes.get(artboard.id));
        },
      }),
    ),
  }));

  data.components = library.components.map(
    (component): ComponentSummary => ({
      id: component.id,
      name: component.name,
      group: component.source.foundation ?? "Components",
      variants: component.variants.map((axis) => axis.name),
      instanceCount: 0,
    }),
  );

  data.assets = library.assets.map((asset) => ({
    id: asset.id,
    name: asset.name,
    kind: asset.kind,
    detail:
      asset.width && asset.height
        ? `${asset.width} × ${asset.height}`
        : asset.mime,
  }));

  const self = session.selfActorId;
  data.collaborators = [...state.presence.values()]
    .filter((item) => item.actor.id !== self && item.actor.kind !== "system")
    .map(collaborator);

  return JSON.stringify([
    data.project,
    data.pages.map((page) => [
      page.id,
      page.name,
      page.artboards.map((artboard) => [artboard.id, artboard.name]),
    ]),
    data.components.length,
    data.assets.length,
    data.collaborators.map((item) => [
      item.id,
      item.name,
      item.state,
      item.artboardId,
      item.activity,
    ]),
  ]);
}
