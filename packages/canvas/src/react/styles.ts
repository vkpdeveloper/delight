/**
 * The canvas chrome's own CSS. It uses the Delight design system's variables
 * when the page defines them (--canvas, --iris, --agent-1 to --agent-6 and so
 * on) and falls back to the same values, so the canvas looks right before the
 * editor's theme loads. Nothing here reaches inside an artboard except the
 * box that holds it.
 */
export const CANVAS_CSS = `
.dl-canvas {
  position: relative;
  overflow: hidden;
  width: 100%;
  height: 100%;
  background: var(--canvas, #f1f0ec);
  outline: none;
  touch-action: none;
  user-select: none;
  -webkit-user-select: none;
  contain: strict;
  isolation: isolate;
  font-family: var(--font-sans, "Geist", ui-sans-serif, system-ui, sans-serif);
  --dl-agent-1: var(--agent-1, #0f766e);
  --dl-agent-2: var(--agent-2, #b45309);
  --dl-agent-3: var(--agent-3, #be123c);
  --dl-agent-4: var(--agent-4, #0369a1);
  --dl-agent-5: var(--agent-5, #15803d);
  --dl-agent-6: var(--agent-6, #a21caf);
  --dl-agent-fg: var(--agent-foreground, #ffffff);
}
.dark .dl-canvas,
.dl-canvas.dark {
  background: var(--canvas, #161615);
  --dl-agent-1: var(--agent-1, #2dd4bf);
  --dl-agent-2: var(--agent-2, #fbbf24);
  --dl-agent-3: var(--agent-3, #fb7185);
  --dl-agent-4: var(--agent-4, #38bdf8);
  --dl-agent-5: var(--agent-5, #4ade80);
  --dl-agent-6: var(--agent-6, #e879f9);
  --dl-agent-fg: var(--agent-foreground, #161615);
}
/* The ring shows only when focus came by Tab (see focus-ring.ts): the canvas
   fills the window, and a ring after a click reads as one round the app. */
.dl-canvas[data-keyboard-focus]:focus {
  box-shadow: inset 0 0 0 2px var(--iris, #5452d1);
}
.dl-canvas-surface {
  position: absolute;
  left: 0;
  top: 0;
  pointer-events: none;
}
.dl-world,
.dl-flight {
  position: absolute;
  left: 0;
  top: 0;
  width: 0;
  height: 0;
  transform-origin: 0 0;
  will-change: transform;
}
.dl-flight {
  pointer-events: none;
}
.dl-canvas[data-mode="edit"] .dl-world {
  pointer-events: none;
}
.dl-artboard {
  position: absolute;
  box-sizing: border-box;
  overflow: clip;
  contain: strict;
  background: #ffffff;
  color: #1c1b19;
  user-select: text;
  -webkit-user-select: text;
  transition: opacity 160ms ease-out;
  /* Each artboard is its own layer, so the sharp redraw after a zoom goes
     one artboard at a time. The flat 3D transform keeps the layer's place
     in the layer tree while the engine turns the transform hint off for a
     frame. */
  transform: translateZ(0);
  will-change: transform, opacity;
}
.dl-canvas[data-mode="edit"] .dl-artboard {
  user-select: none;
  -webkit-user-select: none;
}
.dl-artboard[data-pending] {
  opacity: 0;
  transition: none;
}
.dl-canvas[data-reduced-motion="true"] .dl-artboard {
  transition: none;
}
.dl-artboard img {
  -webkit-user-drag: none;
}
.dl-layer {
  position: absolute;
  inset: 0;
  overflow: hidden;
  pointer-events: none;
}
.dl-overlay {
  position: absolute;
  inset: 0;
  pointer-events: none;
}
.dl-overlay > * {
  pointer-events: auto;
}
.dl-agent-cursor {
  position: absolute;
  left: 0;
  top: 0;
  will-change: transform, opacity;
  color: var(--dl-agent-1);
}
.dl-agent-cursor[data-agent-color="2"] { color: var(--dl-agent-2); }
.dl-agent-cursor[data-agent-color="3"] { color: var(--dl-agent-3); }
.dl-agent-cursor[data-agent-color="4"] { color: var(--dl-agent-4); }
.dl-agent-cursor[data-agent-color="5"] { color: var(--dl-agent-5); }
.dl-agent-cursor[data-agent-color="6"] { color: var(--dl-agent-6); }
.dl-agent-cursor svg {
  display: block;
  fill: currentColor;
  stroke: var(--dl-agent-fg);
  overflow: visible;
}
.dl-agent-label {
  position: absolute;
  left: 12px;
  top: 16px;
  display: flex;
  align-items: center;
  gap: 5px;
  height: 20px;
  padding: 0 8px;
  border-radius: 9999px;
  background: currentColor;
  white-space: nowrap;
  font-size: 11px;
  line-height: 20px;
}
.dl-agent-client {
  color: var(--dl-agent-fg);
  font-weight: 600;
}
.dl-agent-client::after {
  content: "";
  display: inline-block;
  width: 1px;
  height: 10px;
  margin-left: 5px;
  vertical-align: -1px;
  background: var(--dl-agent-fg);
  opacity: 0.45;
}
.dl-agent-name {
  color: var(--dl-agent-fg);
  font-weight: 500;
}
.dl-agent-tag {
  position: absolute;
  left: 0;
  top: 0;
  display: flex;
  align-items: center;
  gap: 6px;
  height: 20px;
  margin: 0;
  padding: 0 8px;
  border: 0;
  border-radius: 9999px;
  background: var(--dl-agent-1);
  color: var(--dl-agent-fg);
  font: 500 11px/20px var(--font-sans, "Geist", ui-sans-serif, system-ui, sans-serif);
  white-space: nowrap;
  cursor: pointer;
  pointer-events: auto;
  will-change: transform, opacity;
  transition: filter 120ms ease-out;
}
.dl-agent-tag:hover { filter: brightness(1.08); }
.dl-agent-tag:focus-visible {
  outline: 2px solid var(--iris, #5452d1);
  outline-offset: 2px;
}
.dl-agent-tag[data-agent-color="2"] { background: var(--dl-agent-2); }
.dl-agent-tag[data-agent-color="3"] { background: var(--dl-agent-3); }
.dl-agent-tag[data-agent-color="4"] { background: var(--dl-agent-4); }
.dl-agent-tag[data-agent-color="5"] { background: var(--dl-agent-5); }
.dl-agent-tag[data-agent-color="6"] { background: var(--dl-agent-6); }
.dl-agent-dots {
  display: inline-flex;
  gap: 2px;
}
.dl-agent-dots i {
  display: block;
  width: 3px;
  height: 3px;
  border-radius: 9999px;
  background: currentColor;
  animation: dl-breathe 1.4s ease-in-out infinite;
}
.dl-agent-dots i:nth-child(2) { animation-delay: 0.2s; }
.dl-agent-dots i:nth-child(3) { animation-delay: 0.4s; }
.dl-canvas[data-reduced-motion="true"] .dl-agent-dots i {
  animation: none;
  opacity: 0.8;
}
@keyframes dl-breathe {
  0%, 100% { opacity: 0.35; }
  50% { opacity: 1; }
}
.dl-visually-hidden {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  white-space: nowrap;
  border: 0;
}
`;
