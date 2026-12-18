// ActorAvatar: an actor's picture. An agent shows its tool's real logo,
// ringed in the agent's own color; a person shows initials on a circle.

import type { Actor } from "@delight/protocol";
import { AgentLogo } from "@/components/agent-logo";
import { cn } from "@/lib/utils";
import {
  actorBrand,
  actorClientKind,
  actorInitials,
  readableTextColor,
} from "./actor-text";

export interface ActorAvatarProps {
  actor: Actor;
  size?: "sm" | "md" | "lg";
  /** Shows a softly breathing dot in the actor's color. */
  working?: boolean;
  className?: string;
}

const AVATAR_SIZES = {
  sm: "size-4 text-[8px]",
  md: "size-6 text-[10px]",
  lg: "size-8 text-xs",
} as const;

/**
 * The actor's avatar. An agent shows its tool's logo on a rounded square
 * ringed in the agent's own color, so two Claude Code agents still look
 * apart; an agent whose tool Delight doesn't know shows its initials on its
 * color instead. A person is a circle with initials.
 */
export function ActorAvatar({
  actor,
  size = "sm",
  working = false,
  className,
}: ActorAvatarProps) {
  const brand = actorBrand(actor);
  const logo = brand !== undefined && brand !== "other";
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative inline-flex shrink-0 select-none items-center justify-center font-semibold",
        AVATAR_SIZES[size],
        actor.kind === "agent"
          ? size === "sm"
            ? "rounded-[4px]"
            : "rounded-md"
          : "rounded-full",
        className,
      )}
      data-agent-brand={brand}
      data-avatar-shape={actor.kind === "agent" ? "square" : "circle"}
      data-client-kind={actorClientKind(actor)}
      data-color={actor.color}
      style={
        logo
          ? { boxShadow: `0 0 0 1.5px ${actor.color}` }
          : {
              backgroundColor: actor.color,
              color: readableTextColor(actor.color),
            }
      }
    >
      {logo ? (
        <AgentLogo
          name={brand}
          variant="tile"
          className={cn(
            "size-full",
            size === "sm" ? "rounded-[4px]" : "rounded-md",
          )}
        />
      ) : (
        actorInitials(actor.displayName)
      )}
      {working ? (
        <span
          className="absolute -right-0.5 -bottom-0.5 size-2 rounded-full ring-2 ring-card motion-safe:animate-pulse"
          data-working="true"
          style={{ backgroundColor: actor.color }}
        />
      ) : null}
    </span>
  );
}
