import { useSyncExternalStore } from "react";

/**
 * Reduced motion comes from two places: the system setting
 * (`prefers-reduced-motion: reduce`) and the editor's own preference,
 * which the shell writes to the root element as `data-motion="reduced"`.
 * The editor can also turn agent animation off on its own with
 * `data-agent-motion="off"`.
 *
 * Every helper in this folder checks this and falls back to an instant
 * change: no travel, no scale, no fade longer than a frame.
 */

export const REDUCED_MOTION_QUERY = "(prefers-reduced-motion: reduce)";

function query(): MediaQueryList | undefined {
  if (typeof window === "undefined" || !window.matchMedia) return undefined;
  return window.matchMedia(REDUCED_MOTION_QUERY);
}

function root(): HTMLElement | undefined {
  return typeof document === "undefined" ? undefined : document.documentElement;
}

/** Whether motion should be reduced right now, read without a hook. */
export function isReducedMotion(): boolean {
  if (root()?.dataset.motion === "reduced") return true;
  return query()?.matches ?? false;
}

/** Whether agents' cursors and writes should animate right now. */
export function isAgentMotionOn(): boolean {
  if (isReducedMotion()) return false;
  return root()?.dataset.agentMotion !== "off";
}

/** Calls `onChange` whenever either preference changes. */
export function subscribeMotionPreference(onChange: () => void): () => void {
  const media = query();
  media?.addEventListener("change", onChange);
  const element = root();
  const observer =
    element && typeof MutationObserver !== "undefined"
      ? new MutationObserver(onChange)
      : undefined;
  if (element && observer) {
    observer.observe(element, {
      attributes: true,
      attributeFilter: ["data-motion", "data-agent-motion"],
    });
  }
  return () => {
    media?.removeEventListener("change", onChange);
    observer?.disconnect();
  };
}

const serverValue = () => false;

/** True while motion should be reduced; re-renders when that changes. */
export function useReducedMotion(): boolean {
  return useSyncExternalStore(
    subscribeMotionPreference,
    isReducedMotion,
    serverValue,
  );
}

/** True while agents' cursors and writes should animate. */
export function useAgentMotion(): boolean {
  return useSyncExternalStore(
    subscribeMotionPreference,
    isAgentMotionOn,
    serverValue,
  );
}
