import type { NodeId, Rect } from "./types";

/**
 * Ids of the nodes under a screen point inside an artboard, outermost first,
 * not including the artboard. Uses each element's on-screen box, so it works
 * while the artboard's content is inert in Edit mode (inert content can't be
 * the target of browser hit-testing). Children are checked from the last
 * painted to the first, so the topmost sibling wins.
 */
export function hitTestPath(
  artboardEl: HTMLElement,
  clientX: number,
  clientY: number,
  maxDepth = 64,
): NodeId[] {
  const path: NodeId[] = [];
  let current: Element = artboardEl;
  for (let depth = 0; depth < maxDepth; depth++) {
    const hit = topmostChildAt(current, clientX, clientY);
    if (!hit) break;
    const id = (hit as HTMLElement | SVGElement).dataset.nodeId;
    if (id) path.push(id);
    current = hit;
  }
  return path;
}

function topmostChildAt(parent: Element, x: number, y: number): Element | null {
  const children = parent.children;
  for (let i = children.length - 1; i >= 0; i--) {
    const child = children[i];
    if (!child || !(child as HTMLElement | SVGElement).dataset?.nodeId)
      continue;
    const r = child.getBoundingClientRect();
    if (r.width <= 0 && r.height <= 0) continue;
    if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom)
      return child;
  }
  return null;
}

/**
 * An element's layout box relative to its artboard, in page units. Reads
 * offsets, which ignore transforms, so the result is where the element is
 * laid out even while the camera zooms or a move animation is running.
 */
export function measureInArtboard(
  el: Element,
  artboardEl: HTMLElement,
  zoom: number,
): Rect | null {
  if (!(el instanceof HTMLElement)) {
    // SVG shapes have no layout offsets; use their box on screen instead.
    const r = el.getBoundingClientRect();
    const a = artboardEl.getBoundingClientRect();
    if (zoom <= 0) return null;
    return {
      x: (r.left - a.left) / zoom,
      y: (r.top - a.top) / zoom,
      width: r.width / zoom,
      height: r.height / zoom,
    };
  }
  if (el === artboardEl) {
    return { x: 0, y: 0, width: el.offsetWidth, height: el.offsetHeight };
  }
  let x = 0;
  let y = 0;
  let current: HTMLElement | null = el;
  let guard = 0;
  while (current && current !== artboardEl && guard < 256) {
    guard++;
    x += current.offsetLeft;
    y += current.offsetTop;
    const parent = current.offsetParent as HTMLElement | null;
    if (!parent) return null;
    x += parent.clientLeft - (parent === artboardEl ? 0 : parent.scrollLeft);
    y += parent.clientTop - (parent === artboardEl ? 0 : parent.scrollTop);
    current = parent;
  }
  if (current !== artboardEl) return null;
  return { x, y, width: el.offsetWidth, height: el.offsetHeight };
}

/**
 * Where an event started. Inside a shadow root, such as an instance's
 * drawing, `event.target` names the element holding the root instead.
 */
export function originalTarget(event: Event): EventTarget | null {
  return event.composedPath()[0] ?? event.target;
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest("[contenteditable=''], [contenteditable='true']")) {
    return true;
  }
  const tag = target.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT";
}

/** Inherited text properties a cloned element needs to look the same. */
export const INHERITED_TEXT_PROPS = [
  "color",
  "font-family",
  "font-size",
  "font-weight",
  "font-style",
  "line-height",
  "letter-spacing",
  "text-align",
  "text-transform",
  "white-space",
] as const;
