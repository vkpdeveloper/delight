// Fixture data for the pages tests: three pages, their artboards, two agents
// from different clients on the home page and a fixture actor renderer.

import {
  type Actor,
  type Artboard,
  clientKindLabel,
  type Page,
  type PresenceState,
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

/** Names the actor, its client, model and reasoning effort as plain text. */
export const renderFixtureActor: RenderActor = (actor) => {
  const agent = actor.agent;
  const text =
    agent === undefined
      ? actor.displayName
      : `${actor.displayName} · ${clientKindLabel(agent.clientKind)} · ${agent.model} · ${agent.reasoningEffort}`;
  return <span data-testid="actor-badge">{text}</span>;
};

export const fixturePages: Page[] = [
  { id: "pg_home0001", name: "Home", order: "a0" },
  { id: "pg_checkout1", name: "Checkout", order: "a1" },
  { id: "pg_empty001", name: "Scratch", order: "a2" },
];

function artboard(
  id: string,
  pageId: string,
  name: string,
  order: string,
): Artboard {
  return {
    id,
    pageId,
    name,
    order,
    x: 0,
    y: 0,
    width: 1440,
    height: 900,
    revision: 1,
    modes: {},
    locked: false,
  };
}

export const fixtureArtboards: Artboard[] = [
  artboard("ab_desktop01", "pg_home0001", "Desktop", "a0"),
  artboard("ab_mobile001", "pg_home0001", "Mobile", "a1"),
  artboard("ab_cart00001", "pg_checkout1", "Cart", "a0"),
];

function presence(actor: Actor, pageId: string): PresenceState {
  return {
    actor,
    pageId,
    selection: [],
    activity: "writing",
    updatedAt: "2026-12-17T12:00:00Z",
  };
}

export const fixturePresence: PresenceState[] = [
  presence(cobaltHeron, "pg_home0001"),
  presence(amberFalcon, "pg_home0001"),
  // The same agent twice is listed once.
  presence(cobaltHeron, "pg_home0001"),
];
