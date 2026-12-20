// Smart animate: layers with the same name path on both screens move and
// resize from where they were to where they are; the rest fade in. It runs
// on the new screen's own elements with the Web Animations API, after the
// new screen has drawn, so React never sees it. Without that API (or with
// nothing to match) the new screen simply fades in.

import type { Easing, Transition } from "@delight/protocol";

/** A transition's easing as a CSS timing function. */
export function cssEasing(easing: Easing): string {
  switch (easing) {
    case "linear":
      return "linear";
    case "easeIn":
      return "cubic-bezier(0.4, 0, 1, 1)";
    case "easeInOut":
      return "cubic-bezier(0.65, 0, 0.35, 1)";
    case "easeOut":
    case "spring":
      return "cubic-bezier(0.2, 0.8, 0.2, 1)";
  }
}

/** The artboard root a rendered screen draws into. */
export function screenRoot(doc: Document): Element | null {
  return doc.querySelector("[data-artboard-id]");
}

/**
 * Every layer under a root by its name path, such as `Card/Header/Title`.
 * Layers that share a path take `#2`, `#3` in document order.
 */
export function layerPaths(root: Element): Map<string, HTMLElement> {
  const paths = new Map<string, HTMLElement>();
  const counts = new Map<string, number>();
  for (const element of root.querySelectorAll<HTMLElement>("[data-node-id]")) {
    const names: string[] = [];
    let current: Element | null = element;
    while (current && current !== root) {
      if (current.hasAttribute("data-node-id")) {
        names.unshift(current.getAttribute("data-name") ?? "");
      }
      current = current.parentElement;
    }
    const base = names.join("/");
    const seen = (counts.get(base) ?? 0) + 1;
    counts.set(base, seen);
    paths.set(seen === 1 ? base : `${base}#${seen}`, element);
  }
  return paths;
}

interface Shift {
  dx: number;
  dy: number;
}

/**
 * Plays smart animate from `from` (the screen leaving) into `to` (the
 * screen arriving). Both screens sit at the same place in the player, so
 * positions inside their documents compare directly. Returns whether it
 * animated anything.
 */
export function smartAnimate(
  from: Document,
  to: Document,
  transition: Transition,
): boolean {
  const fromRoot = screenRoot(from);
  const toRoot = screenRoot(to);
  if (!fromRoot || !toRoot) return false;
  if (typeof (toRoot as HTMLElement).animate !== "function") return false;
  const options: KeyframeAnimationOptions = {
    duration: transition.durationMs,
    easing: cssEasing(transition.easing),
    fill: "backwards",
  };
  const before = layerPaths(fromRoot);
  const after = layerPaths(toRoot);
  const shifts = new Map<Element, Shift>();
  const fading = new Set<Element>();
  let matched = 0;
  for (const [path, element] of after) {
    // The move an animated ancestor already gives this layer.
    let inherited: Shift = { dx: 0, dy: 0 };
    for (
      let parent = element.parentElement;
      parent && parent !== toRoot;
      parent = parent.parentElement
    ) {
      const shift = shifts.get(parent);
      if (shift) {
        inherited = shift;
        break;
      }
    }
    const old = before.get(path);
    if (!old) {
      // A new layer fades in, unless its parent layer already does.
      const parentLayer = element.parentElement?.closest("[data-node-id]");
      const parentFades = parentLayer ? fading.has(parentLayer) : false;
      fading.add(element);
      if (!parentFades) {
        element.animate([{ opacity: 0 }, { opacity: 1 }], options);
      }
      continue;
    }
    matched += 1;
    const a = old.getBoundingClientRect();
    const b = element.getBoundingClientRect();
    const dx = a.left - b.left;
    const dy = a.top - b.top;
    const own = { dx: dx - inherited.dx, dy: dy - inherited.dy };
    const sx = b.width > 0 ? a.width / b.width : 1;
    const sy = b.height > 0 ? a.height / b.height : 1;
    const moved = Math.abs(own.dx) > 0.5 || Math.abs(own.dy) > 0.5;
    const resized = Math.abs(sx - 1) > 0.01 || Math.abs(sy - 1) > 0.01;
    if (!moved && !resized) continue;
    shifts.set(element, { dx, dy });
    element.animate(
      [
        {
          transformOrigin: "0 0",
          transform: `translate(${own.dx}px, ${own.dy}px) scale(${sx}, ${sy})`,
        },
        { transformOrigin: "0 0", transform: "none" },
      ],
      options,
    );
  }
  if (matched === 0) {
    toRoot.animate([{ opacity: 0 }, { opacity: 1 }], options);
  }
  return true;
}
