/**
 * Keyboard shortcuts. They match on `event.code`, the physical key, so
 * Option and Alt combinations work on every layout (on a Mac, Option+1
 * types "¡" but its code is still Digit1).
 */
export interface Shortcut {
  code: string;
  /** Command on a Mac, Control elsewhere. */
  mod?: boolean;
  shift?: boolean;
  alt?: boolean;
  /** Shown instead of the key name, such as "?" for Shift+Slash. */
  display?: string;
}

export function isMac(): boolean {
  return (
    typeof navigator !== "undefined" &&
    /Mac|iPhone|iPad|iPod/.test(navigator.userAgent)
  );
}

const KEY_NAMES: Record<string, string> = {
  Equal: "=",
  Minus: "-",
  Backslash: "\\",
  Slash: "/",
  Enter: "↵",
  Escape: "Esc",
  Space: "Space",
  BracketLeft: "[",
  BracketRight: "]",
  Comma: ",",
  Period: ".",
};

function keyName(code: string): string {
  if (code.startsWith("Key")) return code.slice(3);
  if (code.startsWith("Digit")) return code.slice(5);
  return KEY_NAMES[code] ?? code;
}

/** Renders a shortcut for display, such as ⌘K on a Mac or Ctrl+K elsewhere. */
export function formatShortcut(shortcut: Shortcut, mac = isMac()): string {
  if (shortcut.display && !shortcut.mod && !shortcut.alt)
    return shortcut.display;
  const key = shortcut.display ?? keyName(shortcut.code);
  if (mac) {
    return `${shortcut.alt ? "⌥" : ""}${shortcut.shift ? "⇧" : ""}${shortcut.mod ? "⌘" : ""}${key}`;
  }
  const parts: string[] = [];
  if (shortcut.mod) parts.push("Ctrl");
  if (shortcut.alt) parts.push("Alt");
  if (shortcut.shift) parts.push("Shift");
  parts.push(key);
  return parts.join("+");
}

export function matchesShortcut(
  event: Pick<
    KeyboardEvent,
    "code" | "metaKey" | "ctrlKey" | "altKey" | "shiftKey"
  >,
  shortcut: Shortcut,
  mac = isMac(),
): boolean {
  if (event.code !== shortcut.code) return false;
  const mod = mac ? event.metaKey : event.ctrlKey;
  const other = mac ? event.ctrlKey : event.metaKey;
  return (
    mod === Boolean(shortcut.mod) &&
    !other &&
    event.altKey === Boolean(shortcut.alt) &&
    event.shiftKey === Boolean(shortcut.shift)
  );
}

/** True when the key press belongs to a text field rather than the editor. */
export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  const tag = target.tagName;
  if (tag === "TEXTAREA" || tag === "SELECT") return true;
  if (tag === "INPUT") {
    const type = (target as HTMLInputElement).type;
    return ![
      "button",
      "checkbox",
      "radio",
      "range",
      "submit",
      "reset",
    ].includes(type);
  }
  return false;
}

/** True when focus sits in a menu, list or dialog that handles its own keys. */
export function isInsideWidget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest('[role="menu"],[role="listbox"],[role="dialog"]') !== null
  );
}

/**
 * True when the target sits in a dialog, menu or list that is closing or
 * closed. Focus can linger there while it fades out; keys pressed then are
 * meant for the editor, not for the widget that is going away.
 */
export function isInsideClosingWidget(target: EventTarget | null): boolean {
  return (
    target instanceof Element &&
    target.closest("[data-ending-style],[data-closed]") !== null
  );
}
