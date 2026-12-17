import { MotionConfig } from "motion/react";
import type { ReactNode } from "react";
import { useReducedMotion } from "./reduced-motion";

/**
 * Wraps the editor once, near its root, so every `motion` element below
 * honours reduced motion, including the editor's own setting, which
 * `motion/react` cannot see by itself.
 */
export function MotionRoot({ children }: { children: ReactNode }) {
  const reduced = useReducedMotion();
  return (
    <MotionConfig reducedMotion={reduced ? "always" : "never"}>
      {children}
    </MotionConfig>
  );
}
