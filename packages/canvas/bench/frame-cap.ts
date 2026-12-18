/**
 * Holds every requestAnimationFrame user on the page (the engine, React and
 * the benchmark itself) to at most `fps` frames a second, all sharing one
 * browser frame. For the capped stress run: Chrome runs with vsync off, and
 * this keeps the page from asking for more frames than that, so a stall
 * that only comes from a flooded drawing queue goes away here while a real
 * one stays. Animations the compositor runs on its own (Web Animations on
 * transform and opacity) are not held back.
 */
export function capFrameRate(fps: number): void {
  const native = window.requestAnimationFrame.bind(window);
  const interval = 1000 / fps;
  let callbacks = new Map<number, FrameRequestCallback>();
  let nextId = 1;
  let scheduled = false;
  let last = Number.NEGATIVE_INFINITY;

  const run = (t: number): void => {
    scheduled = false;
    last = t;
    const due = callbacks;
    callbacks = new Map();
    for (const callback of due.values()) {
      try {
        callback(t);
      } catch (error) {
        reportError(error);
      }
    }
  };

  const schedule = (): void => {
    if (scheduled) return;
    scheduled = true;
    const wait = last + interval - performance.now();
    if (wait > 0.5) setTimeout(() => native(run), wait);
    else native(run);
  };

  window.requestAnimationFrame = (callback: FrameRequestCallback): number => {
    const id = nextId++;
    callbacks.set(id, callback);
    schedule();
    return id;
  };
  window.cancelAnimationFrame = (id: number): void => {
    callbacks.delete(id);
  };
}
