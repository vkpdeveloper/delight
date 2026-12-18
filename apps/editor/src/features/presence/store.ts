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
import {
  sequenceAgentWrite,
  WRITE_APPLY_DEADLINE_MS,
  WRITE_REVEAL_DEADLINE_MS,
} from "./sequence";
import type {
  ArrivalGate,
  FrameScheduler,
  PresenceEntry,
  PresenceStore,
} from "./types";

export interface PresenceStoreOptions {
  scheduler?: FrameScheduler;
  /** How long a removed actor's cursor fades before it is dropped. */
  leaveMs?: number;
  /**
   * The longest an agent's patch waits for its cursor. Defaults to 44 ms, so
   * the change is on screen within 80 ms of the patch arriving.
   */
  writeDelayMs?: number;
  /**
   * How long a new layer stays hidden at most while its agent's cursor
   * travels to it. Defaults to `writeDelayMs` when that is given, and to
   * 28 ms otherwise.
   */
  revealDelayMs?: number;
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
   * Runs `apply` for `patch` when its agent's cursor has landed, or 44 ms
   * after this call, whichever is first, so the change shows within 80 ms.
   * Patches without a moving agent cursor apply at once; order is always
   * kept.
   */
  receivePatch(patch: Patch, apply: () => void): void;
  /**
   * Connects the canvas so a write that adds the node an agent's cursor is
   * heading for is laid out at once and shown when the cursor lands. Pass
   * null to disconnect.
   */
  setArrivalGate(gate: ArrivalGate | null): void;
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

/** Longer than any hold the canvas keeps; a release after it does nothing. */
const GATE_FORGET_MS = 1000;

export function createPresenceStore(
  options: PresenceStoreOptions = {},
): PresenceStoreController {
  const scheduler = options.scheduler ?? browserScheduler;
  const leaveMs = options.leaveMs ?? durations.fast;
  const entries = new Map<ActorId, PresenceEntry>();
  const leaveTimers = new Map<ActorId, number>();
  const listeners = new Set<() => void>();
  const writeDelayMs = options.writeDelayMs ?? WRITE_APPLY_DEADLINE_MS;
  const sequencer = sequenceAgentWrite({ scheduler, delayMs: writeDelayMs });
  const revealDelayMs =
    options.revealDelayMs ?? options.writeDelayMs ?? WRITE_REVEAL_DEADLINE_MS;
  // Each hold's release, and the timer that forgets it once the canvas has
  // surely let the hold go by itself (an agent that never lands, say).
  const gateReleases = new Map<
    ActorId,
    Array<{ release: () => void; timer: number }>
  >();
  let gate: ArrivalGate | null = null;
  let snapshot: readonly PresenceEntry[] = [];

  function releaseGate(actorId: ActorId): void {
    const releases = gateReleases.get(actorId);
    if (releases === undefined) {
      return;
    }
    gateReleases.delete(actorId);
    for (const { release, timer } of releases) {
      scheduler.clearTimeout(timer);
      release();
    }
  }

  function forgetGate(actorId: ActorId, release: () => void): void {
    const releases = gateReleases.get(actorId);
    if (releases === undefined) {
      return;
    }
    const left = releases.filter((held) => held.release !== release);
    if (left.length === 0) {
      gateReleases.delete(actorId);
    } else {
      gateReleases.set(actorId, left);
    }
  }

  function releaseAllGates(): void {
    for (const actorId of Array.from(gateReleases.keys())) {
      releaseGate(actorId);
    }
  }

  function landed(actorId: ActorId): void {
    releaseGate(actorId);
    sequencer.landed(actorId);
  }

  /**
   * Applies an agent's write at once, hidden, when it adds the node the
   * agent's cursor is heading for, so the cursor can glide to it. Returns
   * false when the usual hold applies instead.
   */
  function applyThroughGate(patch: Patch, apply: () => void): boolean {
    const actorId = patch.actorId;
    if (gate === null || actorId === undefined) {
      return false;
    }
    const cursor = entries.get(actorId)?.state.cursor;
    if (
      cursor?.kind !== "node" ||
      !sequencer.isTravelling(actorId) ||
      !sequencer.idle() ||
      gate.isDrawn(cursor.artboardId, cursor.nodeId)
    ) {
      return false;
    }
    const release = gate.hold(actorId, revealDelayMs);
    const timer = scheduler.setTimeout(
      () => forgetGate(actorId, release),
      GATE_FORGET_MS,
    );
    const releases = gateReleases.get(actorId);
    if (releases === undefined) {
      gateReleases.set(actorId, [{ release, timer }]);
    } else {
      releases.push({ release, timer });
    }
    apply();
    return true;
  }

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
    landed(actorId);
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
      landed(actorId);
    }
    releaseAllGates();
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
    cursorLanded: landed,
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
      if (!applyThroughGate(patch, apply)) {
        sequencer.patch(patch.actorId, apply);
      }
    },
    setArrivalGate(next) {
      releaseAllGates();
      gate = next;
    },
    dispose() {
      releaseAllGates();
      gate = null;
      for (const actorId of Array.from(leaveTimers.keys())) {
        cancelLeave(actorId);
      }
      sequencer.dispose();
      listeners.clear();
    },
  };
}
