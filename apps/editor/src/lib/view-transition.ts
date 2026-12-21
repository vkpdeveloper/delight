// A view transition that can't run (another started, the tab is hidden,
// reduced motion turned the opt-in off) rejects its promises. Nothing waits
// on them, so the console fills with "Transition was aborted" errors; the
// change itself has still happened. Page-to-page transitions are quieted the
// same way by a small script in index.html, which runs before the page's
// first frame.

interface QuietTransition {
  ready?: Promise<unknown>;
  finished?: Promise<unknown>;
  updateCallbackDone?: Promise<unknown>;
}

/** Marks a view transition's promises as handled. */
export function quietTransition(
  transition: QuietTransition | null | undefined,
): void {
  if (!transition) return;
  transition.ready?.catch(() => {});
  transition.finished?.catch(() => {});
  transition.updateCallbackDone?.catch(() => {});
}
