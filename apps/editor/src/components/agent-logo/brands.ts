// Which agent tool an agent runs in, as a brand the editor has a logo for.
// The protocol's client kind names the common hosts; anything else is
// guessed from the name the MCP client sent when it connected.

import type { ClientKind } from "@delight/protocol";

export const AGENT_BRANDS = [
  "claudeCode",
  "claude",
  "codex",
  "cursor",
  "copilot",
  "antigravity",
  "gemini",
  "opencode",
  "zed",
  "junie",
  "windsurf",
  "cline",
  "kiro",
  "amp",
  "rooCode",
  "other",
] as const;

export type AgentBrand = (typeof AGENT_BRANDS)[number];

const LABELS: Record<AgentBrand, string> = {
  claudeCode: "Claude Code",
  claude: "Claude",
  codex: "Codex",
  cursor: "Cursor",
  copilot: "GitHub Copilot",
  antigravity: "Antigravity",
  gemini: "Gemini CLI",
  opencode: "OpenCode",
  zed: "Zed",
  junie: "Junie",
  windsurf: "Windsurf",
  cline: "Cline",
  kiro: "Kiro",
  amp: "Amp",
  rooCode: "Roo Code",
  other: "Agent",
};

/** The tool's name as people say it: `Claude Code`, `GitHub Copilot`. */
export function agentBrandLabel(brand: AgentBrand): string {
  return LABELS[brand];
}

const FROM_KIND: Record<Exclude<ClientKind, "other">, AgentBrand> = {
  codex: "codex",
  claudeCode: "claudeCode",
  claude: "claude",
  cursor: "cursor",
  // VS Code's MCP client is GitHub Copilot's agent mode.
  vscode: "copilot",
  gemini: "gemini",
};

/** Names an MCP client may send, checked in order; the first match wins. */
const NAME_PATTERNS: ReadonlyArray<readonly [RegExp, AgentBrand]> = [
  [/claude[\s_-]?code/i, "claudeCode"],
  [/codex/i, "codex"],
  [/claude/i, "claude"],
  [/antigravity/i, "antigravity"],
  // Only Copilot's own names: other GitHub tools, such as an Actions
  // runner, aren't Copilot.
  [/copilot/i, "copilot"],
  [/cursor/i, "cursor"],
  [/open[\s_-]?code/i, "opencode"],
  [/\bzed\b/i, "zed"],
  [/junie/i, "junie"],
  [/windsurf|codeium/i, "windsurf"],
  // Roo Code began as a fork of Cline and some builds still say so.
  [/\broo\b|roo[\s_-]?(code|cline)/i, "rooCode"],
  [/cline/i, "cline"],
  [/kiro/i, "kiro"],
  [/\bamp\b|ampcode/i, "amp"],
  [/gemini/i, "gemini"],
  [/visual studio code|vscode|vs code/i, "copilot"],
];

/** The brand an MCP client name points to, or `other`. */
export function agentBrandFromClientName(name: string): AgentBrand {
  for (const [pattern, brand] of NAME_PATTERNS) {
    if (pattern.test(name)) return brand;
  }
  return "other";
}

/**
 * The brand of an agent from its client kind and, when the kind is
 * `other`, the client's own name.
 */
export function agentBrandOf(
  kind: ClientKind | undefined,
  clientName = "",
): AgentBrand {
  if (kind !== undefined && kind !== "other") return FROM_KIND[kind];
  return agentBrandFromClientName(clientName);
}
