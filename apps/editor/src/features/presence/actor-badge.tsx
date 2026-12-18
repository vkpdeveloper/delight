// ActorBadge: the one way Delight shows who did something. The actor's
// color and two-word name and, for agents, the real logo of the tool it
// runs in (Codex, Claude Code, Cursor and so on), with the tool and the
// model, named as a person would say them, on hover or focus. People are
// circles, agents rounded squares.

import type { Actor } from "@delight/protocol";
import { useRef } from "react";
import { cn } from "@/lib/utils";
import { ActorAvatar } from "./actor-avatar";
import { ActorDetails, useDetailsDisclosure } from "./actor-details";
import {
  actorAccessibleName,
  actorModelName,
  actorToolLabel,
} from "./actor-text";

export { ActorAvatar, type ActorAvatarProps } from "./actor-avatar";

export type ActorBadgeSize = "avatar" | "compact" | "full";

export interface ActorBadgeProps {
  actor: Actor;
  /**
   * `avatar` shows only the avatar, `compact` adds the name, `full` adds
   * the tool and model too, such as `Codex · GPT-6.3 Astra`.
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
  const tool = actorToolLabel(actor);
  const model = actorModelName(actor);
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
            {tool === undefined ? null : size === "full" ? (
              <span
                className="truncate text-muted-foreground"
                data-actor-tool=""
              >
                <span className="sr-only">, </span>
                {model === null ? tool : `${tool} · ${model}`}
              </span>
            ) : (
              <span className="sr-only">, {tool}</span>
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
