// Where an artboard sits in a thumbnail box, and the queue that lets a page
// with many thumbnails draw them a few at a time.

/** Artboards at least this wide are pages: they fill the box's width. */
export const PAGE_WIDTH = 720;

/** Space kept around an artboard that is shown whole, in pixels. */
export const FIT_PADDING = 12;

export interface Fit {
  scale: number;
  /** Offset of the scaled artboard's top-left corner inside the box. */
  x: number;
  y: number;
}

/**
 * Where an artboard sits in a thumbnail box. A page-sized artboard (desktop
 * or tablet) fills the box's width and shows its top, the part people
 * recognise; a narrower one, such as a phone screen or a component sheet, is
 * shown whole and centred. Never scales up.
 */
export function fitArtboard(
  artboard: { width: number; height: number },
  box: { width: number; height: number },
): Fit {
  const { width, height } = artboard;
  if (width <= 0 || height <= 0 || box.width <= 0 || box.height <= 0) {
    return { scale: 1, x: 0, y: 0 };
  }
  if (width >= PAGE_WIDTH) {
    const scale = Math.min(1, box.width / width);
    const shown = height * scale;
    return {
      scale,
      x: (box.width - width * scale) / 2,
      y: shown < box.height ? (box.height - shown) / 2 : 0,
    };
  }
  const room = {
    width: Math.max(1, box.width - FIT_PADDING * 2),
    height: Math.max(1, box.height - FIT_PADDING * 2),
  };
  const scale = Math.min(1, room.width / width, room.height / height);
  return {
    scale,
    x: (box.width - width * scale) / 2,
    y: (box.height - height * scale) / 2,
  };
}

/** Hands out a few drawing slots at a time, first come first served. */
export interface DrawQueue {
  /**
   * Calls `start` once a slot is free, with a function that frees it.
   * Returns a cancel function: before `start` runs it leaves the line;
   * after, it frees the slot (freeing twice is harmless).
   */
  enqueue(start: (release: () => void) => void): () => void;
  /** Slots in use and drawings waiting, for tests and measurements. */
  readonly active: number;
  readonly waiting: number;
}

interface QueueEntry {
  start: (release: () => void) => void;
  release?: () => void;
}

export function createDrawQueue(limit = 2): DrawQueue {
  const slots = Math.max(1, Math.floor(limit));
  let active = 0;
  const line: QueueEntry[] = [];

  const pump = () => {
    while (active < slots) {
      const next = line.shift();
      if (!next) return;
      active += 1;
      let freed = false;
      next.release = () => {
        if (freed) return;
        freed = true;
        active -= 1;
        pump();
      };
      next.start(next.release);
    }
  };

  return {
    enqueue(start) {
      const entry: QueueEntry = { start };
      line.push(entry);
      pump();
      return () => {
        if (entry.release) {
          entry.release();
          return;
        }
        const at = line.indexOf(entry);
        if (at >= 0) line.splice(at, 1);
      };
    },
    get active() {
      return active;
    },
    get waiting() {
      return line.length;
    },
  };
}
