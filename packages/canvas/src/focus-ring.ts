/**
 * When the canvas shows its focus ring.
 *
 * The canvas fills the window behind the editor's panels, so a ring around
 * it reads as a ring around the whole app. Browsers turn `:focus-visible`
 * on for the focused element as soon as any plain key is pressed, and the
 * canvas takes focus on every click, so every shortcut or arrow-key nudge
 * after a click would draw that ring. The canvas decides for itself
 * instead: it carries `data-keyboard-focus` only while focus got there by
 * Tab (onto the canvas, or through its layers with the canvas focused), and
 * drops it on a pointer press or when focus leaves. From then on the
 * selection outline shows where the person is working.
 */

/** The attribute the canvas's CSS draws its focus ring from. */
export const KEYBOARD_FOCUS_ATTR = "data-keyboard-focus";

function isTab(e: KeyboardEvent): boolean {
  return e.key === "Tab" && !e.ctrlKey && !e.metaKey && !e.altKey;
}

/**
 * Keeps `root`'s keyboard focus mark in step with how focus reached it.
 * Returns a function that removes the listeners and the mark.
 */
export function trackKeyboardFocus(root: HTMLElement): () => void {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  // True from a Tab key going down until it comes back up, which covers the
  // focus move the browser makes for that Tab.
  let tabbing = false;

  const show = () => root.setAttribute(KEYBOARD_FOCUS_ATTR, "");
  const hide = () => root.removeAttribute(KEYBOARD_FOCUS_ATTR);

  const onKeyDown = (e: KeyboardEvent) => {
    tabbing = isTab(e);
    // Tab inside the canvas steps through layers without moving focus;
    // it is still keyboard navigation, so the ring shows.
    if (tabbing && doc.activeElement === root) show();
  };
  const onKeyUp = (e: KeyboardEvent) => {
    if (e.key === "Tab") tabbing = false;
  };
  const onWindowPointerDown = () => {
    tabbing = false;
  };
  const onFocus = () => {
    if (tabbing) show();
  };
  const onBlur = () => {
    // Switching to another window and back keeps the ring, as the browser
    // does for its own focus ring.
    if (typeof doc.hasFocus === "function" && !doc.hasFocus()) return;
    hide();
  };

  win?.addEventListener("keydown", onKeyDown, true);
  win?.addEventListener("keyup", onKeyUp, true);
  win?.addEventListener("pointerdown", onWindowPointerDown, true);
  root.addEventListener("pointerdown", hide);
  root.addEventListener("focus", onFocus);
  root.addEventListener("blur", onBlur);

  return () => {
    win?.removeEventListener("keydown", onKeyDown, true);
    win?.removeEventListener("keyup", onKeyUp, true);
    win?.removeEventListener("pointerdown", onWindowPointerDown, true);
    root.removeEventListener("pointerdown", hide);
    root.removeEventListener("focus", onFocus);
    root.removeEventListener("blur", onBlur);
    hide();
  };
}
