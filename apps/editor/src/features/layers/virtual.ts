// Windowing for the layer list: only the rows in view, plus a small overscan,
// are mounted, so a 100,000-node page scrolls like a short one.

import { ROW_HEIGHT } from "./tree";

/** Rows mounted above and below the viewport. */
export const OVERSCAN = 8;

/** Viewport height used until the panel can be measured. */
export const DEFAULT_VIEWPORT = 600;

/** The half-open range of row indexes to mount. */
export function visibleRange(
  scrollTop: number,
  viewport: number,
  count: number,
  rowHeight = ROW_HEIGHT,
  overscan = OVERSCAN,
): { start: number; end: number } {
  const maxScroll = Math.max(0, count * rowHeight - viewport);
  const top = Math.min(Math.max(0, scrollTop), maxScroll);
  const first = Math.floor(top / rowHeight);
  const inView = Math.ceil(viewport / rowHeight) + 1;
  return {
    start: Math.max(0, first - overscan),
    end: Math.min(count, first + inView + overscan),
  };
}

/** The scroll offset that brings a row fully into view, moving as little as possible. */
export function scrollToReveal(
  index: number,
  scrollTop: number,
  viewport: number,
  rowHeight = ROW_HEIGHT,
): number {
  const top = index * rowHeight;
  const bottom = top + rowHeight;
  if (top < scrollTop) {
    return top;
  }
  if (bottom > scrollTop + viewport) {
    return Math.max(0, bottom - viewport);
  }
  return scrollTop;
}
