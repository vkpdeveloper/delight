import type { AgentColor } from "./types";

/**
 * Editor chrome colors the canvas paints with. They come from the Delight
 * design system's CSS variables when the page defines them, so the Light and
 * Dark editor themes apply without the canvas knowing which is on. These
 * never touch a project's own tokens or what renders inside an artboard.
 */
export interface CanvasTheme {
  dark: boolean;
  canvas: string;
  artboard: string;
  hairline: string;
  muted: string;
  iris: string;
  irisSoft: string;
  onIris: string;
  agents: readonly [string, string, string, string, string, string];
  agentForeground: string;
  font: string;
}

export const LIGHT_THEME: CanvasTheme = {
  dark: false,
  canvas: "#f1f0ec",
  artboard: "#ffffff",
  hairline: "#e6e4df",
  muted: "#6b6862",
  iris: "#5452d1",
  irisSoft: "#eeeefc",
  onIris: "#ffffff",
  agents: ["#0f766e", "#b45309", "#be123c", "#0369a1", "#15803d", "#a21caf"],
  agentForeground: "#ffffff",
  font: '"Geist", ui-sans-serif, system-ui, sans-serif',
};

export const DARK_THEME: CanvasTheme = {
  dark: true,
  canvas: "#161615",
  artboard: "#ffffff",
  hairline: "#34332f",
  muted: "#a3a19b",
  iris: "#8f8cf7",
  irisSoft: "#26254a",
  onIris: "#17162b",
  agents: ["#2dd4bf", "#fbbf24", "#fb7185", "#38bdf8", "#4ade80", "#e879f9"],
  agentForeground: "#161615",
  font: '"Geist", ui-sans-serif, system-ui, sans-serif',
};

export function agentColor(theme: CanvasTheme, color: AgentColor): string {
  return theme.agents[color - 1] ?? theme.agents[0];
}

/** Read the chrome colors from the CSS variables in scope at `el`. */
export function readTheme(el: Element): CanvasTheme {
  const dark = el.closest(".dark") !== null;
  const base = dark ? DARK_THEME : LIGHT_THEME;
  if (typeof getComputedStyle !== "function") return base;
  const cs = getComputedStyle(el);
  const v = (name: string, fallback: string) => {
    const value = cs.getPropertyValue(name).trim();
    return value === "" ? fallback : value;
  };
  return {
    dark,
    canvas: v("--canvas", base.canvas),
    artboard: base.artboard,
    hairline: v("--border", base.hairline),
    muted: v("--muted-foreground", base.muted),
    iris: v("--iris", base.iris),
    irisSoft: v("--iris-soft", base.irisSoft),
    onIris: v("--primary-foreground", base.onIris),
    agents: [
      v("--agent-1", base.agents[0]),
      v("--agent-2", base.agents[1]),
      v("--agent-3", base.agents[2]),
      v("--agent-4", base.agents[3]),
      v("--agent-5", base.agents[4]),
      v("--agent-6", base.agents[5]),
    ],
    agentForeground: v("--agent-foreground", base.agentForeground),
    font: v("--font-sans", base.font),
  };
}
