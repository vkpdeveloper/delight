// Activity tags on artboards: one pill per agent working on an artboard,
// just above its top-right corner, for example "Amber Falcon [Codex mark]
// · writing", read as "Amber Falcon (Codex) · writing", with a softly
// breathing dot while it works.

import type { Activity, Actor, ActorId, PageId } from "@delight/protocol";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";
import {
  activityWord,
  actorClientKind,
  formatActivityLine,
  readableTextColor,
} from "./actor-text";
import { toScreen } from "./cursor-target";
import { ClientMark } from "./marks";
import type {
  CanvasTransform,
  PresenceStore,
  ResolveArtboardBox,
} from "./types";
import { usePresenceEntries } from "./use-presence";

export interface ArtboardActivityTagProps {
  actor: Actor;
  activity: Activity;
  onActivate?: (actorId: ActorId) => void;
  className?: string;
}

export function ArtboardActivityTag({
  actor,
  activity,
  onActivate,
  className,
}: ArtboardActivityTagProps) {
  const kind = actorClientKind(actor);
  return (
    <button
      aria-label={formatActivityLine(actor, activity)}
      className={cn(
        "pointer-events-auto inline-flex items-center gap-1.5 whitespace-nowrap rounded-full px-2 py-0.5 font-medium text-xs shadow-sm outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
        className,
      )}
      data-activity={activity}
      data-actor-id={actor.id}
      onClick={
        onActivate === undefined ? undefined : () => onActivate(actor.id)
      }
      style={{
        backgroundColor: actor.color,
        color: readableTextColor(actor.color),
      }}
      type="button"
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-1.5 rounded-full bg-current",
          activity === "idle" ? "opacity-50" : "motion-safe:animate-pulse",
        )}
      />
      <span>{actor.displayName}</span>
      {kind === undefined ? null : (
        <>
          <span aria-hidden="true">·</span>
          <ClientMark kind={kind} />
        </>
      )}
      <span aria-hidden="true">·</span>
      <span>{activityWord(activity)}</span>
    </button>
  );
}

export interface ArtboardActivityLayerProps {
  store: PresenceStore;
  resolveArtboardBox: ResolveArtboardBox;
  transform: CanvasTransform;
  pageId?: PageId;
  selfActorId?: ActorId;
  onActivateActor?: (actorId: ActorId) => void;
  className?: string;
}

/** Tags for every artboard an agent is working on. */
export function ArtboardActivityLayer({
  store,
  resolveArtboardBox,
  transform,
  pageId,
  selfActorId,
  onActivateActor,
  className,
}: ArtboardActivityLayerProps) {
  const entries = usePresenceEntries(store);
  const byArtboard = new Map<string, Actor[]>();
  const activities = new Map<ActorId, Activity>();
  for (const { state, leaving } of entries) {
    const artboardId = state.artboardId ?? state.cursor?.artboardId;
    if (
      leaving ||
      state.actor.kind !== "agent" ||
      state.actor.id === selfActorId ||
      state.activity === "idle" ||
      artboardId === undefined
    ) {
      continue;
    }
    if (
      pageId !== undefined &&
      state.pageId !== undefined &&
      state.pageId !== pageId
    ) {
      continue;
    }
    const actors = byArtboard.get(artboardId) ?? [];
    actors.push(state.actor);
    byArtboard.set(artboardId, actors);
    activities.set(state.actor.id, state.activity);
  }

  const tags: ReactNode[] = [];
  for (const [artboardId, actors] of byArtboard) {
    const box = resolveArtboardBox(artboardId);
    if (box === undefined) {
      continue;
    }
    const corner = toScreen({ x: box.x + box.width, y: box.y }, transform);
    tags.push(
      <div
        className="absolute top-0 left-0"
        data-artboard-id={artboardId}
        key={artboardId}
        style={{ transform: `translate3d(${corner.x}px, ${corner.y}px, 0)` }}
      >
        <div className="flex -translate-x-full -translate-y-full flex-col items-end gap-1 pb-1.5">
          {actors.map((actor) => (
            <ArtboardActivityTag
              activity={activities.get(actor.id) ?? "idle"}
              actor={actor}
              key={actor.id}
              onActivate={onActivateActor}
            />
          ))}
        </div>
      </div>,
    );
  }

  return (
    <div
      className={cn(
        "pointer-events-none absolute inset-0 overflow-hidden",
        className,
      )}
      data-presence-layer="activity"
    >
      {tags}
    </div>
  );
}
