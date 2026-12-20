// Confirmations for the two ways back. Restore puts a whole version back
// for everyone: it shows what the runtime's plan says it will touch and who
// is working now, and confirms with the plan's generation so a change in
// between is caught. Recover brings one artboard back as a copy beside
// today's design, either on today's library or looking exactly as it did.

import type { ArtboardId, PageId, RecoverMode } from "@delight/protocol";
import { type ReactNode, useId } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Select } from "@/components/ui/select";
import { ActorBadge } from "@/features/presence";
import { cn } from "@/lib/utils";
import type { HistoryController, HistoryState, RestoreScope } from "./store";
import type { HistoryHost } from "./types";
import { useCurrentDesign } from "./use-history";
import { fromCheckpoint, orderedArtboards } from "./versions";

function Choice<T extends string>({
  name,
  value,
  checked,
  onChange,
  title,
  detail,
}: {
  name: string;
  value: T;
  checked: boolean;
  onChange(value: T): void;
  title: string;
  detail: ReactNode;
}) {
  const id = useId();
  return (
    <label
      htmlFor={id}
      className={cn(
        "flex cursor-default gap-2.5 rounded-lg p-2.5 inset-ring inset-ring-border transition-colors duration-150",
        checked ? "bg-iris-soft inset-ring-iris" : "hover:bg-accent/60",
      )}
    >
      <input
        id={id}
        type="radio"
        name={name}
        value={value}
        checked={checked}
        onChange={() => onChange(value)}
        className="mt-0.5 accent-iris"
      />
      <span className="flex flex-col gap-0.5">
        <span className="font-medium text-sm">{title}</span>
        <span className="text-muted-foreground text-xs">{detail}</span>
      </span>
    </label>
  );
}

function Footer({ children }: { children: ReactNode }) {
  return (
    <div className="flex shrink-0 items-center justify-end gap-2 border-t px-5 py-4">
      {children}
    </div>
  );
}

// ---- restore

export function RestoreDialog({
  host,
  controller,
  state,
}: {
  host: HistoryHost;
  controller: HistoryController;
  state: HistoryState;
}) {
  const current = useCurrentDesign(host);
  const restore = state.restore;
  const checkpoint = state.checkpoints.find(
    (c) => c.id === restore?.checkpointId,
  );
  // A version's own name is quoted, so "Before restoring Homepage" reads
  // as a name and not as part of the sentence.
  const name =
    checkpoint === undefined ? "this version" : `“${checkpoint.name}”`;
  const saved = restore
    ? fromCheckpoint(state.contents.get(restore.checkpointId), name)
    : undefined;
  const savedArtboards = saved ? orderedArtboards(saved) : [];
  const nameOf = (id: ArtboardId) =>
    current.artboards.find((a) => a.id === id)?.name ??
    savedArtboards.find((a) => a.artboard.id === id)?.artboard.name ??
    "An artboard";

  const plan = restore?.plan;
  const busy = restore?.status === "restoring";
  const ready = restore?.status === "ready" && plan !== undefined;
  const scope = restore?.scope ?? "project";

  return (
    <Dialog
      open={restore !== null}
      onOpenChange={(open) => {
        if (!open && !busy) controller.cancelRestore();
      }}
    >
      <DialogContent>
        <ScrollArea
          className="min-h-0"
          contentClassName="flex flex-col gap-3 p-5"
          data-restore-dialog=""
        >
          <DialogTitle>Restore {name}?</DialogTitle>
          <DialogDescription>
            Today's design is saved as an automatic version first, so you can
            come back to it.
          </DialogDescription>
          <fieldset className="flex flex-col gap-2">
            <legend className="sr-only">What to restore</legend>
            <Choice<RestoreScope>
              name="restore-scope"
              value="project"
              checked={scope === "project"}
              onChange={controller.setRestoreScope}
              title="The whole project"
              detail="Every page, artboard, component and token goes back to this version for everyone."
            />
            <Choice<RestoreScope>
              name="restore-scope"
              value="artboard"
              checked={scope === "artboard"}
              onChange={controller.setRestoreScope}
              title="One artboard, as a copy"
              detail="Bring one artboard back next to today's design. Nothing else changes."
            />
          </fieldset>

          {scope === "project" ? (
            <section
              aria-label="What this changes"
              className="flex flex-col gap-2"
            >
              {restore?.status === "planning" ? (
                <p className="text-muted-foreground text-xs">
                  Checking what this changes…
                </p>
              ) : null}
              {plan ? (
                <>
                  <p className="text-xs">
                    {plan.affectedArtboards.length === 0
                      ? "No artboards change."
                      : plan.affectedArtboards.length === 1
                        ? "1 artboard changes:"
                        : `${plan.affectedArtboards.length} artboards change:`}
                  </p>
                  {plan.affectedArtboards.length ? (
                    <ul
                      className="flex flex-wrap gap-1 text-xs"
                      aria-label="Artboards that change"
                    >
                      {plan.affectedArtboards.map((id) => (
                        <li key={id} className="rounded bg-muted px-1.5 py-0.5">
                          {nameOf(id)}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {plan.activeEditors.length ? (
                    <div
                      className="flex flex-col gap-1.5"
                      data-active-editors=""
                    >
                      <p className="text-xs">
                        {plan.activeEditors.length === 1
                          ? "1 person or agent is working in this project now:"
                          : `${plan.activeEditors.length} people and agents are working in this project now:`}
                      </p>
                      <ul
                        className="flex flex-wrap gap-1.5"
                        aria-label="Working now"
                      >
                        {plan.activeEditors.map((actor) => (
                          <li key={actor.id}>
                            <ActorBadge actor={actor} size="full" />
                          </li>
                        ))}
                      </ul>
                      <p className="text-muted-foreground text-xs">
                        Their screens switch to the restored version. An agent's
                        next change made against today's design is turned away,
                        so it reads the restored one first.
                      </p>
                    </div>
                  ) : (
                    <p className="text-muted-foreground text-xs">
                      No one else is working in this project now.
                    </p>
                  )}
                </>
              ) : null}
            </section>
          ) : (
            <p className="text-muted-foreground text-xs">
              You'll pick the artboard and where it goes next.
            </p>
          )}

          {restore?.message ? (
            <p
              role={restore.status === "failed" ? "alert" : "status"}
              className={cn(
                "text-xs",
                restore.status === "failed"
                  ? "text-destructive"
                  : "text-foreground",
              )}
            >
              {restore.message}
            </p>
          ) : null}
        </ScrollArea>
        <Footer>
          <Button
            variant="secondary"
            size="sm"
            onClick={controller.cancelRestore}
            disabled={busy}
          >
            Cancel
          </Button>
          {scope === "project" ? (
            <Button
              size="sm"
              disabled={!ready || busy}
              onClick={() => void controller.confirmRestore()}
            >
              {busy ? "Restoring…" : "Restore"}
            </Button>
          ) : (
            <Button
              size="sm"
              onClick={() =>
                restore && controller.startRecover(restore.checkpointId)
              }
            >
              Choose an artboard
            </Button>
          )}
        </Footer>
      </DialogContent>
    </Dialog>
  );
}

// ---- recover one artboard

export function RecoverDialog({
  host,
  controller,
  state,
}: {
  host: HistoryHost;
  controller: HistoryController;
  state: HistoryState;
}) {
  const current = useCurrentDesign(host);
  const recover = state.recover;
  const checkpoint = state.checkpoints.find(
    (c) => c.id === recover?.checkpointId,
  );
  // A version's own name is quoted, so "Before restoring Homepage" reads
  // as a name and not as part of the sentence.
  const name =
    checkpoint === undefined ? "this version" : `“${checkpoint.name}”`;
  const saved = recover
    ? fromCheckpoint(state.contents.get(recover.checkpointId), name)
    : undefined;
  const artboards = saved ? orderedArtboards(saved) : [];
  const busy = recover?.status === "recovering";
  const canConfirm = Boolean(recover?.artboardId && recover.pageId) && !busy;
  const pages = [...current.pages].sort((a, b) =>
    a.order.localeCompare(b.order),
  );

  return (
    <Dialog
      open={recover !== null}
      onOpenChange={(open) => {
        if (!open && !busy) controller.cancelRecover();
      }}
    >
      <DialogContent>
        <ScrollArea
          className="min-h-0"
          contentClassName="flex flex-col gap-3 p-5"
          data-recover-dialog=""
        >
          <DialogTitle>Bring back an artboard from {name}</DialogTitle>
          <DialogDescription>
            A copy goes on the page you pick. Today's artboards stay as they
            are.
          </DialogDescription>
          {saved?.status === "loading" ? (
            <p className="text-muted-foreground text-xs">Loading {name}…</p>
          ) : null}
          {saved?.status === "failed" ? (
            <p role="alert" className="text-destructive text-xs">
              {saved.message}
            </p>
          ) : null}
          {saved?.status === "ready" ? (
            <div className="grid grid-cols-[auto_1fr] items-center gap-x-3 gap-y-2 text-xs">
              <span className="text-muted-foreground">Artboard</span>
              <Select
                label="Artboard to bring back"
                value={recover?.artboardId ?? ""}
                options={[
                  ...(recover?.artboardId
                    ? []
                    : [{ value: "", label: "Choose an artboard" }]),
                  ...artboards.map((a) => ({
                    value: a.artboard.id as string,
                    label: a.artboard.name,
                  })),
                ]}
                onValueChange={(id) => {
                  if (id)
                    controller.updateRecover({ artboardId: id as ArtboardId });
                }}
              />
              <span className="text-muted-foreground">Put it on</span>
              <Select
                label="Page to put it on"
                value={recover?.pageId ?? ""}
                options={[
                  ...(recover?.pageId
                    ? []
                    : [{ value: "", label: "Choose a page" }]),
                  ...pages.map((p) => ({
                    value: p.id as string,
                    label: p.name,
                  })),
                ]}
                onValueChange={(id) => {
                  if (id) controller.updateRecover({ pageId: id as PageId });
                }}
              />
            </div>
          ) : null}
          <fieldset className="flex flex-col gap-2">
            <legend className="mb-1 text-xs">
              If its components or tokens changed since then
            </legend>
            <Choice<RecoverMode>
              name="recover-mode"
              value="useCurrentLibrary"
              checked={recover?.mode !== "preserveAppearance"}
              onChange={(mode) => controller.updateRecover({ mode })}
              title="Use current library"
              detail="The copy uses today's components and tokens, so it matches the rest of the design."
            />
            <Choice<RecoverMode>
              name="recover-mode"
              value="preserveAppearance"
              checked={recover?.mode === "preserveAppearance"}
              onChange={(mode) => controller.updateRecover({ mode })}
              title="Preserve appearance"
              detail="The copy looks exactly as it did. Anything that changed comes back as a separate copy, and today's library is left alone."
            />
          </fieldset>
          {recover?.message ? (
            <p role="alert" className="text-destructive text-xs">
              {recover.message}
            </p>
          ) : null}
        </ScrollArea>
        <Footer>
          <Button
            variant="secondary"
            size="sm"
            onClick={controller.cancelRecover}
            disabled={busy}
          >
            Cancel
          </Button>
          <Button
            size="sm"
            disabled={!canConfirm}
            onClick={() => void controller.confirmRecover()}
          >
            {busy ? "Bringing it back…" : "Bring it back"}
          </Button>
        </Footer>
      </DialogContent>
    </Dialog>
  );
}
