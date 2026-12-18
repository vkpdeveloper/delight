// One actor's cursor: a soft, rounded pointer in the actor's color and a
// label tucked against its tail, with the tool's logo, the two-word name and
// the model, plus the write's label while an agent works. Position is
// written straight to the DOM on each spring frame.

import type { ActorId } from "@delight/protocol";
import { motion } from "motion/react";
import { useCallback, useLayoutEffect, useRef } from "react";
import { cn } from "@/lib/utils";
import { ActorDetails, useDetailsDisclosure } from "./actor-details";
import {
  actorClientKind,
  actorModelName,
  formatCursorLine,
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

/**
 * The pointer: a rounded arrowhead on a 24 px grid whose tip sits near
 * (4.2, 4.2). Drawn at 24 px and pulled up and left by that much, so the tip
 * lands exactly on the cursor's position.
 */
const POINTER_PATH =
  "M4.037 4.688a.495.495 0 0 1 .651-.651l16 6.5a.5.5 0 0 1-.063.947l-6.124 1.58a2 2 0 0 0-1.438 1.435l-1.579 6.126a.5.5 0 0 1-.947.063z";
const POINTER_SIZE = 24;
const POINTER_TIP = 4.2 * (POINTER_SIZE / 24);

/** A crisp edge inside the label and a soft two-layer shadow under it. */
const LABEL_SHADOW =
  "inset 0 0 0 1px rgb(255 255 255 / 0.18), 0 1px 2px rgb(0 0 0 / 0.14), 0 6px 16px -4px rgb(0 0 0 / 0.24)";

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
  const labelRef = useRef<HTMLButtonElement>(null);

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
  const model = actorModelName(actor);
  const textColor = readableTextColor(actor.color);
  const writeLabel = showsWriteLabel(state) ? state.label : undefined;
  const name = formatCursorLine(actor, state.activity, writeLabel);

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
          className="absolute overflow-visible [filter:drop-shadow(0_1px_1.5px_rgb(0_0_0/0.3))_drop-shadow(0_4px_10px_rgb(0_0_0/0.16))]"
          data-cursor-pointer=""
          focusable="false"
          style={{
            left: -POINTER_TIP,
            top: -POINTER_TIP,
            width: POINTER_SIZE,
            height: POINTER_SIZE,
          }}
          viewBox="0 0 24 24"
        >
          <path
            d={POINTER_PATH}
            fill={actor.color}
            stroke="#ffffff"
            strokeLinejoin="round"
            strokeWidth="1.75"
          />
        </svg>
        <button
          ref={labelRef}
          aria-label={name}
          className={cn(
            "pointer-events-auto absolute flex flex-col items-start gap-0.5 whitespace-nowrap py-[3px] text-left text-xs leading-4 outline-none transition-transform duration-150 ease-out focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
            // The corner nearest the pointer stays tight, so the label reads
            // as part of the cursor; the rest is fully round.
            writeLabel === undefined
              ? "rounded-[4px_11px_11px_11px]"
              : "rounded-[4px_12px_12px_12px] pb-1.5",
            kind === undefined ? "px-2.5" : "pr-2.5 pl-[3px]",
          )}
          data-cursor-label=""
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
            boxShadow: LABEL_SHADOW,
          }}
          tabIndex={leaving ? -1 : 0}
          type="button"
          {...details.triggerProps}
        >
          {/* The spaces between the parts don't show in these flex boxes,
              but they keep the words apart in the label's text, which is
              checked against its accessible name (WCAG 2.5.3). */}
          <span className="inline-flex items-center gap-1.5">
            {kind === undefined ? null : (
              <ClientMark
                clientName={actor.agent?.client.name}
                kind={kind}
                logoClassName="size-4 rounded-full shadow-[0_0_0_1px_rgb(0_0_0/0.08)]"
                showLabel={false}
              />
            )}{" "}
            <span className="font-semibold">{actor.displayName}</span>{" "}
            {model === null ? null : (
              <span
                className="max-w-40 truncate opacity-75"
                data-cursor-model=""
              >
                {model}
              </span>
            )}
          </span>{" "}
          {writeLabel === undefined ? null : (
            <span
              className={cn(
                "max-w-60 truncate text-[11px] opacity-90",
                kind === undefined ? null : "pl-[22px]",
              )}
              data-write-label="true"
            >
              {writeLabel}
            </span>
          )}
        </button>
        {details.open && !leaving ? (
          <ActorDetails actor={actor} anchor={labelRef} id={details.id} />
        ) : null}
      </motion.div>
    </div>
  );
}
