// Outlines everything one agent touched, in the agent's color, over the
// canvas. Node boxes come from the canvas through the same resolver the
// presence layers use, so nothing in the canvas package changes. Only the
// group's transform follows the camera and only opacity animates, so the
// outline costs nothing while people pan and zoom.

import { AnimatePresence, motion } from "motion/react";
import { ActorBadge } from "@/features/presence";
import { durations, tweenTransition, useReducedMotion } from "@/motion";
import type { Box, HighlightLayerProps } from "./types";

interface Outline {
  key: string;
  box: Box;
}

/** The boxes of the targets that are on screen, in canvas space. */
export function outlineBoxes(
  targets: HighlightLayerProps["targets"],
  resolveNodeBox: HighlightLayerProps["resolveNodeBox"],
): Outline[] {
  const outlines: Outline[] = [];
  for (const target of targets) {
    const box = resolveNodeBox(target.artboardId, target.nodeId);
    if (!box || !(box.width > 0) || !(box.height > 0)) continue;
    outlines.push({ key: target.nodeId, box });
  }
  return outlines;
}

export function AttributionHighlightLayer({
  actor,
  targets,
  resolveNodeBox,
  transform,
  reducedMotion,
}: HighlightLayerProps) {
  const prefersReduced = useReducedMotion();
  const reduced = reducedMotion ?? prefersReduced;
  const outlines = outlineBoxes(targets, resolveNodeBox);
  const fadeIn = reduced ? { duration: 0 } : tweenTransition(durations.base);
  const fadeOut = reduced
    ? { duration: 0 }
    : tweenTransition(durations.fast, "exit");
  const count = targets.length;

  return (
    <div
      className="pointer-events-none absolute inset-0"
      data-attribution-highlight=""
      data-actor-id={actor.id}
      data-count={count}
    >
      <svg
        aria-hidden="true"
        className="absolute inset-0 size-full overflow-visible"
      >
        <g
          transform={`translate(${transform.x} ${transform.y}) scale(${transform.scale})`}
        >
          <AnimatePresence initial={!reduced}>
            {outlines.map(({ key, box }) => (
              <motion.rect
                key={key}
                data-node-id={key}
                x={box.x}
                y={box.y}
                width={box.width}
                height={box.height}
                rx={2}
                fill={actor.color}
                fillOpacity={0.08}
                stroke={actor.color}
                strokeWidth={2}
                vectorEffect="non-scaling-stroke"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1, transition: fadeIn }}
                exit={{ opacity: 0, transition: fadeOut }}
              />
            ))}
          </AnimatePresence>
        </g>
      </svg>
      <motion.div
        className="absolute top-3 left-1/2 flex -translate-x-1/2 items-center gap-1 rounded-full bg-popover py-0.5 pr-2.5 pl-1 text-popover-foreground text-xs shadow-md inset-ring inset-ring-border"
        initial={reduced ? false : { opacity: 0, y: -4 }}
        animate={{ opacity: 1, y: 0, transition: fadeIn }}
        role="status"
      >
        <ActorBadge actor={actor} size="compact" />
        <span className="text-muted-foreground">
          {count === 1 ? "1 layer outlined" : `${count} layers outlined`}
        </span>
      </motion.div>
    </div>
  );
}
