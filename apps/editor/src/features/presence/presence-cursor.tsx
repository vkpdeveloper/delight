// One actor's cursor: an arrow in the actor's color and a label under it with
// the two-word name and client mark, plus the write's label while an agent
// works. Position is written straight to the DOM on each spring frame.

import type { ActorId } from "@delight/protocol";
import { motion } from "motion/react";
import { useCallback, useLayoutEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { ActorDetails, useDetailsDisclosure } from "./actor-details";
import {
  actorClientKind,
  formatActivityLine,
  formatWriteLine,
  readableTextColor,
} from "./actor-text";
import { useCursorSpring } from "./cursor-spring";
import { toScreen } from "./cursor-target";
import { LABEL_OFFSET, showsWriteLabel } from "./labels";
import { ClientMark } from "./marks";
import { durations } from "./motion";
import type {
  CanvasTransform,
  FrameScheduler,
  Point,
  PresenceEntry,
} from "./types";

export interface PresenceCursorProps {
  entry: PresenceEntry;
  /** Where the cursor is heading, in canvas space. */
  target: Point;
  /** Changes whenever the cursor's target does. */
  targetKey: string;
  /**
   * The cursor waits on the artboard for a node that is not drawn yet.
   * Reaching that spot is not landing, so the write is not let through.
   */
  pending?: boolean;
  transform: CanvasTransform;
  /** Extra downward offset that keeps this label clear of others. */
  labelOffset: number;
  reducedMotion: boolean;
  scheduler: FrameScheduler;
  onLand: (actorId: ActorId) => void;
  onActivate?: (actorId: ActorId) => void;
}

function round(value: number): string {
  return String(Math.round(value * 100) / 100);
}

export function PresenceCursor({
  entry,
  target,
  targetKey,
  pending = false,
  transform,
  labelOffset,
  reducedMotion,
  scheduler,
  onLand,
  onActivate,
}: PresenceCursorProps) {
  const { state, leaving } = entry;
  const { actor } = state;
  const actorId = actor.id;
  const rootRef = useRef<HTMLDivElement>(null);
  const positionRef = useRef<Point>(target);
  const transformRef = useRef<CanvasTransform>(transform);
  const pendingRef = useRef(pending);
  pendingRef.current = pending;
  const details = useDetailsDisclosure();

  const paint = useCallback((position: Point) => {
    positionRef.current = position;
    const element = rootRef.current;
    if (element === null) {
      return;
    }
    const screen = toScreen(position, transformRef.current);
    element.style.transform = `translate3d(${screen.x}px, ${screen.y}px, 0)`;
    element.dataset.x = round(screen.x);
    element.dataset.y = round(screen.y);
  }, []);

  const { x: panX, y: panY, scale } = transform;
  useLayoutEffect(() => {
    transformRef.current = { x: panX, y: panY, scale };
    paint(positionRef.current);
  }, [paint, panX, panY, scale]);

  useCursorSpring(
    { x: target.x, y: target.y, key: targetKey },
    {
      scheduler,
      reducedMotion,
      onFrame: paint,
      onLand: () => {
        if (!pendingRef.current) {
          onLand(actorId);
        }
      },
    },
  );

  const kind = actorClientKind(actor);
  const textColor = readableTextColor(actor.color);
  const writeLabel = showsWriteLabel(state) ? state.label : undefined;
  const name =
    writeLabel === undefined
      ? formatActivityLine(actor, state.activity)
      : formatWriteLine(actor, state.activity, writeLabel);

  // With reduced motion every new target fades in place (the inner layer is
  // keyed by target) instead of travelling there.
  return (
    <div
      aria-hidden={leaving ? true : undefined}
      className={cn(
        // Sized to the arrow, so the cursor has a box of its own: everything
        // inside is placed absolutely from its tip.
        "absolute top-0 left-0 size-4 will-change-transform transition-opacity ease-out",
        leaving ? "opacity-0" : "opacity-100",
      )}
      data-actor-id={actorId}
      data-actor-kind={actor.kind}
      data-color={actor.color}
      data-label-offset={labelOffset}
      data-leaving={leaving ? "true" : undefined}
      data-motion={reducedMotion ? "fade" : "travel"}
      data-pending={pending ? "true" : undefined}
      data-testid={`presence-cursor-${actorId}`}
      ref={rootRef}
      style={{ transitionDuration: `${durations.fast}ms` }}
    >
      <motion.div
        animate={{ opacity: 1 }}
        initial={{ opacity: 0 }}
        key={reducedMotion ? targetKey : "travel"}
        transition={{ duration: durations.fast / 1000 }}
      >
        <svg
          aria-hidden="true"
          className="absolute top-0 left-0 size-4 drop-shadow-sm"
          focusable="false"
          viewBox="0 0 16 16"
        >
          <path
            d="M1.5 1.5v12.2l3.3-3.2 2.4 5 2.2-1-2.4-4.9h4.6z"
            fill={actor.color}
            stroke="#ffffff"
            strokeLinejoin="round"
            strokeWidth="1.2"
          />
        </svg>
        <button
          aria-label={name}
          className={cn(
            "pointer-events-auto absolute flex flex-col items-start whitespace-nowrap px-2 py-0.5 text-left font-medium text-xs shadow-sm outline-none transition-transform duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
            writeLabel === undefined ? "rounded-full" : "rounded-lg",
          )}
          data-label-offset={labelOffset}
          onClick={
            onActivate === undefined ? undefined : () => onActivate(actorId)
          }
          style={{
            left: LABEL_OFFSET.x,
            top: LABEL_OFFSET.y,
            transform: `translateY(${labelOffset}px)`,
            backgroundColor: actor.color,
            color: textColor,
          }}
          tabIndex={leaving ? -1 : 0}
          type="button"
          {...details.triggerProps}
        >
          {/* The spaces between the parts don't show in these flex boxes,
              but they keep the words apart in the label's text, which is
              checked against its accessible name (WCAG 2.5.3). */}
          <span className="inline-flex items-center gap-1.5">
            <span>{actor.displayName}</span>{" "}
            {kind === undefined ? null : (
              <ClientMark className="opacity-90" kind={kind} />
            )}
          </span>{" "}
          {writeLabel === undefined ? null : (
            <span
              className="max-w-56 truncate font-normal text-[11px] opacity-90"
              data-write-label="true"
            >
              {writeLabel}
            </span>
          )}
        </button>
        {details.open && !leaving ? (
          <ActorDetails
            actor={actor}
            className="left-3"
            id={details.id}
            style={{
              top:
                LABEL_OFFSET.y +
                labelOffset +
                (writeLabel === undefined ? 26 : 42),
            }}
          />
        ) : null}
      </motion.div>
    </div>
  );
}
