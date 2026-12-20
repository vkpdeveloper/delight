import { X } from "lucide-react";
import { AnimatePresence, motion, useIsPresent } from "motion/react";
import type { CSSProperties, Ref } from "react";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { Kbd } from "@/components/ui/kbd";
import { cn } from "@/lib/utils";
import {
  durations,
  springTransition,
  tweenTransition,
  useReducedMotion,
} from "@/motion";
import { Avatar } from "@/shell/agent-identity";
import { useEditor, useEditorState } from "@/shell/context";
import type { Toast as ToastData } from "@/shell/editor-store";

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
          "pointer-events-auto flex h-9 items-center gap-2 rounded-full bg-island py-1 pr-1 pl-1.5 shadow-popover inset-ring inset-ring-border transition-[opacity,translate] duration-200 ease-delight",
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
      <p className="flex animate-hint items-center gap-2 rounded-full bg-island px-3 py-1.5 text-muted-foreground text-xs shadow-popover inset-ring inset-ring-border">
        Press <Kbd>Esc</Kbd> to stop presenting
      </p>
    </div>
  );
}

/**
 * Short confirmations, bottom centre above the dock. They rise in on the
 * panel spring, leave with a quick fade, and the ones still showing glide
 * into the gap a dismissed one leaves.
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
  const toasts = useEditorState((s) => s.toasts);

  return (
    <section
      aria-label="Notifications"
      aria-live="polite"
      className="pointer-events-none absolute left-1/2 z-40 flex flex-col items-center gap-2 transition-[translate] duration-220 ease-delight"
      style={{ bottom, ...centeredIn(left, right) }}
    >
      <AnimatePresence initial={false} mode="popLayout">
        {toasts.map((toast) => (
          <Toast
            key={toast.id}
            id={toast.id}
            message={toast.message}
            tone={toast.tone}
          />
        ))}
      </AnimatePresence>
    </section>
  );
}

/** One toast. It takes a ref, which the pop-out layout uses to measure it. */
function Toast({
  id,
  message,
  tone,
  ref,
}: ToastData & { ref?: Ref<HTMLDivElement> }) {
  const { actions } = useEditor();
  const reduced = useReducedMotion();
  // A toast on its way out takes no clicks or focus.
  const present = useIsPresent();
  return (
    <motion.div
      ref={ref}
      layout={reduced ? false : "position"}
      inert={!present}
      role={tone === "error" ? "alert" : "status"}
      initial={reduced ? { opacity: 0 } : { opacity: 0, y: 12, scale: 0.96 }}
      animate={{
        opacity: 1,
        y: 0,
        scale: 1,
        transition: reduced
          ? { duration: 0 }
          : {
              ...springTransition("panel"),
              opacity: tweenTransition(durations.fast),
            },
      }}
      exit={{
        opacity: 0,
        scale: reduced ? 1 : 0.98,
        transition: reduced
          ? { duration: 0 }
          : tweenTransition(durations.fast, "exit"),
      }}
      transition={reduced ? { duration: 0 } : springTransition("layout")}
      className={cn(
        "pointer-events-auto flex h-9 items-center gap-2 whitespace-nowrap rounded-full bg-popover py-1 pr-1 pl-3.5 text-popover-foreground text-sm shadow-popover inset-ring inset-ring-border",
        tone === "error" && "text-destructive",
      )}
    >
      {message}
      <IconButton
        label="Dismiss"
        icon={X}
        className="size-6 rounded-full"
        onClick={() => actions.dismissToast(id)}
      />
    </motion.div>
  );
}
