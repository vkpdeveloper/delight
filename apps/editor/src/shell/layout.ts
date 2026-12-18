import { useSyncExternalStore } from "react";

/**
 * The three contexts the editor runs in:
 * - full: a normal browser window, 1024px and up;
 * - pane: a narrow agent browser pane (inside Codex, Claude Code or
 *   T3 Code), under 1024px with a mouse or trackpad, where both islands
 *   become drawers, one open at a time. Agent panes are often 480px or
 *   less, so a narrow window with a fine pointer stays a pane down to
 *   420px;
 * - phone: a touch screen under 640px, or any window under 420px, where
 *   the islands become one bottom sheet.
 */
export type ShellLayout = "full" | "pane" | "phone";

const PANE_QUERY = "(max-width: 1023.98px)";
/** Under this width every window is a phone, whatever its pointer. */
const PHONE_QUERY = "(max-width: 419.98px)";
/** Under this width a touch screen is a phone. */
const TOUCH_WIDTH_QUERY = "(max-width: 639.98px)";
/** A primary pointer that can't hover precisely: a finger. */
const COARSE_QUERY = "(pointer: coarse)";

const QUERIES = [PANE_QUERY, PHONE_QUERY, TOUCH_WIDTH_QUERY, COARSE_QUERY];

const lists = new Map<string, MediaQueryList | null>();

function media(query: string): MediaQueryList | null {
  if (!lists.has(query)) {
    const list =
      typeof window !== "undefined" && typeof window.matchMedia === "function"
        ? window.matchMedia(query)
        : null;
    lists.set(query, list);
  }
  return lists.get(query) ?? null;
}

/** Forgets cached media lists; tests call this after mocking matchMedia. */
export function resetLayoutCache(): void {
  lists.clear();
}

/** The layout for a window of this width and pointer. Pure, for tests. */
export function layoutFor(width: number, coarsePointer: boolean): ShellLayout {
  if (width < 420) return "phone";
  if (width < 640 && coarsePointer) return "phone";
  if (width < 1024) return "pane";
  return "full";
}

export function getShellLayout(): ShellLayout {
  if (media(PHONE_QUERY)?.matches) return "phone";
  if (media(TOUCH_WIDTH_QUERY)?.matches && media(COARSE_QUERY)?.matches) {
    return "phone";
  }
  if (media(PANE_QUERY)?.matches) return "pane";
  return "full";
}

function subscribe(onChange: () => void): () => void {
  const watched = QUERIES.map(media);
  for (const list of watched) list?.addEventListener("change", onChange);
  return () => {
    for (const list of watched) list?.removeEventListener("change", onChange);
  };
}

export function useShellLayout(): ShellLayout {
  return useSyncExternalStore(subscribe, getShellLayout, () => "full");
}
