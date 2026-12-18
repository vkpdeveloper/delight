// Covers read for the projects home, kept per file and revision. A card
// asks again only when its project changed, and keeps showing the drawing it
// has until the new one is in.

import type { CoverData, StartApi } from "./types";

/** How many covers stay in memory; older ones are read again if needed. */
export const COVER_CACHE_LIMIT = 120;

export interface CoverCache {
  /** The cover at this revision, if it has been read. */
  get(fileName: string, revision: string): CoverData | undefined;
  /** Reads the cover at this revision once, however many cards ask. */
  load(fileName: string, revision: string): Promise<CoverData>;
}

/** A cover key; a file without a revision is read once per session. */
export function coverKey(fileName: string, revision: string): string {
  return `${fileName}@${revision}`;
}

export function createCoverCache(
  read: NonNullable<StartApi["cover"]>,
  limit = COVER_CACHE_LIMIT,
): CoverCache {
  const done = new Map<string, CoverData>();
  const pending = new Map<string, Promise<CoverData>>();

  const keep = (fileName: string, key: string, data: CoverData) => {
    // A newer revision replaces the older ones of the same file.
    for (const old of done.keys()) {
      if (old !== key && old.startsWith(`${fileName}@`)) done.delete(old);
    }
    done.delete(key);
    done.set(key, data);
    while (done.size > limit) {
      const oldest = done.keys().next().value;
      if (oldest === undefined) break;
      done.delete(oldest);
    }
  };

  return {
    get(fileName, revision) {
      return done.get(coverKey(fileName, revision));
    },
    load(fileName, revision) {
      const key = coverKey(fileName, revision);
      const ready = done.get(key);
      if (ready !== undefined) return Promise.resolve(ready);
      const waiting = pending.get(key);
      if (waiting !== undefined) return waiting;
      const promise = read(fileName).then(
        (data) => {
          pending.delete(key);
          keep(fileName, key, data);
          return data;
        },
        (error: unknown) => {
          pending.delete(key);
          throw error;
        },
      );
      pending.set(key, promise);
      return promise;
    },
  };
}
