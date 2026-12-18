// One row of the feed: a change or a checkpoint, each naming who made it
// with the shared ActorBadge, its client name and version, model and
// reasoning effort, when, where and what.

import type {
  Actor,
  ArtboardId,
  Checkpoint,
  HistoryEntry,
} from "@delight/protocol";
import { Bookmark } from "lucide-react";
import { Icon } from "@/components/ui/icon";
import { ActorBadge } from "@/features/presence";
import { cn } from "@/lib/utils";
import { formatTime } from "@/panels/time";
import {
  actorLine,
  entryArtboards,
  summarizeCheckpoint,
  summarizeEntry,
} from "./model";

/** Data attributes that let tests and tools read who made a row. */
function actorData(actor: Actor): Record<string, string> {
  const data: Record<string, string> = {
    "data-actor-id": actor.id,
    "data-actor-kind": actor.kind,
  };
  if (actor.kind === "agent" && actor.agent) {
    data["data-client-kind"] = actor.agent.clientKind;
    data["data-client-name"] = actor.agent.client.name;
    data["data-client-version"] = actor.agent.client.version;
    data["data-model"] = actor.agent.model;
    data["data-effort"] = actor.agent.reasoningEffort;
  }
  return data;
}

export interface ActorHeaderProps {
  actor: Actor;
  at: string;
  /** Filters the feed to this actor when the badge is pressed. */
  onSelectActor?: (actor: Actor) => void;
}

/** The badge, the time and the client, model and effort line. */
export function ActorHeader({ actor, at, onSelectActor }: ActorHeaderProps) {
  return (
    <>
      <div className="flex min-w-0 items-center gap-1">
        <ActorBadge
          actor={actor}
          size="full"
          onClick={onSelectActor ? () => onSelectActor(actor) : undefined}
          actionLabel={
            onSelectActor
              ? `Show only ${actor.displayName}'s changes`
              : undefined
          }
        />
        <time
          dateTime={at}
          className="ml-auto shrink-0 text-2xs text-muted-foreground tabular-nums"
        >
          {formatTime(at)}
        </time>
      </div>
      <p
        className="truncate pl-1 font-mono text-2xs text-muted-foreground"
        data-actor-line=""
        title={actorLine(actor)}
      >
        {actorLine(actor)}
      </p>
    </>
  );
}

export interface ChangeRowProps {
  entry: HistoryEntry;
  artboardName: (id: ArtboardId) => string | undefined;
  onSelectActor?: (actor: Actor) => void;
  onLocate?: (artboardId: ArtboardId) => void;
  className?: string;
}

export function ChangeRow({
  entry,
  artboardName,
  onSelectActor,
  onLocate,
  className,
}: ChangeRowProps) {
  const summary = summarizeEntry(entry, artboardName);
  const artboards = entryArtboards(entry);
  return (
    <article
      className={cn("flex min-w-0 flex-col gap-0.5 px-2 py-2", className)}
      data-attribution-change=""
      data-sequence={entry.sequence}
      data-operation-id={entry.operationId}
      {...actorData(entry.actor)}
    >
      <ActorHeader
        actor={entry.actor}
        at={entry.at}
        onSelectActor={onSelectActor}
      />
      <p className="pl-1 text-xs" data-summary="">
        {entry.label ? (
          <>
            <span className="font-medium">{entry.label}</span>
            <span className="text-muted-foreground"> · {summary}</span>
          </>
        ) : (
          summary
        )}
      </p>
      {onLocate && artboards.length > 0 ? (
        <div className="flex flex-wrap gap-1 pl-1">
          {artboards.slice(0, 3).map((id) => {
            const name = artboardName(id);
            if (!name) return null;
            return (
              <button
                key={id}
                type="button"
                className="rounded-sm px-1 text-2xs text-iris outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring"
                onClick={() => onLocate(id)}
                data-artboard-id={id}
              >
                Show {name}
              </button>
            );
          })}
        </div>
      ) : null}
    </article>
  );
}

export interface CheckpointRowProps {
  checkpoint: Checkpoint;
  onSelectActor?: (actor: Actor) => void;
  className?: string;
}

export function CheckpointRow({
  checkpoint,
  onSelectActor,
  className,
}: CheckpointRowProps) {
  return (
    <article
      className={cn(
        "flex min-w-0 flex-col gap-0.5 rounded-md bg-accent/40 px-2 py-2",
        className,
      )}
      data-attribution-checkpoint=""
      data-checkpoint-id={checkpoint.id}
      {...actorData(checkpoint.author)}
    >
      <p className="flex items-center gap-1.5 pl-1 font-medium text-xs">
        <Icon icon={Bookmark} className="size-3.5 text-muted-foreground" />
        <span className="truncate">{summarizeCheckpoint(checkpoint)}</span>
      </p>
      <ActorHeader
        actor={checkpoint.author}
        at={checkpoint.createdAt}
        onSelectActor={onSelectActor}
      />
      {checkpoint.note ? (
        <p className="pl-1 text-muted-foreground text-xs">{checkpoint.note}</p>
      ) : null}
    </article>
  );
}
