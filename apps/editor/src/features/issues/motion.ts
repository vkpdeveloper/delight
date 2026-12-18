// Motion for the issue list, from the shared tokens: rows arrive and leave
// in place with opacity and scale, the list glides when a row goes, and
// the fix preview and exception form open like a popover. Reduced motion
// makes every one of them instant.

import {
  arrive,
  glide,
  type MotionPreset,
  presenceMotion,
  useReducedMotion,
} from "@/motion";

export function useIssuesMotion(): { reduced: boolean } {
  return { reduced: useReducedMotion() };
}

/** A row of the list: arrives in place, leaves with a fade, glides on reflow. */
export function listMotion(reduced: boolean): MotionPreset & {
  transition: ReturnType<typeof glide>;
} {
  return { ...arrive({ reduced }), transition: glide({ reduced }) };
}

/** The fix preview and the exception form, opening under their row. */
export function drawerMotion(reduced: boolean): MotionPreset {
  return presenceMotion("popover", { side: "bottom", reduced });
}
