import { AnimatePresence, motion, useIsPresent } from "motion/react";
import type { ReactNode } from "react";
import { presenceMotion } from "./presets";
import { useReducedMotion } from "./reduced-motion";
import type { MotionPreset, PresenceKind, PresenceSide } from "./types";

export interface PresenceProps {
  /** Whether the content is shown. Hiding plays the exit, then unmounts. */
  show: boolean;
  kind: PresenceKind;
  /** The edge it comes from; panels default to left, sheets to bottom. */
  side?: PresenceSide;
  /** Animate on first mount too. Off by default, so a page load is calm. */
  animateOnMount?: boolean;
  /** Called once the exit has finished and the content is gone. */
  onExited?: () => void;
  className?: string;
  id?: string;
  role?: string;
  "aria-label"?: string;
  children: ReactNode;
}

/**
 * Shows and hides a panel, drawer, sheet or popover with Delight's enter
 * and exit motion. While leaving, the content is inert, so it never takes
 * a click or focus meant for what is behind it.
 */
export function Presence({
  show,
  kind,
  side,
  animateOnMount = false,
  onExited,
  children,
  ...attributes
}: PresenceProps) {
  const reduced = useReducedMotion();
  const preset = presenceMotion(kind, { side, reduced });
  return (
    <AnimatePresence initial={animateOnMount} onExitComplete={onExited}>
      {show ? (
        <PresenceBody key="presence" preset={preset} attributes={attributes}>
          {children}
        </PresenceBody>
      ) : null}
    </AnimatePresence>
  );
}

function PresenceBody({
  preset,
  attributes,
  children,
}: {
  preset: MotionPreset;
  attributes: Pick<PresenceProps, "className" | "id" | "role" | "aria-label">;
  children: ReactNode;
}) {
  const present = useIsPresent();
  return (
    <motion.div
      {...attributes}
      data-presence={present ? "shown" : "leaving"}
      inert={!present}
      initial={preset.initial}
      animate={preset.animate}
      exit={preset.exit}
    >
      {children}
    </motion.div>
  );
}
