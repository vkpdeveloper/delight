// The attribution view: who changed what, newest first. Each change and
// checkpoint names its actor with the shared ActorBadge and the agent's
// tool and model, as a person would say them; the feed filters by agent
// and by client kind; the selected layer shows who last changed it; and
// one agent's changes can be outlined on the canvas.

import type {
  Actor,
  ActorId,
  ArtboardId,
  ClientKind,
  Node,
} from "@delight/protocol";
import { Highlighter } from "lucide-react";
import { AnimatePresence, motion } from "motion/react";
import { useCallback, useEffect, useMemo } from "react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select, type SelectOption } from "@/components/ui/select";
import { actorToolLabel } from "@/features/presence";
import { durations, tweenTransition, useReducedMotion } from "@/motion";
import {
  actorsIn,
  clientFilterLabel,
  clientKindsIn,
  feedItems,
  itemMatches,
} from "./model";
import { NodeAttributionCard } from "./node-attribution";
import { ChangeRow, CheckpointRow } from "./rows";
import { type AttributionStore, useAttributionState } from "./store";
import type { AttributionDocument, AttributionSource } from "./types";
import { useFeed, useNodeAttribution } from "./use-feed";

const ALL = "all";

export interface AttributionPanelProps {
  source: AttributionSource;
  store: AttributionStore;
  document: AttributionDocument;
  /** The one selected layer, when exactly one is selected. */
  selectedNode?: Node;
  /** Changes whenever the project changes, to read the newest page again. */
  refreshKey?: unknown;
  /** Finds an actor the editor knows by ID. */
  getActor?: (id: ActorId) => Actor | undefined;
  /** Shows an artboard on the canvas. */
  onLocate?: (artboardId: ArtboardId) => void;
  /** Where the panel renders, to keep element IDs unique. */
  place?: string;
}

export function AttributionPanel({
  source,
  store,
  document,
  selectedNode,
  refreshKey,
  getActor,
  onLocate,
  place = "island",
}: AttributionPanelProps) {
  const reduced = useReducedMotion();
  const { filter, highlight } = useAttributionState(store);
  const feed = useFeed(source, filter, refreshKey);
  const { state } = feed;

  // The highlight reads the changes shown, so it outlines what they touched.
  useEffect(() => {
    store.setEntries(state.entries);
  }, [store, state.entries]);

  const nodeAttribution = useNodeAttribution(
    source,
    selectedNode,
    store.touches,
    refreshKey,
  );

  const items = useMemo(
    () =>
      feedItems(state.entries, state.checkpoints).filter((item) =>
        itemMatches(item, filter),
      ),
    [state.entries, state.checkpoints, filter],
  );

  // The agent menu keeps every actor seen, even once a filter hides some.
  const actors = useMemo(() => {
    const seen = actorsIn(feedItems(state.entries, state.checkpoints));
    if (highlight && !seen.some((actor) => actor.id === highlight.id)) {
      seen.push(highlight);
    }
    return seen;
  }, [state.entries, state.checkpoints, highlight]);
  const selectedActor = actors.find((actor) => actor.id === filter.actorId);

  const artboardName = useCallback(
    (id: ArtboardId) => document.artboards.get(id)?.name,
    [document],
  );

  const selectActor = useCallback(
    (actor: Actor) => store.setFilter({ ...filter, actorId: actor.id }),
    [store, filter],
  );

  const actorOptions = useMemo<SelectOption<string>[]>(
    () => [
      { value: ALL, label: "Everyone" },
      ...actors.map((actor) => ({
        value: actor.id,
        label:
          actor.kind === "agent" && actor.agent
            ? `${actor.displayName} · ${actorToolLabel(actor) ?? "Agent"}`
            : actor.displayName,
      })),
    ],
    [actors],
  );
  const kinds = clientKindsIn(actors);
  if (filter.clientKind && !kinds.includes(filter.clientKind)) {
    kinds.push(filter.clientKind);
  }
  const clientOptions: SelectOption<string>[] = [
    { value: ALL, label: "All tools" },
    ...kinds.map((kind) => ({ value: kind, label: clientFilterLabel(kind) })),
  ];

  const rowMotion = reduced
    ? {}
    : {
        initial: { opacity: 0, y: -4 },
        animate: {
          opacity: 1,
          y: 0,
          transition: tweenTransition(durations.base),
        },
        exit: {
          opacity: 0,
          transition: tweenTransition(durations.fast, "exit"),
        },
      };

  const highlighting =
    selectedActor !== undefined && highlight?.id === selectedActor.id;

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      data-attribution-panel=""
      data-place={place}
    >
      <fieldset
        className="m-0 flex shrink-0 flex-wrap items-center gap-1.5 border-0 border-b px-3 py-2"
        aria-label="Filter changes"
      >
        <Select
          label="Filter by agent"
          value={filter.actorId ?? ALL}
          options={actorOptions}
          onValueChange={(value) =>
            store.setFilter({
              ...filter,
              actorId: value === ALL ? undefined : value,
            })
          }
          className="min-w-0 flex-1"
        />
        <Select
          label="Filter by client"
          value={filter.clientKind ?? ALL}
          options={clientOptions}
          onValueChange={(value) =>
            store.setFilter({
              ...filter,
              clientKind: value === ALL ? undefined : (value as ClientKind),
            })
          }
          className="min-w-0 flex-1"
        />
        {selectedActor ? (
          <Button
            variant="ghost"
            size="xs"
            aria-pressed={highlighting}
            onClick={() =>
              store.setHighlight(highlighting ? undefined : selectedActor)
            }
            data-attribution-highlight-toggle=""
          >
            <Icon icon={Highlighter} />
            {highlighting
              ? "Hide outline"
              : `Outline ${selectedActor.displayName}'s changes`}
          </Button>
        ) : null}
      </fieldset>

      {selectedNode ? (
        <NodeAttributionCard
          node={selectedNode}
          attribution={nodeAttribution}
          artboardName={artboardName}
          getActor={getActor}
          onSelectActor={selectActor}
        />
      ) : null}

      <ScrollArea className="min-h-0 flex-1">
        {state.loading ? (
          <p
            className="px-4 py-6 text-center text-muted-foreground text-xs"
            role="status"
          >
            Reading the activity log…
          </p>
        ) : state.error && items.length === 0 ? (
          <p
            className="px-4 py-6 text-center text-destructive text-xs"
            role="alert"
          >
            {state.error}
          </p>
        ) : items.length === 0 ? (
          <p className="px-4 py-6 text-center text-muted-foreground text-xs">
            {filter.actorId || filter.clientKind
              ? "No changes match these filters."
              : "When an agent or a person changes this project, it shows here."}
          </p>
        ) : (
          <ol
            className="flex flex-col gap-0.5 p-1"
            aria-label="Changes, newest first"
            data-attribution-feed=""
          >
            <AnimatePresence initial={false}>
              {items.map((item) => (
                <motion.li
                  key={item.key}
                  className="rounded-md hover:bg-accent/50"
                  {...rowMotion}
                >
                  {item.kind === "change" ? (
                    <ChangeRow
                      entry={item.entry}
                      artboardName={artboardName}
                      onSelectActor={selectActor}
                      onLocate={onLocate}
                    />
                  ) : (
                    <CheckpointRow
                      checkpoint={item.checkpoint}
                      onSelectActor={selectActor}
                    />
                  )}
                </motion.li>
              ))}
            </AnimatePresence>
          </ol>
        )}
        {state.nextCursor ? (
          <div className="p-2">
            <Button
              variant="ghost"
              size="sm"
              className="w-full text-muted-foreground"
              disabled={state.loadingMore}
              onClick={feed.loadMore}
            >
              {state.loadingMore ? "Loading…" : "Show older changes"}
            </Button>
          </div>
        ) : null}
      </ScrollArea>
    </div>
  );
}
