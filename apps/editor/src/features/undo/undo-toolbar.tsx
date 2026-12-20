// The undo and redo buttons, the next step they would take and whose it
// is, and the note that says why an undo stopped.

import { Redo2, Undo2, X } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import { IconButton } from "@/components/ui/icon-button";
import { ActorBadge } from "@/features/presence";
import { cn } from "@/lib/utils";
import { installFrameProbe, Presence } from "@/motion";
import type { UndoController } from "./controller";
import type { UndoSnapshot } from "./types";

/** The controller's current state, for React. */
export function useUndo(controller: UndoController): UndoSnapshot {
  return useSyncExternalStore(
    controller.subscribe,
    controller.getSnapshot,
    controller.getSnapshot,
  );
}

function isTextEntry(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "TEXTAREA") return true;
  if (tag !== "INPUT") return false;
  const type = (target as HTMLInputElement).type;
  return !["button", "checkbox", "radio", "range", "color"].includes(type);
}

/**
 * ⌘Z undoes and ⇧⌘Z redoes (Ctrl on other systems, and Ctrl+Y redoes
 * too). Text fields keep their own undo while they have focus.
 */
export function useUndoShortcuts(
  controller: UndoController,
  target: Pick<Window, "addEventListener" | "removeEventListener"> = window,
): void {
  useEffect(() => {
    const onKey = (event: Event) => {
      if (!(event instanceof KeyboardEvent)) return;
      if (event.defaultPrevented || isTextEntry(event.target)) return;
      const mod = event.metaKey || event.ctrlKey;
      if (!mod || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === "z") {
        event.preventDefault();
        void (event.shiftKey ? controller.redo() : controller.undo());
      } else if (key === "y" && event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        void controller.redo();
      }
    };
    target.addEventListener("keydown", onKey);
    return () => target.removeEventListener("keydown", onKey);
  }, [controller, target]);
}

export interface UndoToolbarProps {
  controller: UndoController;
  /** Whether ⌘Z and ⇧⌘Z work anywhere on the page. On by default. */
  shortcuts?: boolean;
  /** Shown in the tooltips; ⌘ on a Mac, Ctrl elsewhere. */
  modifier?: string;
  /** Where the note on why undo stopped opens. */
  note?: "above" | "below";
}

export function UndoToolbar({
  controller,
  shortcuts = true,
  modifier = "⌘",
  note = "below",
}: UndoToolbarProps) {
  const state = useUndo(controller);
  useUndoShortcuts(controller, shortcuts ? window : noTarget);
  useEffect(() => {
    // Playwright reads frame times around undo from the shared probe.
    installFrameProbe();
  }, []);
  const next = state.undo;
  const stopped = state.stopped;
  return (
    <div className="relative flex items-center gap-1" data-undo-toolbar="">
      <IconButton
        icon={Undo2}
        label={state.undo?.title ?? "Nothing to undo"}
        shortcut={`${modifier}Z`}
        disabled={state.undo === undefined || state.busy}
        onClick={() => void controller.undo()}
      />
      <IconButton
        icon={Redo2}
        label={state.redo?.title ?? "Nothing to redo"}
        // "⇧⌘Z" on a Mac, "Ctrl+Shift+Z" elsewhere, as every other menu
        // and tooltip writes it.
        shortcut={
          modifier.endsWith("+") ? `${modifier}Shift+Z` : `⇧${modifier}Z`
        }
        disabled={state.redo === undefined || state.busy}
        onClick={() => void controller.redo()}
      />
      {next ? (
        <span
          className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"
          data-next-undo=""
        >
          <ActorBadge actor={next.author} size="avatar" />
          <span className="truncate">
            {next.ready
              ? `Next: ${next.label ?? "your last change"}`
              : "Undo would stop"}
          </span>
        </span>
      ) : null}
      <Presence
        show={stopped !== undefined}
        kind="popover"
        className={cn(
          "absolute left-0 z-20 w-80 rounded-md border border-border bg-popover p-3 text-sm text-popover-foreground shadow-popover",
          note === "above" ? "bottom-full mb-2" : "top-full mt-1",
        )}
        role="status"
        aria-label="Why undo stopped"
      >
        {stopped ? (
          <div className="flex items-start gap-2" data-undo-stopped="">
            <div className="min-w-0 flex-1 space-y-2">
              <p>{stopped.explanation}</p>
              {stopped.blockedBy ? (
                <ActorBadge actor={stopped.blockedBy} size="compact" />
              ) : null}
            </div>
            <IconButton
              icon={X}
              label="Dismiss"
              onClick={() => controller.dismiss()}
            />
          </div>
        ) : null}
      </Presence>
    </div>
  );
}

const noTarget: Pick<Window, "addEventListener" | "removeEventListener"> = {
  addEventListener: () => {},
  removeEventListener: () => {},
};
