// The presence store: who is here, where their cursor is and what they are
// doing, fed by the sync client's server messages (W2-02 wires it). It also
// holds an agent's patch until its cursor lands (see `sequence.ts`).

import type {
  ActorId,
  CursorTarget,
  Patch,
  PresenceState,
  ServerMessage,
} from "@delight/protocol";
import { durations } from "./motion";
import { browserScheduler } from "./scheduler";
import { sequenceAgentWrite } from "./sequence";
import type { FrameScheduler, PresenceEntry, PresenceStore } from "./types";

export interface PresenceStoreOptions {
  scheduler?: FrameScheduler;
  /** How long a removed actor's cursor fades before it is dropped. */
  leaveMs?: number;
  /** The longest an agent's patch waits for its cursor. */
  writeDelayMs?: number;
}

export interface PresenceStoreController extends PresenceStore {
  get(actorId: ActorId): PresenceEntry | undefined;
  upsert(state: PresenceState): void;
  remove(actorId: ActorId): void;
  /** Replaces everything, as a presence snapshot does. */
  reset(states: readonly PresenceState[]): void;
  /**
   * Applies `presenceUpserted`, `presenceRemoved` and a presence snapshot in
   * `subscribed`. Returns whether the message was about presence.
   */
  applyServerMessage(message: ServerMessage): boolean;
  /**
   * Runs `apply` for `patch` when its agent's cursor has landed, or 80 ms
   * after this call, whichever is first. Patches without a moving agent
   * cursor apply at once; order is always kept.
   */
  receivePatch(patch: Patch, apply: () => void): void;
  dispose(): void;
}

/** Whether two cursor targets point at the same place. */
export function sameCursorTarget(
  a: CursorTarget | undefined,
  b: CursorTarget | undefined,
): boolean {
  if (a === undefined || b === undefined) {
    return a === b;
  }
  if (a.kind === "node" && b.kind === "node") {
    return a.artboardId === b.artboardId && a.nodeId === b.nodeId;
  }
  if (a.kind === "point" && b.kind === "point") {
    return a.artboardId === b.artboardId && a.x === b.x && a.y === b.y;
  }
  return false;
}

export function createPresenceStore(
  options: PresenceStoreOptions = {},
): PresenceStoreController {
  const scheduler = options.scheduler ?? browserScheduler;
  const leaveMs = options.leaveMs ?? durations.fast;
  const entries = new Map<ActorId, PresenceEntry>();
  const leaveTimers = new Map<ActorId, number>();
  const listeners = new Set<() => void>();
  const sequencer = sequenceAgentWrite({
    scheduler,
    delayMs: options.writeDelayMs,
  });
  let snapshot: readonly PresenceEntry[] = [];

  function emit(): void {
    snapshot = Array.from(entries.values());
    for (const listener of Array.from(listeners)) {
      listener();
    }
  }

  function cancelLeave(actorId: ActorId): void {
    const timer = leaveTimers.get(actorId);
    if (timer !== undefined) {
      scheduler.clearTimeout(timer);
      leaveTimers.delete(actorId);
    }
  }

  function upsert(state: PresenceState): void {
    const actorId = state.actor.id;
    cancelLeave(actorId);
    const previous = entries.get(actorId);
    const moved =
      state.actor.kind === "agent" &&
      state.cursor !== undefined &&
      (previous === undefined ||
        previous.leaving ||
        !sameCursorTarget(previous.state.cursor, state.cursor));
    entries.set(actorId, { state, leaving: false });
    if (moved) {
      sequencer.presence(actorId);
    }
    emit();
  }

  function remove(actorId: ActorId): void {
    const previous = entries.get(actorId);
    if (previous === undefined || previous.leaving) {
      return;
    }
    // A cursor that is going away will not land; let its writes through.
    sequencer.landed(actorId);
    if (leaveMs <= 0) {
      entries.delete(actorId);
      emit();
      return;
    }
    entries.set(actorId, { state: previous.state, leaving: true });
    leaveTimers.set(
      actorId,
      scheduler.setTimeout(() => {
        leaveTimers.delete(actorId);
        const current = entries.get(actorId);
        if (current?.leaving) {
          entries.delete(actorId);
          emit();
        }
      }, leaveMs),
    );
    emit();
  }

  function reset(states: readonly PresenceState[]): void {
    for (const actorId of Array.from(leaveTimers.keys())) {
      cancelLeave(actorId);
    }
    for (const actorId of entries.keys()) {
      sequencer.landed(actorId);
    }
    entries.clear();
    for (const state of states) {
      entries.set(state.actor.id, { state, leaving: false });
    }
    emit();
  }

  return {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    getEntries: () => snapshot,
    get: (actorId) => entries.get(actorId),
    cursorLanded(actorId) {
      sequencer.landed(actorId);
    },
    upsert,
    remove,
    reset,
    applyServerMessage(message) {
      switch (message.type) {
        case "presenceUpserted":
          upsert(message.state);
          return true;
        case "presenceRemoved":
          remove(message.actorId);
          return true;
        case "subscribed":
          if (message.snapshot.kind === "presence") {
            reset(message.snapshot.presence);
            return true;
          }
          return false;
        default:
          return false;
      }
    },
    receivePatch(patch, apply) {
      sequencer.patch(patch.actorId, apply);
    },
    dispose() {
      for (const actorId of Array.from(leaveTimers.keys())) {
        cancelLeave(actorId);
      }
      sequencer.dispose();
      listeners.clear();
    },
  };
}
