import { AgentLogo } from "@/components/agent-logo";
import type { ActorIdentity, AgentColorSlot, Collaborator } from "@/data/model";
import { readableModelName } from "@/lib/model-name";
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
  1: "outline-agent-1",
  2: "outline-agent-2",
  3: "outline-agent-3",
  4: "outline-agent-4",
  5: "outline-agent-5",
  6: "outline-agent-6",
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

/**
 * The agent's model as a person would say it, such as `Claude Opus 5.5`,
 * or null when it didn't say. Reasoning effort is never shown.
 */
export function describeModel(actor: { model?: string }): string | null {
  return readableModelName(actor.model);
}

/**
 * The agent's tool and model, such as `Claude Code · Claude Opus 5.5`, or
 * whatever part is known; null for people.
 */
export function describeAgent(actor: ActorIdentity): string | null {
  if (actor.kind !== "agent") return null;
  const model = describeModel(actor);
  const parts = [
    actor.client && actor.client !== actor.name ? actor.client : undefined,
    model ?? undefined,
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
 * People are circles; agents are rounded squares showing their tool's real
 * logo, ringed in their agent colour, with a breathing dot while they work.
 * An agent whose tool Delight doesn't know shows initials on its colour.
 */
export function Avatar({ collaborator, size = "md", className }: AvatarProps) {
  const agent = collaborator.kind === "agent";
  const slot = collaborator.colorSlot ?? 1;
  const brand = agent ? collaborator.brand : undefined;
  const logo = brand !== undefined && brand !== "other";
  return (
    <span
      // Initials are drawn as decoration, so the visible label of any button
      // holding an avatar is the person's name, as screen readers hear it.
      data-initials={logo ? undefined : initials(collaborator.name)}
      data-agent-brand={brand}
      className={cn(
        "relative inline-flex shrink-0 select-none items-center justify-center font-semibold",
        !logo && "before:content-[attr(data-initials)]",
        size === "md" ? "size-6 text-2xs" : "size-5 text-[10px]",
        agent
          ? logo
            ? // The agent's color edge sits inside the tile, over its logo.
              cn(
                "rounded-md outline-[1.5px] -outline-offset-[1.5px]",
                AGENT_RING[slot],
              )
            : cn("rounded-md text-agent-foreground", AGENT_BG[slot])
          : "rounded-full bg-muted text-foreground inset-ring inset-ring-border",
        className,
      )}
    >
      {logo ? (
        <AgentLogo
          name={brand}
          variant="tile"
          className="size-full rounded-md"
        />
      ) : null}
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
