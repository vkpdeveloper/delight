// What the Connect an agent dialog gives: one prompt, with Delight's MCP
// address and a token in it, that an agent follows to add Delight to its own
// MCP settings. Agents know how to add their own MCP servers, so nobody has
// to pick a tool or run a command.

import type { AgentLogoName } from "@/components/agent-logo";

/** The name Delight's server gets in the agent's settings. */
export const SERVER_NAME = "delight";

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

/**
 * The prompt that has an agent add Delight to its own MCP settings, split
 * around the token so the dialog can put its Make token link there.
 */
export function agentPromptParts(url: string): {
  before: string;
  after: string;
} {
  return {
    before: [
      "Add the Delight MCP server to your own MCP settings so you can use Delight's design tools.",
      "",
      `- Name: ${SERVER_NAME}`,
      `- Transport: Streamable HTTP (type "http")`,
      `- URL: ${url}`,
      "- Header: Authorization: Bearer ",
    ].join("\n"),
    after: [
      "",
      "",
      `Use your own command or settings file for MCP servers. Add it for my user so it works in every project, and keep the servers that are already there. If a server named ${SERVER_NAME} already exists, replace it. If you need a restart or reload to see new servers, tell me exactly what to restart.`,
      "",
      "Then check that it works by listing Delight's tools.",
    ].join("\n"),
  };
}

/** The whole prompt, with the agent's token in it. */
export function agentPrompt(url: string, token: string): string {
  const { before, after } = agentPromptParts(url);
  return `${before}${token}${after}`;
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
