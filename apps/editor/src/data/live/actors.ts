// Everyone the editor has seen in this project: this person, whoever is
// present now, and whoever was present before. Edits name their author by
// id long after the author has gone, so actors are remembered per project.

import type { Actor, ActorId } from "@delight/protocol";

const STORAGE_PREFIX = "delight.actors.";
const MAX_REMEMBERED = 200;

export class ActorDirectory {
  private actors = new Map<ActorId, Actor>();
  private listeners = new Set<() => void>();
  private version = 0;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly projectId: string) {
    this.restore();
  }

  get(id: ActorId): Actor | undefined {
    return this.actors.get(id);
  }

  /** Every known actor, for panels that take a map. */
  all(): ReadonlyMap<ActorId, Actor> {
    return this.actors;
  }

  /** Bumps whenever an actor is added or changes. */
  getVersion = (): number => this.version;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  remember(actor: Actor): void {
    const known = this.actors.get(actor.id);
    if (known && sameActor(known, actor)) return;
    this.actors.delete(actor.id);
    this.actors.set(actor.id, actor);
    while (this.actors.size > MAX_REMEMBERED) {
      const oldest = this.actors.keys().next().value;
      if (oldest === undefined) break;
      this.actors.delete(oldest);
    }
    this.version += 1;
    for (const listener of [...this.listeners]) listener();
    this.scheduleSave();
  }

  private storageKey(): string {
    return `${STORAGE_PREFIX}${this.projectId}`;
  }

  private restore(): void {
    try {
      const raw = globalThis.localStorage?.getItem(this.storageKey());
      if (!raw) return;
      const list = JSON.parse(raw) as unknown;
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (isActor(item)) this.actors.set(item.id, item);
      }
    } catch {
      // A broken entry only costs names; start fresh.
    }
  }

  private scheduleSave(): void {
    if (this.saveTimer !== null) return;
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      try {
        globalThis.localStorage?.setItem(
          this.storageKey(),
          JSON.stringify([...this.actors.values()]),
        );
      } catch {
        // Storage full or blocked: names last for this tab only.
      }
    }, 500);
  }
}

function sameActor(a: Actor, b: Actor): boolean {
  return (
    a.displayName === b.displayName &&
    a.color === b.color &&
    a.kind === b.kind &&
    a.agent?.model === b.agent?.model &&
    a.agent?.reasoningEffort === b.agent?.reasoningEffort &&
    a.agent?.clientKind === b.agent?.clientKind
  );
}

function isActor(value: unknown): value is Actor {
  if (typeof value !== "object" || value === null) return false;
  const item = value as Record<string, unknown>;
  return (
    typeof item.id === "string" &&
    typeof item.displayName === "string" &&
    typeof item.color === "string" &&
    (item.kind === "person" || item.kind === "agent" || item.kind === "system")
  );
}
