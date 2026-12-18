// The pill shown while following an agent: "Following Amber Falcon", Stop,
// and an Esc hint. Escape anywhere stops following.

import type { Actor } from "@delight/protocol";
import { AnimatePresence, motion } from "motion/react";
import { useEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { ActorBadge } from "./actor-badge";
import { durations, useReducedMotion } from "./motion";

export interface FollowPillProps {
  /** The followed agent, or undefined when not following. */
  actor: Actor | undefined;
  onStop: () => void;
  className?: string;
}

export function FollowPill({ actor, onStop, className }: FollowPillProps) {
  const reduced = useReducedMotion();
  const onStopRef = useRef(onStop);
  onStopRef.current = onStop;
  const active = actor !== undefined;

  useEffect(() => {
    if (!active) {
      return;
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !event.defaultPrevented) {
        onStopRef.current();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [active]);

  return (
    <div aria-live="polite" className={cn("pointer-events-none", className)}>
      <AnimatePresence>
        {actor === undefined ? null : (
          <motion.div
            animate={{ opacity: 1, y: 0 }}
            className="pointer-events-auto inline-flex items-center gap-2 rounded-full border border-border bg-popover py-1 pr-1 pl-3 text-popover-foreground text-xs shadow-md"
            data-following={actor.id}
            exit={{ opacity: 0, y: reduced ? 0 : -4 }}
            initial={{ opacity: 0, y: reduced ? 0 : -4 }}
            key={actor.id}
            transition={{ duration: reduced ? 0 : durations.fast / 1000 }}
          >
            <span>Following</span>
            <ActorBadge actor={actor} size="compact" />
            <button
              className="rounded-full px-2 py-0.5 font-medium outline-none transition-colors duration-100 hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring"
              onClick={onStop}
              type="button"
            >
              Stop
            </button>
            <kbd className="rounded-sm border border-border px-1 font-mono text-[11px] text-muted-foreground">
              Esc
            </kbd>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}
