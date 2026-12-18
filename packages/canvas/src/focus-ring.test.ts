import { describe, expect, it } from "vitest";
import { KEYBOARD_FOCUS_ATTR, trackKeyboardFocus } from "./focus-ring";

/**
 * A canvas root in a page, with just enough of the DOM for the tracker:
 * events on the window and the root, the focused element and whether the
 * window has focus. A real pointer press reaches the window's capture
 * listener before the root, so `press` sends it there first.
 */
function page() {
  const win = new EventTarget();
  const attrs = new Map<string, string>();
  const state = { active: null as unknown, windowFocused: true };
  const doc = {
    defaultView: win,
    get activeElement() {
      return state.active;
    },
    hasFocus: () => state.windowFocused,
  };
  const root = Object.assign(new EventTarget(), {
    ownerDocument: doc,
    setAttribute: (name: string, value: string) => attrs.set(name, value),
    removeAttribute: (name: string) => attrs.delete(name),
  });
  const stop = trackKeyboardFocus(root as unknown as HTMLElement);

  const keyEvent = (type: string, key: string, mods: object = {}) =>
    Object.assign(new Event(type), {
      key,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      shiftKey: false,
      ...mods,
    });

  return {
    state,
    stop,
    ring: () => attrs.has(KEYBOARD_FOCUS_ATTR),
    /** A key going down and up; `moveFocus` runs where the browser would. */
    press(key: string, mods: object = {}, moveFocus?: () => void) {
      win.dispatchEvent(keyEvent("keydown", key, mods));
      moveFocus?.();
      win.dispatchEvent(keyEvent("keyup", key, mods));
    },
    focusCanvas() {
      state.active = root;
      root.dispatchEvent(new Event("focus"));
    },
    blurCanvas() {
      state.active = null;
      root.dispatchEvent(new Event("blur"));
    },
    /** A click on the canvas, which focuses it as the canvas does. */
    clickCanvas() {
      win.dispatchEvent(new Event("pointerdown"));
      root.dispatchEvent(new Event("pointerdown"));
      if (state.active !== root) this.focusCanvas();
    },
  };
}

describe("trackKeyboardFocus", () => {
  it("draws no ring when a click focuses the canvas", () => {
    const p = page();
    p.clickCanvas();
    expect(p.ring()).toBe(false);
  });

  it("draws no ring for shortcuts and arrow nudges after a click", () => {
    const p = page();
    p.clickCanvas();
    for (const key of ["v", "f", "ArrowRight", "Delete", "Escape", " "]) {
      p.press(key);
      expect(p.ring(), key).toBe(false);
    }
  });

  it("draws the ring when Tab moves focus onto the canvas", () => {
    const p = page();
    p.press("Tab", {}, () => p.focusCanvas());
    expect(p.ring()).toBe(true);
  });

  it("draws the ring for Shift+Tab onto the canvas too", () => {
    const p = page();
    p.press("Tab", { shiftKey: true }, () => p.focusCanvas());
    expect(p.ring()).toBe(true);
  });

  it("draws the ring when Tab steps through layers on a focused canvas", () => {
    const p = page();
    p.clickCanvas();
    p.press("Tab");
    expect(p.ring()).toBe(true);
  });

  it("takes the ring away on a pointer press", () => {
    const p = page();
    p.press("Tab", {}, () => p.focusCanvas());
    p.clickCanvas();
    expect(p.ring()).toBe(false);
  });

  it("takes the ring away when focus leaves", () => {
    const p = page();
    p.press("Tab", {}, () => p.focusCanvas());
    p.blurCanvas();
    expect(p.ring()).toBe(false);
  });

  it("keeps the ring while the person is in another window", () => {
    const p = page();
    p.press("Tab", {}, () => p.focusCanvas());
    p.state.windowFocused = false;
    p.blurCanvas();
    expect(p.ring()).toBe(true);
  });

  it("draws no ring when something else focuses the canvas later", () => {
    const p = page();
    // Tab lands on a button elsewhere, then a menu hands focus back.
    p.press("Tab");
    p.focusCanvas();
    expect(p.ring()).toBe(false);
  });

  it("ignores Tab with Ctrl, Cmd or Alt held", () => {
    const p = page();
    p.press("Tab", { ctrlKey: true }, () => p.focusCanvas());
    expect(p.ring()).toBe(false);
  });

  it("removes the ring and stops listening when detached", () => {
    const p = page();
    p.press("Tab", {}, () => p.focusCanvas());
    p.stop();
    expect(p.ring()).toBe(false);
    p.blurCanvas();
    p.press("Tab", {}, () => p.focusCanvas());
    expect(p.ring()).toBe(false);
  });
});
