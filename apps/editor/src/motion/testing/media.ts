/**
 * A `matchMedia` for tests that answers the reduced-motion query, since
 * jsdom has none. `stubReducedMotion` returns a function that puts the
 * previous `matchMedia` back.
 */

type Listener = (event: { matches: boolean; media: string }) => void;

export interface ReducedMotionStub {
  set(on: boolean): void;
  restore(): void;
}

export function stubReducedMotion(initial: boolean): ReducedMotionStub {
  const previous = window.matchMedia;
  const listeners = new Set<Listener>();
  let reduced = initial;

  window.matchMedia = (query: string): MediaQueryList => {
    const answers = () =>
      query.includes("prefers-reduced-motion") ? reduced : false;
    const list = {
      media: query,
      get matches() {
        return answers();
      },
      onchange: null,
      addEventListener: (_type: string, listener: Listener) =>
        listeners.add(listener),
      removeEventListener: (_type: string, listener: Listener) =>
        listeners.delete(listener),
      addListener: (listener: Listener) => listeners.add(listener),
      removeListener: (listener: Listener) => listeners.delete(listener),
      dispatchEvent: () => false,
    };
    return list as unknown as MediaQueryList;
  };

  return {
    set(on) {
      reduced = on;
      for (const listener of listeners) {
        listener({ matches: on, media: "(prefers-reduced-motion: reduce)" });
      }
    },
    restore() {
      window.matchMedia = previous;
      listeners.clear();
    },
  };
}
