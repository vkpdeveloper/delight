// The details shown on hover or focus wherever an actor appears: the client
// name and version, the model and the reasoning effort.

import type { Actor } from "@delight/protocol";
import { motion } from "motion/react";
import {
  Fragment,
  type KeyboardEvent,
  type RefObject,
  useCallback,
  useId,
  useRef,
  useState,
} from "react";
import {
  boxOf,
  FloatingPortal,
  useFloatingPosition,
} from "@/components/ui/floating";
import { popupSurface } from "@/components/ui/motion";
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
  /** The element the details describe; the card sits under it, or over it near the window's bottom. */
  anchor: RefObject<HTMLElement | null>;
  className?: string;
}

/**
 * A small tooltip card with the actor's client, model and reasoning effort.
 * It renders into <body> on a solid popover surface, so no panel clips it
 * and no row paints over it, and it stays inside the window: under its
 * anchor when there is room, over it otherwise, slid along so both edges
 * show. Long values wrap rather than run off the card.
 */
export function ActorDetails({
  actor,
  id,
  anchor,
  className,
}: ActorDetailsProps) {
  const reduced = useReducedMotion();
  const rows = actorDetailRows(actor);
  const card = useRef<HTMLDivElement>(null);
  const position = useFloatingPosition(card, true, boxOf(anchor), {
    side: "bottom",
    align: "start",
    offset: 4,
  });
  return (
    <FloatingPortal>
      <motion.div
        animate={{ opacity: 1, y: 0 }}
        className={cn(
          popupSurface,
          "pointer-events-none z-50 w-max max-w-[min(20rem,calc(100vw-16px))] p-2 text-left text-xs",
          className,
        )}
        data-actor-details=""
        data-actor-id={actor.id}
        data-side={position.side}
        id={id}
        initial={
          reduced
            ? { opacity: 1, y: 0 }
            : { opacity: 0, y: position.side === "top" ? -4 : 4 }
        }
        ref={card}
        role="tooltip"
        style={position.style}
        transition={{ duration: reduced ? 0 : durations.fast / 1000 }}
      >
        <p className="font-medium [overflow-wrap:anywhere]">
          {actor.displayName}
        </p>
        <dl className="mt-1 grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-0.5">
          {rows.map((row) => (
            <Fragment key={row.term}>
              <dt className="whitespace-nowrap text-muted-foreground">
                {row.term}
              </dt>
              <dd className="min-w-0 font-mono [overflow-wrap:anywhere]">
                {row.value}
              </dd>
            </Fragment>
          ))}
        </dl>
      </motion.div>
    </FloatingPortal>
  );
}
