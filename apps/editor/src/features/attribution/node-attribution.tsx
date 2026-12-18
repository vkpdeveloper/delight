// The selected layer's attribution: who last changed it, with which client,
// model and reasoning effort, and a popover with its change history.

import { Popover } from "@base-ui/react/popover";
import type {
  Actor,
  ActorId,
  ArtboardId,
  HistoryEntry,
  Node,
} from "@delight/protocol";
import { History } from "lucide-react";
import { Icon } from "@/components/ui/icon";
import { popupMotion, popupSurface } from "@/components/ui/motion";
import { ActorBadge } from "@/features/presence";
import { cn } from "@/lib/utils";
import { actorLine } from "./model";
import { ActorHeader, ChangeRow } from "./rows";
import type { NodeAttributionState } from "./use-feed";

export interface NodeAttributionCardProps {
  node: Node;
  attribution: NodeAttributionState;
  artboardName: (id: ArtboardId) => string | undefined;
  /** Finds an actor the editor knows, for a change older than the log read. */
  getActor?: (id: ActorId) => Actor | undefined;
  onSelectActor?: (actor: Actor) => void;
  className?: string;
}

/** "Last changed by" for one layer, with its history one click away. */
export function NodeAttributionCard({
  node,
  attribution,
  artboardName,
  getActor,
  onSelectActor,
  className,
}: NodeAttributionCardProps) {
  const { last, history, loading, error } = attribution;
  const known =
    last?.actor ??
    (node.lastEditedBy !== undefined
      ? getActor?.(node.lastEditedBy)
      : undefined);
  return (
    <section
      aria-label={`Who changed ${node.name}`}
      className={cn("flex flex-col gap-1 border-b px-2 py-2", className)}
      data-node-attribution=""
      data-node-id={node.id}
      data-last-actor-id={known?.id}
      data-client-kind={known?.agent?.clientKind}
      data-model={known?.agent?.model}
      data-effort={known?.agent?.reasoningEffort}
    >
      <div className="flex items-center gap-1 pl-1">
        <h3 className="min-w-0 flex-1 truncate font-medium text-xs">
          {node.name}
        </h3>
        <NodeHistoryPopover
          node={node}
          history={history}
          loading={loading}
          artboardName={artboardName}
        />
      </div>
      {known ? (
        <>
          <p className="pl-1 text-2xs text-muted-foreground">Last changed by</p>
          {last ? (
            <ActorHeader
              actor={known}
              at={last.at}
              onSelectActor={onSelectActor}
            />
          ) : (
            <div className="flex flex-col gap-0.5">
              <ActorBadge actor={known} size="full" />
              <p className="pl-1 font-mono text-2xs text-muted-foreground">
                {actorLine(known)}
              </p>
            </div>
          )}
          {last?.label ? <p className="pl-1 text-xs">{last.label}</p> : null}
        </>
      ) : (
        <p className="pl-1 text-muted-foreground text-xs" role="status">
          {loading
            ? "Looking up who changed this layer…"
            : error
              ? error
              : node.lastEditedBy
                ? "Its last change isn't in the activity log."
                : "No recorded change has touched this layer."}
        </p>
      )}
    </section>
  );
}

export interface NodeHistoryPopoverProps {
  node: Node;
  history: readonly HistoryEntry[];
  loading: boolean;
  artboardName: (id: ArtboardId) => string | undefined;
}

/** The layer's changes, newest first, in a popover. */
export function NodeHistoryPopover({
  node,
  history,
  loading,
  artboardName,
}: NodeHistoryPopoverProps) {
  return (
    <Popover.Root>
      <Popover.Trigger
        className="inline-flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-2xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring data-popup-open:bg-accent"
        data-node-history-trigger=""
      >
        <Icon icon={History} className="size-3.5" />
        History
        {history.length > 0 ? (
          <span className="tabular-nums">({history.length})</span>
        ) : null}
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner
          side="bottom"
          align="end"
          sideOffset={6}
          className="z-50 outline-none"
        >
          <Popover.Popup
            className={cn(
              popupSurface,
              popupMotion,
              "max-h-(--available-height) w-80 overflow-y-auto p-1",
            )}
            data-node-history=""
            data-node-id={node.id}
          >
            <Popover.Title className="px-2 pt-1.5 pb-1 font-medium text-xs">
              Changes to {node.name}
            </Popover.Title>
            {history.length === 0 ? (
              <p className="px-2 pb-2 text-muted-foreground text-xs">
                {loading
                  ? "Reading the activity log…"
                  : "No recorded change has touched this layer yet."}
              </p>
            ) : (
              <ol className="flex flex-col">
                {history.map((entry) => (
                  <li key={entry.sequence} className="border-b last:border-b-0">
                    <ChangeRow entry={entry} artboardName={artboardName} />
                  </li>
                ))}
              </ol>
            )}
            <p className="px-2 pt-1 pb-1.5 text-2xs text-muted-foreground">
              Shows its latest change and every change seen live in this tab.
            </p>
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
