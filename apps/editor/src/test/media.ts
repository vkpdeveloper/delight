/**
 * A matchMedia for jsdom that answers width queries from the window size,
 * so tests can render the full, pane and phone layouts.
 */

type Listener = (event: { matches: boolean; media: string }) => void;

interface Entry {
  query: string;
  listeners: Set<Listener>;
  last: boolean;
}

const entries = new Set<Entry>();
let reducedMotion = false;

function evaluate(query: string): boolean {
  const max = /\(max-width:\s*([\d.]+)px\)/.exec(query);
  if (max) return window.innerWidth <= Number(max[1]);
  const min = /\(min-width:\s*([\d.]+)px\)/.exec(query);
  if (min) return window.innerWidth >= Number(min[1]);
  if (query.includes("prefers-reduced-motion")) return reducedMotion;
  return false;
}

export function installMatchMedia(): void {
  window.matchMedia = (query: string): MediaQueryList => {
    const entry: Entry = { query, listeners: new Set(), last: evaluate(query) };
    entries.add(entry);
    const add = (listener: Listener) => entry.listeners.add(listener);
    const remove = (listener: Listener) => entry.listeners.delete(listener);
    return {
      media: query,
      get matches() {
        return evaluate(query);
      },
      onchange: null,
      addEventListener: (_type: string, listener: Listener) => add(listener),
      removeEventListener: (_type: string, listener: Listener) =>
        remove(listener),
      addListener: add,
      removeListener: remove,
      dispatchEvent: () => false,
    } as unknown as MediaQueryList;
  };
}

function notify(): void {
  for (const entry of entries) {
    const matches = evaluate(entry.query);
    if (matches === entry.last) continue;
    entry.last = matches;
    for (const listener of entry.listeners) {
      listener({ matches, media: entry.query });
    }
  }
}

/** Resizes the window and tells every media query and resize listener. */
export function setViewport(width: number, height = 800): void {
  Object.defineProperty(window, "innerWidth", {
    configurable: true,
    writable: true,
    value: width,
  });
  Object.defineProperty(window, "innerHeight", {
    configurable: true,
    writable: true,
    value: height,
  });
  notify();
  window.dispatchEvent(new Event("resize"));
}

export function setReducedMotion(on: boolean): void {
  reducedMotion = on;
  notify();
}
