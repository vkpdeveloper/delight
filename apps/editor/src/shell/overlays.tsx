import { X } from "lucide-react";
import type { CSSProperties } from "react";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Kbd } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import { Avatar } from "@/shell/agent-identity";
import { useEditor, useEditorState } from "@/shell/context";

/** The x offset that centres a left-1/2 overlay on the visible canvas. */
export function centerOffset(left: number, right: number): string {
  return `calc(-50% + ${(left - right) / 2}px)`;
}

/** Keeps a centred overlay in the middle of the part of the canvas left visible. */
export function centeredIn(left: number, right: number): CSSProperties {
  return { translate: `${centerOffset(left, right)} 0` };
}

/**
 * "Following Codex": shown while the viewport follows an agent. Stop, Esc
 * or any manual pan, zoom or selection ends it.
 */
export function FollowPill({
  top,
  left,
  right,
}: {
  top: number;
  left: number;
  right: number;
}) {
  const { data, actions } = useEditor();
  const following = useEditorState((s) => s.following);
  const agent = data.collaborators.find((c) => c.id === following);
  const shown = Boolean(agent);

  return (
    <div
      aria-live="polite"
      className="pointer-events-none absolute left-1/2 z-20 transition-[translate] duration-220 ease-delight"
      style={{ top, ...centeredIn(left, right) }}
    >
      <div
        inert={!shown}
        className={cn(
          "pointer-events-auto flex h-9 items-center gap-2 rounded-full bg-island py-1 pr-1 pl-1.5 shadow-popover ring-1 ring-border transition-[opacity,translate] duration-200 ease-delight",
          !shown && "pointer-events-none -translate-y-1 opacity-0",
        )}
      >
        {agent ? (
          <>
            <Avatar collaborator={agent} size="sm" />
            <span className="whitespace-nowrap font-medium text-sm">
              Following {agent.name}
            </span>
            <Kbd className="hidden sm:inline-flex">Esc</Kbd>
            <Button
              variant="secondary"
              size="xs"
              className="rounded-full"
              onClick={() => actions.follow(null)}
            >
              Stop
            </Button>
          </>
        ) : null}
      </div>
    </div>
  );
}

/** A brief hint while presenting; Esc ends the presentation. */
export function PresentHint() {
  const presenting = useEditorState((s) => s.presenting);
  if (!presenting) return null;
  return (
    <div className="pointer-events-none absolute bottom-6 left-1/2 z-30 -translate-x-1/2">
      <p className="flex animate-hint items-center gap-2 rounded-full bg-island/90 px-3 py-1.5 text-muted-foreground text-xs shadow-popover ring-1 ring-border backdrop-blur">
        Press <Kbd>Esc</Kbd> to stop presenting
      </p>
    </div>
  );
}

/**
 * Short confirmations, bottom centre above the dock. They fade and rise
 * in, and leave on their own after a few seconds.
 */
export function Toasts({
  bottom,
  left,
  right,
}: {
  bottom: number;
  left: number;
  right: number;
}) {
  const { actions } = useEditor();
  const toasts = useEditorState((s) => s.toasts);

  return (
    <section
      aria-label="Notifications"
      aria-live="polite"
      className="pointer-events-none absolute left-1/2 z-40 flex flex-col items-center gap-2 transition-[translate] duration-220 ease-delight"
      style={{ bottom, ...centeredIn(left, right) }}
    >
      {toasts.map((toast) => (
        <div
          key={toast.id}
          role={toast.tone === "error" ? "alert" : "status"}
          className={cn(
            "pointer-events-auto flex h-9 items-center gap-2 whitespace-nowrap rounded-full bg-popover py-1 pr-1 pl-3.5 text-popover-foreground text-sm shadow-popover ring-1 ring-border motion-safe:animate-[toast-in_180ms_var(--ease-delight)_both]",
            toast.tone === "error" && "text-destructive",
          )}
        >
          {toast.message}
          <IconButton
            label="Dismiss"
            icon={X}
            className="size-6 rounded-full"
            onClick={() => actions.dismissToast(toast.id)}
          />
        </div>
      ))}
    </section>
  );
}
