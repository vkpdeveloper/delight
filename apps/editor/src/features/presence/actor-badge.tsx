// ActorBadge: the one way Delight shows who did something. The actor's
// color, two-word name and, for agents, a client mark (Codex, Claude Code,
// Claude and so on), with client, model and reasoning effort on hover or
// focus. People are circles, agents rounded squares.

import type { Actor } from "@delight/protocol";
import { useRef } from "react";
import { cn } from "@/lib/utils";
import { ActorDetails, useDetailsDisclosure } from "./actor-details";
import {
  actorAccessibleName,
  actorClientKind,
  actorInitials,
  readableTextColor,
} from "./actor-text";
import { ClientMark } from "./marks";

export type ActorBadgeSize = "avatar" | "compact" | "full";

export interface ActorAvatarProps {
  actor: Actor;
  size?: "sm" | "md";
  /** Shows a softly breathing dot in the actor's color. */
  working?: boolean;
  className?: string;
}

/** The actor's colored square (agent) or circle (person) with initials. */
export function ActorAvatar({
  actor,
  size = "sm",
  working = false,
  className,
}: ActorAvatarProps) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "relative inline-flex shrink-0 select-none items-center justify-center font-semibold",
        size === "sm" ? "size-4 text-[8px]" : "size-6 text-[10px]",
        actor.kind === "agent" ? "rounded-[4px]" : "rounded-full",
        className,
      )}
      data-avatar-shape={actor.kind === "agent" ? "square" : "circle"}
      data-color={actor.color}
      style={{
        backgroundColor: actor.color,
        color: readableTextColor(actor.color),
      }}
    >
      {actorInitials(actor.displayName)}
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

export interface ActorBadgeProps {
  actor: Actor;
  /**
   * `avatar` shows only the avatar, `compact` adds the name and the mark's
   * glyph, `full` adds the mark's label text too.
   */
  size?: ActorBadgeSize;
  working?: boolean;
  onClick?: () => void;
  /** The button's name when it does something, such as "Follow Amber Falcon". */
  actionLabel?: string;
  pressed?: boolean;
  className?: string;
}

export function ActorBadge({
  actor,
  size = "compact",
  working = false,
  onClick,
  actionLabel,
  pressed,
  className,
}: ActorBadgeProps) {
  const details = useDetailsDisclosure();
  const trigger = useRef<HTMLButtonElement>(null);
  const kind = actorClientKind(actor);
  return (
    <span className="relative inline-flex min-w-0">
      <button
        ref={trigger}
        aria-pressed={pressed}
        className={cn(
          "inline-flex min-w-0 items-center gap-1.5 rounded-md text-foreground text-xs outline-none transition-colors duration-100 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-1",
          size === "avatar" ? "p-0.5" : "px-1 py-0.5",
          onClick === undefined ? "cursor-default" : "hover:bg-accent",
          className,
        )}
        data-actor-id={actor.id}
        data-actor-kind={actor.kind}
        onClick={onClick}
        type="button"
        {...details.triggerProps}
      >
        <ActorAvatar
          actor={actor}
          size={size === "avatar" ? "md" : "sm"}
          working={working}
        />
        {/* The button is named by its text, not aria-label, so the name and
            what's on screen can't disagree (WCAG 2.5.3): the initials are
            part of the avatar picture, hidden from assistive tech, and an
            action such as "Follow Amber Falcon, Codex" is read instead of
            the visible name when there is one. */}
        {actionLabel !== undefined ? (
          <span className="sr-only">{actionLabel}</span>
        ) : null}
        {size === "avatar" ? (
          actionLabel === undefined ? (
            <span className="sr-only">{actorAccessibleName(actor)}</span>
          ) : null
        ) : (
          <span
            aria-hidden={actionLabel === undefined ? undefined : true}
            className="contents"
          >
            <span className="truncate font-medium" data-actor-name="">
              {actor.displayName}
            </span>
            {kind === undefined ? null : (
              <ClientMark
                className="text-muted-foreground"
                kind={kind}
                showLabel={size === "full"}
              />
            )}
          </span>
        )}
      </button>
      {details.open ? (
        <ActorDetails actor={actor} anchor={trigger} id={details.id} />
      ) : null}
    </span>
  );
}
