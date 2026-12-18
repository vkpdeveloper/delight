// Fixture actors and presence for tests and the dev preview: two agents from
// different clients and a person, as the plan's Wave 1 rules ask.

import type {
  Activity,
  Actor,
  CursorTarget,
  PresenceState,
} from "@delight/protocol";

export const amberFalcon: Actor = {
  id: "act_amberfalcon01",
  kind: "agent",
  displayName: "Amber Falcon",
  color: "#f76b15",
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
  color: "#3e63dd",
  agent: {
    sessionId: "ses_cobaltheron01",
    client: { name: "claude-code", version: "2.3.1" },
    clientKind: "claudeCode",
    model: "claude-sonnet-4-5",
    reasoningEffort: "medium",
  },
};

export const mayaChen: Actor = {
  id: "act_mayachen0001",
  kind: "person",
  displayName: "Maya Chen",
  color: "#0090ff",
};

export const PAGE_ID = "pg_homepage0001";
export const ARTBOARD_ID = "ab_homedesktop1";
export const PROJECT_ID = "prj_delightdemo1";

export function nodeCursor(
  nodeId: string,
  artboardId = ARTBOARD_ID,
): CursorTarget {
  return { kind: "node", artboardId, nodeId };
}

export function pointCursor(
  x: number,
  y: number,
  artboardId = ARTBOARD_ID,
): CursorTarget {
  return { kind: "point", artboardId, x, y };
}

export function presenceOf(
  actor: Actor,
  options: {
    cursor?: CursorTarget;
    activity?: Activity;
    label?: string;
    artboardId?: string;
    pageId?: string;
  } = {},
): PresenceState {
  const state: PresenceState = {
    actor,
    pageId: options.pageId ?? PAGE_ID,
    artboardId: options.artboardId ?? options.cursor?.artboardId ?? ARTBOARD_ID,
    selection: [],
    activity: options.activity ?? "idle",
    updatedAt: "2026-12-17T12:00:00Z",
  };
  if (options.cursor !== undefined) {
    state.cursor = options.cursor;
  }
  if (options.label !== undefined) {
    state.label = options.label;
  }
  return state;
}
