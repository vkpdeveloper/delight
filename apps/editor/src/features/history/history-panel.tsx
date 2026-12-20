// The version history sheet: save the design as a named version, see
// whether the current design is saved, and every version newest first with
// who made it (ActorBadge: name, the tool's logo, and tool and model on
// hover), when, its note and what it changed. Each version can be
// viewed read-only, compared, restored, or one of its artboards brought back.

import type { Checkpoint } from "@delight/protocol";
import { Ellipsis } from "lucide-react";
import { type FormEvent, useId, useState } from "react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, SheetContent } from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { Menu, MenuContent, MenuItem, MenuTrigger } from "@/components/ui/menu";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ActorBadge } from "@/features/presence";
import { cn } from "@/lib/utils";
import { formatTime } from "@/panels/time";
import { formatBytes, type HistoryController } from "./store";
import type { CurrentDesign, HistoryHost } from "./types";
import { useCurrentDesign, useHistoryState } from "./use-history";

/** The shell's layout: a phone gets the sheet from the bottom edge. */
export type HistoryLayout = "full" | "pane" | "phone";

const PHONE_SHEET =
  "top-auto right-2 bottom-2 left-2 w-auto max-h-[75dvh] data-ending-style:translate-x-0 data-starting-style:translate-x-0 data-ending-style:translate-y-4 data-starting-style:translate-y-4";

export interface HistoryPanelProps {
  host: HistoryHost;
  controller: HistoryController;
  open: boolean;
  onOpenChange(open: boolean): void;
  layout?: HistoryLayout;
}

/** Version history as a side sheet. */
export function HistoryPanel({
  host,
  controller,
  open,
  onOpenChange,
  layout = "full",
}: HistoryPanelProps) {
  return (
    <Dialog open={open} onOpenChange={(next) => onOpenChange(next)}>
      <SheetContent
        className={layout === "phone" ? PHONE_SHEET : undefined}
        title="Version history"
        description="Save a version before a big change. Restoring keeps today's design as a version too."
      >
        <HistoryList
          host={host}
          controller={controller}
          onLeave={() => onOpenChange(false)}
        />
      </SheetContent>
    </Dialog>
  );
}

export interface HistoryListProps {
  host: HistoryHost;
  controller: HistoryController;
  /** Called when an action takes the person to the canvas area. */
  onLeave?(): void;
}

/** The sheet's content, on its own so it can sit in any container. */
export function HistoryList({ host, controller, onLeave }: HistoryListProps) {
  const state = useHistoryState(controller);
  const current = useCurrentDesign(host);
  const leave = onLeave ?? (() => {});

  return (
    <div className="flex min-h-0 flex-1 flex-col" data-history-list="">
      <SaveForm controller={controller} />
      <ScrollArea className="min-h-0 flex-1">
        <ol aria-label="Versions" className="flex flex-col gap-1 p-2">
          {/* Its name starts where every version's name below starts. */}
          <li className="flex flex-col gap-1 rounded-lg px-2 py-2.5">
            <p className="flex items-center gap-1.5 font-medium text-sm">
              <span
                aria-hidden="true"
                className="size-2 rounded-full bg-iris"
              />
              Current version
            </p>
            {host.saveState ?? null}
          </li>
          {state.status === "loading" && state.checkpoints.length === 0 ? (
            <li className="px-2 py-3 text-muted-foreground text-xs">
              Loading versions…
            </li>
          ) : null}
          {state.status === "failed" ? (
            <li className="flex items-center gap-2 px-2 py-3 text-xs">
              <span className="text-destructive">{state.message}</span>
              <Button
                variant="link"
                size="xs"
                onClick={() => void controller.refresh()}
              >
                Try again
              </Button>
            </li>
          ) : null}
          {state.status === "ready" && state.checkpoints.length === 0 ? (
            <li className="px-2 py-3 text-muted-foreground text-xs">
              No saved versions yet.
            </li>
          ) : null}
          {state.checkpoints.map((checkpoint) => (
            <VersionRow
              key={checkpoint.id}
              checkpoint={checkpoint}
              current={current}
              controller={controller}
              onLeave={leave}
            />
          ))}
        </ol>
      </ScrollArea>
    </div>
  );
}

function SaveForm({ controller }: { controller: HistoryController }) {
  const state = useHistoryState(controller);
  const [name, setName] = useState("");
  const [note, setNote] = useState("");
  const noteId = useId();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (await controller.save(name, note)) {
      setName("");
      setNote("");
    }
  };

  return (
    <form
      aria-label="Save a version"
      className="flex flex-col gap-1.5 border-b px-4 py-3"
      onSubmit={submit}
    >
      <Field
        label="Version name"
        placeholder="Name this version, such as Billing approved"
        maxLength={80}
        value={name}
        onChange={(event) => setName(event.target.value)}
      />
      <label htmlFor={noteId} className="sr-only">
        Note
      </label>
      <textarea
        id={noteId}
        rows={2}
        placeholder="Add a note (optional)"
        value={note}
        onChange={(event) => setNote(event.target.value)}
        className="min-h-12 resize-none rounded-md bg-field px-2 py-1.5 text-sm outline-none placeholder:text-faint focus-visible:focus-ring"
      />
      <div className="flex items-center gap-2">
        {state.saveMessage ? (
          <p role="alert" className="min-w-0 flex-1 text-destructive text-xs">
            {state.saveMessage}
          </p>
        ) : (
          <span className="flex-1" />
        )}
        <Button type="submit" size="sm" disabled={state.saving || !name.trim()}>
          {state.saving ? "Saving…" : "Save version"}
        </Button>
      </div>
    </form>
  );
}

function changedLine(
  checkpoint: Checkpoint,
  current: CurrentDesign,
): {
  text: string;
  names: string;
} {
  const count = checkpoint.changedArtboards.length;
  const names = checkpoint.changedArtboards
    .map((id) => current.artboards.find((a) => a.id === id)?.name)
    .filter((name): name is string => Boolean(name));
  const text =
    count === 0
      ? "No artboards changed"
      : count === 1
        ? `${names[0] ?? "1 artboard"} changed`
        : names.length === count && count <= 3
          ? `${names.join(", ")} changed`
          : `${count} artboards changed`;
  return { text, names: names.join(", ") };
}

function VersionRow({
  checkpoint,
  current,
  controller,
  onLeave,
}: {
  checkpoint: Checkpoint;
  current: CurrentDesign;
  controller: HistoryController;
  onLeave(): void;
}) {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const changed = changedLine(checkpoint, current);
  const go = (action: () => void) => () => {
    action();
    onLeave();
  };

  return (
    <li
      className="group flex flex-col gap-1 rounded-lg px-2 py-2.5 transition-colors duration-150 hover:bg-accent/60"
      data-checkpoint-id={checkpoint.id}
      aria-label={checkpoint.name}
    >
      <p className="flex items-baseline gap-2">
        <span className="truncate font-medium text-sm">{checkpoint.name}</span>
        {checkpoint.automatic ? <Badge>Automatic</Badge> : null}
        <time
          dateTime={checkpoint.createdAt}
          className="ml-auto shrink-0 text-2xs text-muted-foreground tabular-nums"
        >
          {formatTime(checkpoint.createdAt)}
        </time>
      </p>
      <div className="flex min-w-0 items-center gap-1">
        <ActorBadge actor={checkpoint.author} size="compact" />
      </div>
      {checkpoint.note ? <p className="text-xs">{checkpoint.note}</p> : null}
      <p
        className="truncate text-2xs text-muted-foreground"
        title={changed.names || undefined}
      >
        {changed.text}
      </p>
      {confirmDelete ? (
        <fieldset
          aria-label={`Delete ${checkpoint.name}`}
          className="mt-1 flex items-center gap-1 rounded-md bg-destructive/8 px-2 py-1.5"
        >
          <span className="mr-auto text-xs">
            Delete this version? It frees {formatBytes(checkpoint.bytes)}.
          </span>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => setConfirmDelete(false)}
          >
            Keep
          </Button>
          <Button
            variant="destructive"
            size="xs"
            onClick={() => {
              setConfirmDelete(false);
              void controller.remove(checkpoint.id);
            }}
          >
            Delete
          </Button>
        </fieldset>
      ) : (
        <div className="mt-1 flex items-center gap-1">
          <Button
            variant="ghost"
            size="xs"
            onClick={go(() => controller.open(checkpoint.id))}
          >
            View
          </Button>
          <Button
            variant="ghost"
            size="xs"
            onClick={go(() => controller.compare(checkpoint.id))}
          >
            Compare
          </Button>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => controller.startRestore(checkpoint.id)}
          >
            Restore…
          </Button>
          <Menu>
            <MenuTrigger
              aria-label={`More for ${checkpoint.name}`}
              className={cn(
                "ml-auto inline-flex size-6 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:focus-ring",
              )}
            >
              <Icon icon={Ellipsis} />
            </MenuTrigger>
            <MenuContent align="end">
              <MenuItem onClick={() => controller.startRecover(checkpoint.id)}>
                Bring back one artboard…
              </MenuItem>
              <MenuItem destructive onClick={() => setConfirmDelete(true)}>
                Delete version…
              </MenuItem>
            </MenuContent>
          </Menu>
        </div>
      )}
    </li>
  );
}
