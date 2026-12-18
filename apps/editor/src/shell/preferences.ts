import type { Theme } from "@/shell/editor-store";

/**
 * Editor preferences kept in this browser. They belong to the person, not
 * the project, so they never enter a .delight file.
 */

const THEME_KEY = "delight.editor-theme";
const AGENT_MOTION_KEY = "delight.agent-motion";

function read(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string): void {
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Storage can be unavailable (private mode, sandboxed panes); the
    // preference then lasts for this session only.
  }
}

export function systemTheme(): Theme {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return "light";
  }
  return window.matchMedia("(prefers-color-scheme: dark)").matches
    ? "dark"
    : "light";
}

export function initialTheme(): Theme {
  const stored = read(THEME_KEY);
  return stored === "dark" || stored === "light" ? stored : systemTheme();
}

export function saveTheme(theme: Theme): void {
  write(THEME_KEY, theme);
}

/**
 * Applies an editor theme. Only the class on <html> changes: menus and
 * dialogs portal to <body> and pick it up, while artboards render in their
 * own scope and never read these variables.
 */
export function applyTheme(
  theme: Theme,
  root: HTMLElement = document.documentElement,
): void {
  root.classList.toggle("dark", theme === "dark");
}

export function initialAgentMotion(): boolean {
  return read(AGENT_MOTION_KEY) !== "off";
}

export function saveAgentMotion(on: boolean): void {
  write(AGENT_MOTION_KEY, on ? "on" : "off");
}

export function applyAgentMotion(
  on: boolean,
  root: HTMLElement = document.documentElement,
): void {
  if (on) root.removeAttribute("data-agent-motion");
  else root.dataset.agentMotion = "off";
}

export function prefersReducedMotion(): boolean {
  if (
    typeof window === "undefined" ||
    typeof window.matchMedia !== "function"
  ) {
    return false;
  }
  return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
