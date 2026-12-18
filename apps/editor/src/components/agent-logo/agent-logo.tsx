// The real marks of the agent tools that connect to Delight. See README.md
// for where they come from and how to add one.

import { cn } from "@/lib/utils";
import antigravity from "./logos/antigravity.svg?url";
import claude from "./logos/claude.svg?url";
import claudeCode from "./logos/claude-code.svg?url";
import codex from "./logos/codex.svg?url";
import copilot from "./logos/copilot.svg?url";
import cursor from "./logos/cursor.svg?url";
import junie from "./logos/junie.svg?url";
import opencode from "./logos/opencode.svg?url";

export type AgentLogoName =
  | "claudeCode"
  /** Claude Desktop and the Claude app. */
  | "claude"
  | "codex"
  | "cursor"
  /** GitHub Copilot. */
  | "copilot"
  | "antigravity"
  | "opencode"
  | "junie";

/** Marks with their own colors. */
const IMAGE: Partial<Record<AgentLogoName, string>> = {
  claudeCode,
  claude,
  codex,
  antigravity,
  junie,
};

/** One-color marks, drawn in the text color. */
const MASK: Partial<Record<AgentLogoName, string>> = {
  cursor,
  copilot,
  opencode,
};

export const AGENT_LOGO_NAMES: readonly AgentLogoName[] = [
  "claudeCode",
  "claude",
  "codex",
  "cursor",
  "copilot",
  "antigravity",
  "opencode",
  "junie",
];

export interface AgentLogoProps {
  name: AgentLogoName;
  /** Size it here; 16px when nothing is given. */
  className?: string;
}

/** An agent tool's mark, hidden from assistive tech: name the tool in text. */
export function AgentLogo({ name, className }: AgentLogoProps) {
  const classes = cn("inline-block size-4 shrink-0", className);
  const mask = MASK[name];
  if (mask !== undefined) {
    return (
      <span
        aria-hidden="true"
        data-agent-logo={name}
        className={cn(classes, "bg-current")}
        style={{
          maskImage: `url("${mask}")`,
          maskSize: "contain",
          maskRepeat: "no-repeat",
          maskPosition: "center",
        }}
      />
    );
  }
  return (
    <img
      aria-hidden="true"
      alt=""
      data-agent-logo={name}
      src={IMAGE[name]}
      draggable={false}
      className={cn(classes, "object-contain")}
    />
  );
}
