// Where removed layers and artboards used to be. A design link to a layer
// that was deleted opens its nearest surviving parent; the runtime only
// knows the artboard by then, so the editor remembers each removed layer's
// parent itself, per project.

import type { ArtboardId, NodeId, PageId } from "@delight/protocol";

export type Tombstone =
  | {
      kind: "node";
      name: string;
      artboardId: ArtboardId;
      parentId?: NodeId;
    }
  | { kind: "artboard"; name: string; pageId: PageId };

const STORAGE_PREFIX = "delight.removed.";
const MAX_TOMBSTONES = 500;

export class Tombstones {
  private entries = new Map<string, Tombstone>();
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly projectId: string) {
    this.restore();
  }

  get(id: string): Tombstone | undefined {
    return this.entries.get(id);
  }

  record(id: string, tombstone: Tombstone): void {
    this.entries.delete(id);
    this.entries.set(id, tombstone);
    while (this.entries.size > MAX_TOMBSTONES) {
      const oldest = this.entries.keys().next().value;
      if (oldest === undefined) break;
      this.entries.delete(oldest);
    }
    this.scheduleSave();
  }

  /** Something came back (an undo, a restored checkpoint). */
  forget(id: string): void {
    if (this.entries.delete(id)) this.scheduleSave();
  }

  /** Writes now rather than on the timer, before the tab goes away. */
  flush(): void {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.save();
  }

  private key(): string {
    return `${STORAGE_PREFIX}${this.projectId}`;
  }

  private restore(): void {
    try {
      const raw = globalThis.localStorage?.getItem(this.key());
      if (!raw) return;
      const list = JSON.parse(raw) as unknown;
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (!Array.isArray(item) || typeof item[0] !== "string") continue;
        const value = item[1] as Tombstone | undefined;
        if (value && (value.kind === "node" || value.kind === "artboard")) {
          this.entries.set(item[0], value);
        }
      }
    } catch {
      // Lose the memory rather than the editor.
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer !== null) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      this.save();
    }, 300);
  }

  private save(): void {
    try {
      globalThis.localStorage?.setItem(
        this.key(),
        JSON.stringify([...this.entries]),
      );
    } catch {
      // Storage is full or blocked; links fall back to the artboard.
    }
  }
}
