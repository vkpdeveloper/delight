import type { AgentColorSlot, Collaborator } from "@/data/model";
import { cn } from "@/lib/utils";

/** Static class names per agent colour, so Tailwind can see them. */
export const AGENT_BG: Record<AgentColorSlot, string> = {
  1: "bg-agent-1",
  2: "bg-agent-2",
  3: "bg-agent-3",
  4: "bg-agent-4",
  5: "bg-agent-5",
  6: "bg-agent-6",
};

export const AGENT_TEXT: Record<AgentColorSlot, string> = {
  1: "text-agent-1",
  2: "text-agent-2",
  3: "text-agent-3",
  4: "text-agent-4",
  5: "text-agent-5",
  6: "text-agent-6",
};

export const AGENT_RING: Record<AgentColorSlot, string> = {
  1: "ring-agent-1",
  2: "ring-agent-2",
  3: "ring-agent-3",
  4: "ring-agent-4",
  5: "ring-agent-5",
  6: "ring-agent-6",
};

export const AGENT_BORDER: Record<AgentColorSlot, string> = {
  1: "border-agent-1",
  2: "border-agent-2",
  3: "border-agent-3",
  4: "border-agent-4",
  5: "border-agent-5",
  6: "border-agent-6",
};

export const STATE_WORD: Record<Collaborator["state"], string> = {
  reading: "Reading",
  writing: "Writing",
  checking: "Checking",
  done: "Done",
  idle: "Idle",
};

export function isWorking(collaborator: Collaborator): boolean {
  return (
    collaborator.state === "reading" ||
    collaborator.state === "writing" ||
    collaborator.state === "checking"
  );
}

/** "GPT-6.3 Astra · high effort", or whatever part is known. */
export function describeModel(actor: {
  model?: string;
  reasoningEffort?: string;
}): string | null {
  const parts = [
    actor.model,
    actor.reasoningEffort ? `${actor.reasoningEffort} effort` : undefined,
  ].filter(Boolean);
  return parts.length > 0 ? parts.join(" · ") : null;
}

function initials(name: string): string {
  const words = name.trim().split(/\s+/);
  const first = words[0]?.[0] ?? "";
  const second =
    words.length > 1 ? (words[1]?.[0] ?? "") : (words[0]?.[1] ?? "");
  return `${first}${second}`.toUpperCase();
}

export interface AvatarProps {
  collaborator: Collaborator;
  size?: "sm" | "md";
  className?: string;
}

/**
 * People are circles; agents are rounded squares in their agent colour,
 * with a breathing dot while they work.
 */
export function Avatar({ collaborator, size = "md", className }: AvatarProps) {
  const agent = collaborator.kind === "agent";
  const slot = collaborator.colorSlot ?? 1;
  return (
    <span
      // Initials are drawn as decoration, so the visible label of any button
      // holding an avatar is the person's name, as screen readers hear it.
      data-initials={initials(collaborator.name)}
      className={cn(
        "relative inline-flex shrink-0 select-none items-center justify-center font-semibold before:content-[attr(data-initials)]",
        size === "md" ? "size-6 text-2xs" : "size-5 text-[10px]",
        agent
          ? cn("rounded-md text-agent-foreground", AGENT_BG[slot])
          : "rounded-full bg-muted text-foreground ring-1 ring-border",
        className,
      )}
    >
      <span className="sr-only">{collaborator.name}</span>
      {agent && isWorking(collaborator) ? (
        <span
          className={cn(
            "absolute -right-0.5 -bottom-0.5 size-2 animate-agent-dots rounded-full ring-2 ring-island",
            AGENT_BG[slot],
          )}
        />
      ) : null}
    </span>
  );
}
