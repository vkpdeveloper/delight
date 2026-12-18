// Activity tags on artboards: one pill per agent working on an artboard,
// just above its top-right corner: the tool's logo, the agent's name and a
// softly breathing dot with what it is doing, for example
// "[Codex logo] Amber Falcon • Writing", read as
// "Amber Falcon, Codex · writing".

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
  const word = activityWord(activity);
  const shown = `${word.charAt(0).toUpperCase()}${word.slice(1)}`;
  return (
    <button
      aria-label={formatActivityLine(actor, activity)}
      className={cn(
        "pointer-events-auto inline-flex h-[22px] items-center gap-1.5 whitespace-nowrap rounded-full pr-2.5 text-xs leading-4 outline-none transition-[filter] duration-100 hover:brightness-105 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
        kind === undefined ? "pl-2.5" : "pl-[3px]",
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
        boxShadow:
          "inset 0 0 0 1px rgb(255 255 255 / 0.18), 0 1px 2px rgb(0 0 0 / 0.14), 0 6px 16px -4px rgb(0 0 0 / 0.24)",
      }}
      type="button"
    >
      {kind === undefined ? null : (
        <ClientMark
          clientName={actor.agent?.client.name}
          kind={kind}
          logoClassName="size-4 rounded-full shadow-[0_0_0_1px_rgb(0_0_0/0.08)]"
          showLabel={false}
        />
      )}
      <span className="font-semibold">{actor.displayName}</span>
      <span className="inline-flex items-center gap-1 opacity-85">
        <span
          aria-hidden="true"
          className={cn(
            "size-1.5 rounded-full bg-current",
            activity === "idle" ? "opacity-50" : "motion-safe:animate-pulse",
          )}
        />
        <span>{shown}</span>
      </span>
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
