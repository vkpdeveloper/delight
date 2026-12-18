/**
 * What the person last used to move around the editor: a pointer or the
 * keyboard. The focus rings read it from `data-focus-source` on <html>.
 *
 * Browsers draw the focus ring (`:focus-visible`) on a clicked control as
 * soon as any plain key is pressed. In a design tool people click a tool or
 * a tab and then press shortcut keys all the time, so rings would keep
 * popping up on whatever was clicked last. Here only keys that move focus
 * or work the focused control (Tab, the arrows, Home, End, Page Up, Page
 * Down, Enter, Space and F6) count as keyboard use; letters, numbers,
 * Delete and shortcuts with Ctrl, Cmd or Alt don't. A pointer press counts
 * as pointer use. Text fields keep their ring either way (see index.css).
 */

export const FOCUS_SOURCE_ATTR = "data-focus-source";

export type FocusSource = "pointer" | "keyboard";

const NAVIGATION_KEYS = new Set([
  "Tab",
  "ArrowUp",
  "ArrowDown",
  "ArrowLeft",
  "ArrowRight",
  "Home",
  "End",
  "PageUp",
  "PageDown",
  "Enter",
  " ",
  "F6",
]);

/** True when a key press means the person is moving focus by keyboard. */
export function isNavigationKey(event: KeyboardEvent): boolean {
  if (event.ctrlKey || event.metaKey || event.altKey) return false;
  return NAVIGATION_KEYS.has(event.key);
}

/**
 * Keeps `data-focus-source` on <html> up to date. Until the first press it
 * is unset, and the browser's own rule decides. Returns a function that
 * stops tracking and clears the attribute.
 */
export function installFocusSource(doc: Document = document): () => void {
  const html = doc.documentElement;
  const win = doc.defaultView;
  const set = (source: FocusSource) => {
    if (html.getAttribute(FOCUS_SOURCE_ATTR) !== source)
      html.setAttribute(FOCUS_SOURCE_ATTR, source);
  };
  const onPointerDown = () => set("pointer");
  const onKeyDown = (event: KeyboardEvent) => {
    if (isNavigationKey(event)) set("keyboard");
  };
  // Capture, so a handler that stops the event can't hide it from here.
  win?.addEventListener("pointerdown", onPointerDown, true);
  win?.addEventListener("keydown", onKeyDown, true);
  return () => {
    win?.removeEventListener("pointerdown", onPointerDown, true);
    win?.removeEventListener("keydown", onKeyDown, true);
    html.removeAttribute(FOCUS_SOURCE_ATTR);
  };
}
