// The details shown on hover or focus wherever an actor appears: the client
// name and version, the model and the reasoning effort.

import type { Actor } from "@delight/protocol";
import { motion } from "motion/react";
import {
  Fragment,
  type KeyboardEvent,
  useCallback,
  useId,
  useState,
} from "react";
import { cn } from "@/lib/utils";
import { actorDetailRows } from "./actor-text";
import { durations, useReducedMotion } from "./motion";

export interface DetailsTriggerProps {
  onMouseEnter: () => void;
  onMouseLeave: () => void;
  onFocus: () => void;
  onBlur: () => void;
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void;
  "aria-describedby": string | undefined;
}

export interface DetailsDisclosure {
  open: boolean;
  id: string;
  triggerProps: DetailsTriggerProps;
}

/** Opens details while the trigger is hovered or focused; Escape closes. */
export function useDetailsDisclosure(): DetailsDisclosure {
  const [open, setOpen] = useState(false);
  const id = useId();
  const show = useCallback(() => setOpen(true), []);
  const hide = useCallback(() => setOpen(false), []);
  const onKeyDown = useCallback((event: KeyboardEvent<HTMLElement>) => {
    if (event.key === "Escape") {
      setOpen(false);
    }
  }, []);
  return {
    open,
    id,
    triggerProps: {
      onMouseEnter: show,
      onMouseLeave: hide,
      onFocus: show,
      onBlur: hide,
      onKeyDown,
      "aria-describedby": open ? id : undefined,
    },
  };
}

export interface ActorDetailsProps {
  actor: Actor;
  id: string;
  className?: string;
  style?: { top?: number; left?: number };
}

/** A small tooltip card with the actor's client, model and reasoning effort. */
export function ActorDetails({
  actor,
  id,
  className,
  style,
}: ActorDetailsProps) {
  const reduced = useReducedMotion();
  const rows = actorDetailRows(actor);
  return (
    <motion.div
      animate={{ opacity: 1, y: 0 }}
      className={cn(
        "pointer-events-none absolute z-50 w-max max-w-72 rounded-lg border border-border bg-popover p-2 text-left text-popover-foreground text-xs shadow-md",
        className,
      )}
      data-actor-id={actor.id}
      id={id}
      initial={reduced ? { opacity: 1, y: 0 } : { opacity: 0, y: 4 }}
      role="tooltip"
      style={style}
      transition={{ duration: reduced ? 0 : durations.fast / 1000 }}
    >
      <p className="font-medium">{actor.displayName}</p>
      <dl className="mt-1 grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5">
        {rows.map((row) => (
          <Fragment key={row.term}>
            <dt className="text-muted-foreground">{row.term}</dt>
            <dd className="font-mono">{row.value}</dd>
          </Fragment>
        ))}
      </dl>
    </motion.div>
  );
}
