import { useSyncExternalStore } from "react";

/**
 * The three contexts the editor runs in:
 * - full: a normal browser window, 1024px and up;
 * - pane: a narrow agent browser pane (inside Codex, Claude Code or
 *   T3 Code), 640 to 1023px, where both islands become drawers;
 * - phone: under 640px, where the islands become one bottom sheet.
 */
export type ShellLayout = "full" | "pane" | "phone";

const PANE_QUERY = "(max-width: 1023.98px)";
const PHONE_QUERY = "(max-width: 639.98px)";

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

export function getShellLayout(): ShellLayout {
  if (media(PHONE_QUERY)?.matches) return "phone";
  if (media(PANE_QUERY)?.matches) return "pane";
  return "full";
}

function subscribe(onChange: () => void): () => void {
  const watched = [media(PANE_QUERY), media(PHONE_QUERY)];
  for (const list of watched) list?.addEventListener("change", onChange);
  return () => {
    for (const list of watched) list?.removeEventListener("change", onChange);
  };
}

export function useShellLayout(): ShellLayout {
  return useSyncExternalStore(subscribe, getShellLayout, () => "full");
}
