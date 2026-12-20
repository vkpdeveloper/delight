// Asks before a populated page is deleted, listing the artboards it holds
// and the people and agents on it right now.

import type { Page } from "@delight/protocol";
import { motion, useReducedMotion } from "motion/react";
import { type KeyboardEvent, useEffect, useId, useRef } from "react";
import { FloatingPortal, useCloseWithHost } from "@/components/ui/floating";
import type { PageImpact } from "./model";
import { durations, easings, seconds } from "./motion";
import type { RenderActor } from "./types";

/** At most this many artboard names are listed before "and N more". */
const ARTBOARD_LIST_LIMIT = 12;

export interface DeletePageDialogProps {
  page: Page;
  impact: PageImpact;
  renderActor: RenderActor;
  onCancel: () => void;
  onConfirm: () => void;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function DeletePageDialog({
  page,
  impact,
  renderActor,
  onCancel,
  onConfirm,
}: DeletePageDialogProps) {
  const titleId = useId();
  const bodyId = useId();
  const cancelRef = useRef<HTMLButtonElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const reduced = useReducedMotion() ?? false;
  // Hiding the panels cancels, so nothing is deleted from a hidden panel.
  useCloseWithHost(onCancel);

  useEffect(() => {
    cancelRef.current?.focus();
  }, []);

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        onCancel();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onCancel]);

  // Keep Tab inside the dialog: its two buttons are its only stops.
  const trapTab = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (event.key !== "Tab") {
      return;
    }
    event.preventDefault();
    const next =
      event.currentTarget === cancelRef.current
        ? confirmRef.current
        : cancelRef.current;
    next?.focus();
  };

  const shown = impact.artboards.slice(0, ARTBOARD_LIST_LIMIT);
  const hidden = impact.artboards.length - shown.length;
  const parts = [plural(impact.artboards.length, "artboard", "artboards")];
  if (impact.editors.length > 0) {
    parts.push(
      `${plural(impact.editors.length, "person or agent", "people or agents")} working on it now`,
    );
  }

  // Rendered into <body>: inside the Pages island, which clips what
  // overflows it and is transformed, a fixed backdrop would only cover the
  // island and the dialog would be cut off at its edges.
  return (
    <FloatingPortal>
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-foreground/10 p-4 dark:bg-black/40">
        <motion.div
          role="alertdialog"
          aria-modal="true"
          aria-labelledby={titleId}
          aria-describedby={bodyId}
          className="scrollbar-quiet flex max-h-full w-full max-w-sm flex-col gap-3 overflow-y-auto rounded-2xl border border-border bg-popover p-5 text-popover-foreground shadow-xl"
          initial={reduced ? false : { opacity: 0, scale: 0.98, y: 4 }}
          animate={{ opacity: 1, scale: 1, y: 0 }}
          transition={{
            duration: seconds(durations.base),
            ease: easings.standard,
          }}
        >
          <h2 id={titleId} className="font-semibold text-lg tracking-tight">
            Delete “{page.name}”?
          </h2>
          <p id={bodyId} className="text-sm text-muted-foreground">
            This page has {parts.join(" and ")}. Deleting it removes its
            artboards for everyone.
          </p>
          {shown.length > 0 ? (
            <section aria-label="Artboards on this page">
              <h3 className="mb-1 text-xs font-medium text-muted-foreground">
                Artboards
              </h3>
              <ul className="flex flex-col gap-0.5 text-sm">
                {shown.map((artboard) => (
                  <li key={artboard.id} className="truncate">
                    {artboard.name}
                  </li>
                ))}
                {hidden > 0 ? (
                  <li className="text-muted-foreground">and {hidden} more</li>
                ) : null}
              </ul>
            </section>
          ) : null}
          {impact.editors.length > 0 ? (
            <section aria-label="On this page now">
              <h3 className="mb-1 text-xs font-medium text-muted-foreground">
                On this page now
              </h3>
              <ul className="flex flex-col gap-1 text-sm">
                {impact.editors.map((state) => (
                  <li key={state.actor.id} className="flex items-center gap-2">
                    {renderActor(state.actor)}
                    {state.label !== undefined ? (
                      <span className="truncate text-xs text-muted-foreground">
                        {state.label}
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            </section>
          ) : null}
          <div className="mt-1 flex justify-end gap-2">
            <button
              ref={cancelRef}
              type="button"
              onClick={onCancel}
              onKeyDown={trapTab}
              className="h-7 rounded-md bg-secondary px-3 font-medium text-sm shadow-raised inset-ring inset-ring-border outline-none hover:bg-accent focus-visible:focus-ring"
            >
              Cancel
            </button>
            <button
              ref={confirmRef}
              type="button"
              onClick={onConfirm}
              onKeyDown={trapTab}
              className="h-7 rounded-md bg-destructive px-3 text-sm font-medium text-destructive-foreground outline-none [--focus-ring:var(--destructive-foreground)] hover:opacity-90 focus-visible:focus-ring"
            >
              Delete page
            </button>
          </div>
        </motion.div>
      </div>
    </FloatingPortal>
  );
}
