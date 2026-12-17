// Mirrors crates/protocol/src/actor.rs: people, agents and the runtime.
//
// Every write, history entry, checkpoint, issue and presence record is
// stamped with an actor ID. An agent's actor carries its client kind (so the
// editor can tell a Codex cursor from a Claude Code cursor), model, reasoning
// effort, a short two-word display name for its cursor label and a color.
//
// MCP `initialize` gives only the client's name and version. The model and
// reasoning effort are declared in the required `agent` field of the
// `context` tool, which every agent calls first. Until it does, every
// mutating tool fails with `agent_identity_required`.

import { z } from "zod";
import { ActorIdSchema, AgentSessionIdSchema } from "./ids";

export const ActorKindSchema = z.enum(["person", "agent", "system"]);
export type ActorKind = z.infer<typeof ActorKindSchema>;

/** The agent client that connected. Stable, so the editor can show a mark. */
export const ClientKindSchema = z.enum([
  "codex",
  "claudeCode",
  "claude",
  "cursor",
  "vscode",
  "gemini",
  "other",
]);
export type ClientKind = z.infer<typeof ClientKindSchema>;

/**
 * Best guess from the `clientInfo.name` an MCP client sends in `initialize`.
 * An agent can override it in its declaration.
 */
export function clientKindFromClientName(name: string): ClientKind {
  const lower = name.toLowerCase();
  if (lower.includes("codex")) {
    return "codex";
  }
  if (lower.includes("claude-code") || lower.includes("claude code")) {
    return "claudeCode";
  }
  if (lower.includes("claude")) {
    return "claude";
  }
  if (lower.includes("cursor")) {
    return "cursor";
  }
  if (lower.includes("vscode") || lower.includes("visual studio code")) {
    return "vscode";
  }
  if (lower.includes("gemini")) {
    return "gemini";
  }
  return "other";
}

const CLIENT_KIND_LABELS: Record<ClientKind, string> = {
  codex: "Codex",
  claudeCode: "Claude Code",
  claude: "Claude",
  cursor: "Cursor",
  vscode: "VS Code",
  gemini: "Gemini",
  other: "Agent",
};

/** The label the editor shows next to an agent's name. */
export function clientKindLabel(kind: ClientKind): string {
  return CLIENT_KIND_LABELS[kind];
}

/** The MCP client as reported in `initialize`. */
export const ClientInfoSchema = z.object({
  name: z.string(),
  version: z.string(),
});
export type ClientInfo = z.infer<typeof ClientInfoSchema>;

/** What an agent declares about itself in the `context` tool. */
export const AgentDeclarationSchema = z.object({
  /** The model ID, for example `gpt-6.3-astra` or `claude-sonnet-4-5`. */
  model: z.string(),
  /** `low`, `medium`, `high`, `xhigh`, `max`, or `unknown`. */
  reasoningEffort: z.string(),
  /** A preferred two-word display name. */
  displayName: z.string().optional(),
  /** Overrides the client kind guessed from `clientInfo.name`. */
  clientKind: ClientKindSchema.optional(),
});
export type AgentDeclaration = z.infer<typeof AgentDeclarationSchema>;

/** Identity of an agent actor. */
export const AgentInfoSchema = z.object({
  sessionId: AgentSessionIdSchema,
  client: ClientInfoSchema,
  clientKind: ClientKindSchema,
  model: z.string(),
  reasoningEffort: z.string(),
});
export type AgentInfo = z.infer<typeof AgentInfoSchema>;

/** A person, agent or the runtime. */
export const ActorSchema = z.object({
  id: ActorIdSchema,
  kind: ActorKindSchema,
  /** A person's name, or an agent's two-word name such as `Amber Fox`. */
  displayName: z.string(),
  /** Cursor and attribution color as `#rrggbb`. */
  color: z.string(),
  /** Present exactly when `kind` is `agent`. */
  agent: AgentInfoSchema.optional(),
});
export type Actor = z.infer<typeof ActorSchema>;

/** Longest accepted model or reasoning effort string. */
export const MAX_AGENT_FIELD_LEN = 64;

const NAME_WORD = /^[A-Z][A-Za-z]{1,11}$/;

/**
 * Whether `name` is two words of 2 to 12 ASCII letters each, separated by one
 * space, each starting with a capital letter.
 */
export function isTwoWordName(name: string): boolean {
  const words = name.split(" ");
  return words.length === 2 && words.every((word) => NAME_WORD.test(word));
}

export const AGENT_NAME_ADJECTIVES: readonly string[] = [
  "Amber",
  "Brisk",
  "Cobalt",
  "Coral",
  "Fern",
  "Golden",
  "Indigo",
  "Jade",
  "Lunar",
  "Maple",
  "Nimble",
  "Quiet",
  "Rapid",
  "Silver",
  "Solar",
  "Velvet",
];

export const AGENT_NAME_NOUNS: readonly string[] = [
  "Falcon",
  "Fox",
  "Heron",
  "Lynx",
  "Otter",
  "Owl",
  "Panda",
  "Raven",
  "Robin",
  "Seal",
  "Sparrow",
  "Swift",
  "Tiger",
  "Wren",
  "Yak",
  "Zebra",
];

/** Agent colors, chosen to stay distinct on Light and Dark canvases. */
export const AGENT_COLORS: readonly string[] = [
  "#e5484d",
  "#f76b15",
  "#ffc53d",
  "#46a758",
  "#12a594",
  "#0090ff",
  "#3e63dd",
  "#8e4ec6",
  "#d6409f",
  "#ab6400",
  "#6e56cf",
  "#00a2c7",
];

function seedIndex(seed: number): number {
  return Math.abs(Math.trunc(seed));
}

/**
 * A deterministic two-word display name for an agent from a non-negative
 * integer seed, the same as the runtime's for the same seed.
 */
export function agentDisplayName(seed: number): string {
  const value = seedIndex(seed);
  const adjective = AGENT_NAME_ADJECTIVES[value % 16];
  const noun = AGENT_NAME_NOUNS[Math.floor(value / 16) % 16];
  return `${adjective} ${noun}`;
}

/** A deterministic agent color from a non-negative integer seed. */
export function agentColor(seed: number): string {
  return AGENT_COLORS[seedIndex(seed) % AGENT_COLORS.length];
}
