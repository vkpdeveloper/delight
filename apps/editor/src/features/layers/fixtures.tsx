// Fixture data for the layers tests: a small page, a 100,000-node page, two
// agents from different clients and a fixture actor renderer.

import {
  type Actor,
  type Artboard,
  clientKindLabel,
  type Node,
  type Op,
} from "@delight/protocol";
import type { RenderActor } from "./types";

export const amberFalcon: Actor = {
  id: "act_amberfalcon01",
  kind: "agent",
  displayName: "Amber Falcon",
  color: "#b45309",
  agent: {
    sessionId: "ses_amberfalcon01",
    client: { name: "codex-mcp-client", version: "0.98.0" },
    clientKind: "codex",
    model: "gpt-6.3-astra",
    reasoningEffort: "high",
  },
};

export const cobaltHeron: Actor = {
  id: "act_cobaltheron01",
  kind: "agent",
  displayName: "Cobalt Heron",
  color: "#0369a1",
  agent: {
    sessionId: "ses_cobaltheron01",
    client: { name: "claude-code", version: "2.4.0" },
    clientKind: "claudeCode",
    model: "claude-sonnet-4-5",
    reasoningEffort: "medium",
  },
};

export const kuru: Actor = {
  id: "act_person0001",
  kind: "person",
  displayName: "Kuru",
  color: "#5452d1",
};

export const fixtureActors: ReadonlyMap<string, Actor> = new Map(
  [amberFalcon, cobaltHeron, kuru].map((actor) => [actor.id, actor]),
);

/** Names the actor, its client, model and reasoning effort as plain text. */
export const renderFixtureActor: RenderActor = (actor) => {
  const agent = actor.agent;
  const text =
    agent === undefined
      ? actor.displayName
      : `${actor.displayName} · ${clientKindLabel(agent.clientKind)} · ${agent.model} · ${agent.reasoningEffort}`;
  return <span data-testid="actor-badge">{text}</span>;
};

export function artboard(
  fields: Pick<Artboard, "id" | "name" | "order"> & Partial<Artboard>,
): Artboard {
  return {
    pageId: "pg_home0001",
    x: 0,
    y: 0,
    width: 1440,
    height: 900,
    revision: 1,
    modes: {},
    locked: false,
    ...fields,
  };
}

export function node(
  fields: Pick<Node, "id" | "artboardId" | "order" | "kind" | "name"> &
    Partial<Node>,
): Node {
  return {
    visible: true,
    locked: false,
    props: {},
    lastEditedRevision: 0,
    ...fields,
  };
}

export const smallArtboards: Artboard[] = [
  artboard({ id: "ab_mobile001", name: "Mobile", order: "a1" }),
  artboard({ id: "ab_desktop01", name: "Desktop", order: "a0" }),
];

export const smallNodes: Node[] = [
  node({
    id: "n_footer01",
    artboardId: "ab_desktop01",
    order: "a3",
    kind: "frame",
    name: "Footer",
  }),
  node({
    id: "n_header01",
    artboardId: "ab_desktop01",
    order: "a0",
    kind: "frame",
    name: "Header",
  }),
  node({
    id: "n_logo0001",
    artboardId: "ab_desktop01",
    parentId: "n_header01",
    order: "a0",
    kind: "image",
    name: "Logo",
  }),
  node({
    id: "n_navlinks1",
    artboardId: "ab_desktop01",
    parentId: "n_header01",
    order: "a1",
    kind: "frame",
    name: "Nav",
  }),
  node({
    id: "n_title001",
    artboardId: "ab_desktop01",
    order: "a1",
    kind: "text",
    name: "Title",
    props: { content: { kind: "string", value: "Welcome back" } },
    lastEditedBy: cobaltHeron.id,
    lastEditedRevision: 3,
  }),
  node({
    id: "n_button01",
    artboardId: "ab_desktop01",
    order: "a2",
    kind: "instance",
    name: "Button",
    instance: { componentId: "cmp_button01", variants: {}, props: {} },
    lastEditedBy: amberFalcon.id,
    lastEditedRevision: 2,
  }),
  node({
    id: "n_mheader1",
    artboardId: "ab_mobile001",
    order: "a0",
    kind: "frame",
    name: "Header",
  }),
];

function key(index: number): string {
  return `a${index.toString().padStart(5, "0")}`;
}

/**
 * A page of `artboards` artboards, each with `frames` frames of `texts` text
 * layers. The defaults make exactly 100,000 nodes.
 */
export function bigPage(artboards = 10, frames = 100, texts = 99) {
  const boards: Artboard[] = [];
  const nodes: Node[] = [];
  for (let a = 0; a < artboards; a++) {
    const artboardId = `ab_big${a.toString().padStart(5, "0")}`;
    boards.push(
      artboard({ id: artboardId, name: `Screen ${a + 1}`, order: key(a) }),
    );
    for (let f = 0; f < frames; f++) {
      const frameId = `n_f${a.toString().padStart(3, "0")}${f.toString().padStart(4, "0")}`;
      nodes.push(
        node({
          id: frameId,
          artboardId,
          order: key(f),
          kind: "frame",
          name: `Row ${f + 1}`,
        }),
      );
      for (let t = 0; t < texts; t++) {
        nodes.push(
          node({
            id: `n_t${a.toString().padStart(3, "0")}${f.toString().padStart(4, "0")}${t.toString().padStart(3, "0")}`,
            artboardId,
            parentId: frameId,
            order: key(t),
            kind: "text",
            name: `Cell ${t + 1}`,
          }),
        );
      }
    }
  }
  return { artboards: boards, nodes };
}

/** A stand-in for the runtime: applies the node patches the panel emits. */
export function applyPatches(
  nodes: readonly Node[],
  ops: readonly Op[],
): Node[] {
  let next = [...nodes];
  for (const op of ops) {
    if (op.op !== "patchNode") {
      continue;
    }
    next = next.map((item) =>
      item.id === op.nodeId
        ? {
            ...item,
            name: op.name ?? item.name,
            visible: op.visible ?? item.visible,
            locked: op.locked ?? item.locked,
          }
        : item,
    );
  }
  return next;
}
