import type { Actor, CursorTarget } from "@delight/protocol";

/** Two agents from different clients, as every Wave 1 test uses. */
export const amberFalcon: Actor = {
  id: "act_amberfalcon01",
  kind: "agent",
  displayName: "Amber Falcon",
  color: "#e5484d",
  agent: {
    sessionId: "ses_amberfalcon01",
    client: { name: "codex-mcp-client", version: "0.9.0" },
    clientKind: "codex",
    model: "gpt-6.3-astra",
    reasoningEffort: "high",
  },
};

export const cobaltHeron: Actor = {
  id: "act_cobaltheron01",
  kind: "agent",
  displayName: "Cobalt Heron",
  color: "#0090ff",
  agent: {
    sessionId: "ses_cobaltheron01",
    client: { name: "claude-code", version: "2.3.1" },
    clientKind: "claudeCode",
    model: "claude-sonnet-4-5",
    reasoningEffort: "medium",
  },
};

export const person: Actor = {
  id: "act_personkuru01",
  kind: "person",
  displayName: "Kuru",
  color: "#5452d1",
};

export const artboardId = "ab_billing0001";

/** A cursor on a node of the test artboard. */
export function onNode(nodeId: string): CursorTarget {
  return { kind: "node", artboardId, nodeId };
}

/** A cursor at a point on the test artboard. */
export function atPoint(x: number, y: number): CursorTarget {
  return { kind: "point", artboardId, x, y };
}
