// The stylesheet pieces a component thumbnail needs. Thumbnails draw inside
// shadow roots in the editor's own document, so project tokens sit on
// `:host` instead of `:root`, and Tailwind's registered properties get plain
// defaults (browsers ignore `@property` inside a shadow root).

import type { Library } from "@delight/protocol";
import { tokenDeclarations } from "./tokens";
import type { ModeChoice } from "./types";

/** Editor themes a thumbnail can follow. */
export type ThumbnailTheme = "light" | "dark";

const PROPERTY_RULE = /@property\s+(--[A-Za-z0-9_-]+)\s*\{([^}]*)\}/g;
const INITIAL_VALUE = /initial-value\s*:\s*([^;]+);?/;

/**
 * Every `@property` in the compiled CSS as a plain declaration with its
 * initial value, set on each element in a low layer. Utilities that read a
 * property another utility may not have set, such as `--tw-border-style`
 * for `border`, then still work where registration does not apply.
 */
export function propertyDefaultsCss(css: string): string {
  const declarations: string[] = [];
  const seen = new Set<string>();
  for (const match of css.matchAll(PROPERTY_RULE)) {
    const [, name = "", body = ""] = match;
    if (seen.has(name)) continue;
    seen.add(name);
    const initial = INITIAL_VALUE.exec(body)?.[1]?.trim();
    declarations.push(`    ${name}: ${initial ? initial : "initial"};`);
  }
  if (declarations.length === 0) return "";
  return `@layer properties {\n  :host, *, ::before, ::after, ::backdrop {\n${declarations.join("\n")}\n  }\n}\n`;
}

/** The project's tokens, resolved in the given modes, on the shadow host. */
export function hostTokenCss(library: Library, modes: ModeChoice): string {
  const declarations = [...tokenDeclarations(library, modes)].sort(
    ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0),
  );
  const body = declarations
    .map(([name, value]) => `  ${name}: ${value};`)
    .join("\n");
  return `:host {\n${body}\n}\n`;
}

/**
 * The mode per collection a thumbnail uses: a collection with modes named
 * Light and Dark follows the editor's theme, and every other collection
 * shows its default mode.
 */
export function thumbnailModes(
  library: Library,
  theme: ThumbnailTheme,
): ModeChoice {
  const modes: ModeChoice = {};
  for (const collection of library.collections) {
    const names = new Map(
      collection.modes.map((mode) => [mode.name.trim().toLowerCase(), mode.id]),
    );
    const matched =
      names.has("light") && names.has("dark") ? names.get(theme) : undefined;
    modes[collection.id] = matched ?? collection.defaultModeId;
  }
  return modes;
}

/**
 * How a thumbnail lays out its component: centered on the project's
 * background, at its natural size, and scaled down to fit. Fixed overlays
 * such as dialog panels sit in the flow instead of covering the editor.
 * These rules are not in a layer, so they win over every utility.
 */
export const THUMBNAIL_CHROME_CSS = `:host {
  display: block;
  position: relative;
  overflow: hidden;
}
[data-thumbnail-root] {
  all: initial;
  position: absolute;
  inset: 0;
  display: block;
  overflow: hidden;
  background: var(--background, #ffffff);
  color: var(--foreground, #0a0a0a);
  font-family: var(--font-sans, ui-sans-serif, system-ui, sans-serif);
  font-size: 16px;
  line-height: 1.5;
  -webkit-font-smoothing: antialiased;
  -moz-osx-font-smoothing: grayscale;
  pointer-events: none;
  user-select: none;
}
[data-thumbnail-stage] {
  position: absolute;
  left: 50%;
  top: 50%;
  display: flex;
  flex-direction: column;
  align-items: center;
  width: max-content;
  min-width: 160px;
  max-width: 320px;
  transform: translate(-50%, -50%) scale(var(--thumbnail-scale, 1));
  transform-origin: center;
}
[data-thumbnail-stage] .fixed {
  position: relative;
  inset: auto;
  translate: none;
  margin: 0;
}
`;
