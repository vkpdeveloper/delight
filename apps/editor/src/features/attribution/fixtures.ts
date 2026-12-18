// Fixture changes for tests and the dev preview: a Codex agent and a Claude
// Code agent working on Billing, a person, and a checkpoint.

import type {
  Actor,
  Artboard,
  Checkpoint,
  HistoryEntry,
  Node,
} from "@delight/protocol";
import type { AttributionSource, FeedPage, FeedQuery } from "./types";

export const PROJECT_ID = "prj_atom0000001";
export const BILLING = "ab_billing0001";
export const PROFILE = "ab_profile0001";

export const codexAgent: Actor = {
  id: "act_amberfalcon01",
  kind: "agent",
  displayName: "Amber Falcon",
  color: "#f76b15",
  agent: {
    sessionId: "ses_amberfalcon01",
    client: { name: "codex-mcp-client", version: "0.80.0" },
    clientKind: "codex",
    model: "gpt-6.3-astra",
    reasoningEffort: "high",
  },
};

export const claudeAgent: Actor = {
  id: "act_cobaltheron01",
  kind: "agent",
  displayName: "Cobalt Heron",
  color: "#3e63dd",
  agent: {
    sessionId: "ses_cobaltheron01",
    client: { name: "claude-code", version: "2.1.0" },
    clientKind: "claudeCode",
    model: "claude-sonnet-4-5",
    reasoningEffort: "medium",
  },
};

export const person: Actor = {
  id: "act_mayachen0001",
  kind: "person",
  displayName: "Maya Chen",
  color: "#0090ff",
};

export function entry(
  sequence: number,
  actor: Actor,
  options: {
    artboardRevision?: number;
    artboardId?: string;
    label?: string;
    created?: number;
    updated?: number;
    deleted?: number;
    at?: string;
  } = {},
): HistoryEntry {
  const artboardId = options.artboardId ?? BILLING;
  return {
    sequence,
    operationId: `op_fixture${String(sequence).padStart(4, "0")}`,
    actor,
    label: options.label,
    at:
      options.at ??
      new Date(Date.UTC(2026, 11, 18, 9, 0, sequence)).toISOString(),
    generation: 1,
    documentRevision: 3,
    libraryRevision: 2,
    artboards: { [artboardId]: options.artboardRevision ?? sequence },
    summary: {
      created: options.created ?? 0,
      updated: options.updated ?? 1,
      deleted: options.deleted ?? 0,
      artboardIds: [artboardId],
      componentIds: [],
      variableIds: [],
    },
    undoable: true,
  };
}

export const ENTRIES: HistoryEntry[] = [
  entry(4, claudeAgent, { label: "Relabel the save button" }),
  entry(3, codexAgent, { label: "Relabel the upgrade button" }),
  entry(2, claudeAgent, { label: "Add a save button", created: 1, updated: 0 }),
  entry(1, codexAgent, {
    label: "Add an upgrade button",
    created: 1,
    updated: 0,
  }),
];

export const CHECKPOINT: Checkpoint = {
  id: "cp_beforebilling01",
  name: "Before billing work",
  note: "",
  author: person,
  createdAt: new Date(Date.UTC(2026, 11, 18, 8, 59, 0)).toISOString(),
  generation: 1,
  documentRevision: 3,
  libraryRevision: 2,
  changedArtboards: [BILLING],
  automatic: false,
  bytes: 2048,
};

export const ARTBOARDS = new Map<string, Artboard>([
  [
    BILLING,
    {
      id: BILLING,
      pageId: "pg_atomhome0001",
      name: "Billing",
      x: 0,
      y: 0,
      width: 1280,
      height: 800,
      order: "a0",
      modes: {},
      locked: false,
      revision: 4,
    } as Artboard,
  ],
]);

export function node(
  id: string,
  lastEditedBy: string | undefined,
  lastEditedRevision: number,
): Node {
  return {
    id,
    artboardId: BILLING,
    parentId: "n_billingmain1",
    order: "a0",
    kind: "instance",
    name: "Button",
    visible: true,
    locked: false,
    props: {},
    lastEditedBy,
    lastEditedRevision,
  } as Node;
}

/** A source that filters the fixtures the way the runtime does. */
export function fixtureSource(
  entries: readonly HistoryEntry[] = ENTRIES,
  checkpoints: readonly Checkpoint[] = [CHECKPOINT],
): AttributionSource & { calls: FeedQuery[] } {
  const calls: FeedQuery[] = [];
  return {
    calls,
    async list(query: FeedQuery): Promise<FeedPage> {
      calls.push(query);
      const keep = (actor: Actor) =>
        (query.actorId === undefined || actor.id === query.actorId) &&
        (query.clientKind === undefined ||
          actor.agent?.clientKind === query.clientKind);
      return {
        entries: entries.filter(
          (item) =>
            keep(item.actor) &&
            (query.artboardId === undefined ||
              query.artboardId in item.artboards),
        ),
        checkpoints: query.cursor
          ? []
          : checkpoints.filter((item) => keep(item.author)),
      };
    },
  };
}
