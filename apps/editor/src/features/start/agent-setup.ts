// What the Connect an agent dialog gives: one prompt, with Delight's MCP
// address and a token in it, that an agent follows to add Delight to its own
// MCP settings. Agents know how to add their own MCP servers, so nobody has
// to pick a tool or run a command.

import type { AgentLogoName } from "@/components/agent-logo";

/** The name Delight's server gets in the agent's settings. */
export const SERVER_NAME = "delight";

/** Stands in for the token until one is made. */
export const TOKEN_PLACEHOLDER = "YOUR_DELIGHT_TOKEN";

export interface SupportedAgent {
  logo: AgentLogoName;
  label: string;
}

/**
 * Agents that can add an MCP server to their own settings from a prompt,
 * the most used first. The dialog shows them; nobody has to pick one.
 */
export const SUPPORTED_AGENTS: readonly SupportedAgent[] = [
  { logo: "claudeCode", label: "Claude Code" },
  { logo: "codex", label: "Codex" },
  { logo: "cursor", label: "Cursor" },
  { logo: "copilot", label: "GitHub Copilot" },
  { logo: "antigravity", label: "Antigravity" },
  { logo: "opencode", label: "OpenCode" },
  { logo: "junie", label: "Junie" },
];

export interface PromptInput {
  /** The MCP address, as the server reports it. */
  url: string;
  /** The agent's token, or null before one is made. */
  token: string | null;
}

/** The prompt that has an agent add Delight to its own MCP settings. */
export function agentPrompt({ url, token }: PromptInput): string {
  return [
    "Add the Delight MCP server to your own MCP settings so you can use Delight's design tools.",
    "",
    `- Name: ${SERVER_NAME}`,
    `- Transport: Streamable HTTP (type "http")`,
    `- URL: ${url}`,
    `- Header: Authorization: Bearer ${token ?? TOKEN_PLACEHOLDER}`,
    "",
    `Use your own command or settings file for MCP servers. Add it for my user so it works in every project, and keep the servers that are already there. If a server named ${SERVER_NAME} already exists, replace it. If you need a restart or reload to see new servers, tell me exactly what to restart.`,
    "",
    "Then check that it works by listing Delight's tools.",
  ].join("\n");
}

/** A name for a token made in the dialog, so tokens tell apart in `delight agents`. */
export function tokenName(now: Date): string {
  const when = now.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return `Agent, ${when}`;
}
