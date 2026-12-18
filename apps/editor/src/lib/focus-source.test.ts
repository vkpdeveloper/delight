import { afterEach, describe, expect, it } from "vitest";
import {
  FOCUS_SOURCE_ATTR,
  installFocusSource,
  isNavigationKey,
} from "./focus-source";

const source = () => document.documentElement.getAttribute(FOCUS_SOURCE_ATTR);

const key = (init: KeyboardEventInit) => {
  // Sent at a button, as after a click: the capture listener still hears it.
  const button = document.createElement("button");
  document.body.append(button);
  button.dispatchEvent(
    new KeyboardEvent("keydown", { bubbles: true, ...init }),
  );
  button.remove();
};

const pointer = () =>
  document.body.dispatchEvent(new Event("pointerdown", { bubbles: true }));

let stop: (() => void) | null = null;
afterEach(() => {
  stop?.();
  stop = null;
});

describe("isNavigationKey", () => {
  it("counts keys that move focus or work the focused control", () => {
    for (const k of ["Tab", "ArrowDown", "Home", "PageUp", "Enter", " "]) {
      expect(isNavigationKey(new KeyboardEvent("keydown", { key: k })), k).toBe(
        true,
      );
    }
  });

  it("doesn't count shortcut keys", () => {
    for (const k of ["v", "r", "1", "Delete", "Backspace", "Escape"]) {
      expect(isNavigationKey(new KeyboardEvent("keydown", { key: k })), k).toBe(
        false,
      );
    }
  });

  it("doesn't count keys pressed with Ctrl, Cmd or Alt", () => {
    expect(
      isNavigationKey(
        new KeyboardEvent("keydown", { key: "ArrowLeft", metaKey: true }),
      ),
    ).toBe(false);
    expect(
      isNavigationKey(
        new KeyboardEvent("keydown", { key: "Tab", altKey: true }),
      ),
    ).toBe(false);
  });
});

describe("installFocusSource", () => {
  it("leaves the browser's rule in charge until the first press", () => {
    stop = installFocusSource();
    expect(source()).toBeNull();
  });

  it("marks pointer use on a pointer press", () => {
    stop = installFocusSource();
    pointer();
    expect(source()).toBe("pointer");
  });

  it("keeps pointer use when shortcut keys follow a click", () => {
    stop = installFocusSource();
    pointer();
    key({ key: "r" });
    key({ key: "Delete" });
    key({ key: "z", metaKey: true });
    expect(source()).toBe("pointer");
  });

  it("switches to keyboard use on Tab, Shift+Tab and the arrows", () => {
    stop = installFocusSource();
    for (const init of [
      { key: "Tab" },
      { key: "Tab", shiftKey: true },
      { key: "ArrowRight" },
    ]) {
      pointer();
      key(init);
      expect(source(), init.key).toBe("keyboard");
    }
  });

  it("hears keys that a handler stops", () => {
    stop = installFocusSource();
    pointer();
    const button = document.createElement("button");
    button.addEventListener("keydown", (event) => event.stopPropagation());
    document.body.append(button);
    button.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", bubbles: true }),
    );
    button.remove();
    expect(source()).toBe("keyboard");
  });

  it("clears the mark when stopped", () => {
    stop = installFocusSource();
    pointer();
    stop();
    stop = null;
    expect(source()).toBeNull();
    pointer();
    expect(source()).toBeNull();
  });
});
