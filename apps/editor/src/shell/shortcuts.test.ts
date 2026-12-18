import { describe, expect, it } from "vitest";
import {
  formatShortcut,
  isEditableTarget,
  isInsideClosingWidget,
  isInsideWidget,
  matchesShortcut,
} from "@/shell/shortcuts";

const key = (
  code: string,
  modifiers: Partial<
    Pick<KeyboardEvent, "metaKey" | "ctrlKey" | "altKey" | "shiftKey">
  > = {},
) => ({
  code,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  shiftKey: false,
  ...modifiers,
});

describe("formatShortcut", () => {
  it("uses symbols on a Mac", () => {
    expect(
      formatShortcut({ code: "KeyK", mod: true, alt: true, shift: true }, true),
    ).toBe("⌥⇧⌘K");
  });

  it("uses names elsewhere", () => {
    expect(
      formatShortcut(
        { code: "KeyK", mod: true, alt: true, shift: true },
        false,
      ),
    ).toBe("Ctrl+Alt+Shift+K");
  });

  it("names digits and punctuation", () => {
    expect(formatShortcut({ code: "Digit1", alt: true }, false)).toBe("Alt+1");
    expect(formatShortcut({ code: "Backslash", mod: true }, true)).toBe("⌘\\");
  });

  it("shows a display key on its own", () => {
    expect(
      formatShortcut({ code: "Slash", shift: true, display: "?" }, false),
    ).toBe("?");
  });
});

describe("matchesShortcut", () => {
  it("matches Command on a Mac and Control elsewhere", () => {
    const shortcut = { code: "KeyK", mod: true };
    expect(
      matchesShortcut(key("KeyK", { metaKey: true }), shortcut, true),
    ).toBe(true);
    expect(
      matchesShortcut(key("KeyK", { ctrlKey: true }), shortcut, true),
    ).toBe(false);
    expect(
      matchesShortcut(key("KeyK", { ctrlKey: true }), shortcut, false),
    ).toBe(true);
  });

  it("needs the exact modifiers", () => {
    expect(matchesShortcut(key("KeyV"), { code: "KeyV" }, false)).toBe(true);
    expect(
      matchesShortcut(key("KeyV", { shiftKey: true }), { code: "KeyV" }, false),
    ).toBe(false);
    expect(
      matchesShortcut(key("KeyV", { ctrlKey: true }), { code: "KeyV" }, false),
    ).toBe(false);
    expect(matchesShortcut(key("KeyB"), { code: "KeyV" }, false)).toBe(false);
  });
});

describe("targets", () => {
  it("treats text fields as editable and buttons as not", () => {
    const input = document.createElement("input");
    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    const button = document.createElement("button");
    expect(isEditableTarget(input)).toBe(true);
    expect(isEditableTarget(document.createElement("textarea"))).toBe(true);
    expect(isEditableTarget(checkbox)).toBe(false);
    expect(isEditableTarget(button)).toBe(false);
    expect(isEditableTarget(null)).toBe(false);
  });

  it("knows when focus is inside a menu or dialog", () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const inside = document.createElement("button");
    dialog.append(inside);
    document.body.append(dialog);
    expect(isInsideWidget(inside)).toBe(true);
    expect(isInsideWidget(document.body)).toBe(false);
    dialog.remove();
  });

  it("knows when the widget holding focus is closing", () => {
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const input = document.createElement("input");
    dialog.append(input);
    document.body.append(dialog);
    expect(isInsideClosingWidget(input)).toBe(false);
    dialog.setAttribute("data-ending-style", "");
    expect(isInsideClosingWidget(input)).toBe(true);
    dialog.removeAttribute("data-ending-style");
    dialog.setAttribute("data-closed", "");
    expect(isInsideClosingWidget(input)).toBe(true);
    expect(isInsideClosingWidget(document.body)).toBe(false);
    dialog.remove();
  });
});
