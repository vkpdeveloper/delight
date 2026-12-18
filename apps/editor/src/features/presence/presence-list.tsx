// The presence row for the top bar: every actor here, people as circles and
// agents as rounded squares with a working dot, details on hover or focus.
// Pressing an agent follows it; its name says who and which client, as in
// "Follow Amber Falcon, Codex", so two agents read apart.

import type { ActorId } from "@delight/protocol";
import { cn } from "@/lib/utils";
import { ActorBadge } from "./actor-badge";
import { actorAccessibleName } from "./actor-text";
import type { PresenceStore } from "./types";
import { usePresenceEntries } from "./use-presence";

export interface PresenceListProps {
  store: PresenceStore;
  /** The person using this editor, left out of the list. */
  selfActorId?: ActorId;
  /** The agent being followed, shown pressed. */
  followingId?: ActorId;
  /** Starts or stops following an agent. */
  onToggleFollow?: (actorId: ActorId) => void;
  className?: string;
}

export function PresenceList({
  store,
  selfActorId,
  followingId,
  onToggleFollow,
  className,
}: PresenceListProps) {
  const entries = usePresenceEntries(store);
  const here = entries.filter(
    ({ state, leaving }) => !leaving && state.actor.id !== selfActorId,
  );
  return (
    <ul
      aria-label="Here now"
      className={cn("flex items-center gap-0.5", className)}
      data-presence-layer="list"
    >
      {here.map(({ state }) => {
        const { actor } = state;
        const following = followingId === actor.id;
        const toggle = actor.kind === "agent" ? onToggleFollow : undefined;
        const canFollow = toggle !== undefined;
        return (
          <li key={actor.id}>
            <ActorBadge
              actionLabel={
                canFollow
                  ? `${following ? "Stop following" : "Follow"} ${actorAccessibleName(actor)}`
                  : undefined
              }
              actor={actor}
              onClick={
                toggle === undefined ? undefined : () => toggle(actor.id)
              }
              pressed={canFollow ? following : undefined}
              size="avatar"
              working={actor.kind === "agent" && state.activity !== "idle"}
            />
          </li>
        );
      })}
    </ul>
  );
}
