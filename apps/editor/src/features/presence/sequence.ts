// The timing rule for an agent's write (cross-cutting requirement 1): the
// runtime sends the agent's `presenceUpserted` before the write's `patch`.
// The cursor starts travelling on the presence update; the change is applied
// when the cursor lands or 80 ms after the patch arrives, whichever comes
// first, so the cursor visibly leads and commit-to-paint stays in budget.
//
// Patches are released strictly in arrival order, across all actors, so a
// held agent write never lets a later patch on the same subscription jump
// ahead of it.

import type { ActorId } from "@delight/protocol";
import type { FrameScheduler } from "./types";

/** The longest a patch waits for its agent's cursor. */
export const WRITE_ARRIVAL_DELAY_MS = 80;

/**
 * Time kept back from the 80 ms for drawing: the canvas writes the change on
 * its next frame and the first frame of the fade-in follows that one. Two
 * 60 Hz frames, with a little room for a late timer.
 */
export const WRITE_PAINT_BUDGET_MS = 36;

/**
 * When the editor applies a held write at the latest, so the first frame that
 * shows it lands within 80 ms of the patch arriving.
 */
export const WRITE_APPLY_DEADLINE_MS =
  WRITE_ARRIVAL_DELAY_MS - WRITE_PAINT_BUDGET_MS;

/**
 * Time kept back for a new layer the canvas lays out hidden: the frame that
 * lets it go, the fade's first frame (still clear) and the frame that shows
 * it. Three 60 Hz frames, with a little room for a late timer.
 */
export const WRITE_REVEAL_BUDGET_MS = 52;

/**
 * When a hidden new layer starts to fade in at the latest, so the first frame
 * that shows it lands within 80 ms of the patch arriving.
 */
export const WRITE_REVEAL_DEADLINE_MS =
  WRITE_ARRIVAL_DELAY_MS - WRITE_REVEAL_BUDGET_MS;

export interface AgentWriteSequencer {
  /** An agent's cursor started moving to a new target. */
  presence(actorId: ActorId): void;
  /** That agent's cursor reached its target. */
  landed(actorId: ActorId): void;
  /** A patch arrived; `apply` runs when the rule allows, exactly once. */
  patch(actorId: ActorId | undefined, apply: () => void): void;
  /** Whether the agent's cursor is still on its way. */
  isTravelling(actorId: ActorId): boolean;
  /** Whether no patch is waiting, so a new one cannot jump ahead of any. */
  idle(): boolean;
  /** Applies everything still held, in order, and stops all timers. */
  flush(): void;
  dispose(): void;
}

export interface SequenceAgentWriteOptions {
  scheduler: Pick<FrameScheduler, "setTimeout" | "clearTimeout">;
  delayMs?: number;
}

interface HeldPatch {
  actorId: ActorId | undefined;
  apply: () => void;
  ready: boolean;
  timer: number | null;
}

export function sequenceAgentWrite(
  options: SequenceAgentWriteOptions,
): AgentWriteSequencer {
  const { scheduler } = options;
  const delayMs = options.delayMs ?? WRITE_ARRIVAL_DELAY_MS;
  const travelling = new Set<ActorId>();
  const queue: HeldPatch[] = [];
  let draining = false;

  function release(item: HeldPatch): void {
    item.ready = true;
    if (item.timer !== null) {
      scheduler.clearTimeout(item.timer);
      item.timer = null;
    }
  }

  function drain(): void {
    if (draining) {
      return;
    }
    draining = true;
    try {
      while (queue.length > 0 && queue[0].ready) {
        const item = queue.shift();
        item?.apply();
      }
    } finally {
      draining = false;
    }
  }

  return {
    presence(actorId) {
      travelling.add(actorId);
    },
    landed(actorId) {
      travelling.delete(actorId);
      for (const item of queue) {
        if (item.actorId === actorId) {
          release(item);
        }
      }
      drain();
    },
    patch(actorId, apply) {
      const item: HeldPatch = { actorId, apply, ready: true, timer: null };
      if (actorId !== undefined && travelling.has(actorId)) {
        item.ready = false;
        item.timer = scheduler.setTimeout(() => {
          item.timer = null;
          item.ready = true;
          drain();
        }, delayMs);
      }
      queue.push(item);
      drain();
    },
    isTravelling(actorId) {
      return travelling.has(actorId);
    },
    idle() {
      return queue.length === 0;
    },
    flush() {
      for (const item of queue) {
        release(item);
      }
      drain();
    },
    dispose() {
      for (const item of queue) {
        if (item.timer !== null) {
          scheduler.clearTimeout(item.timer);
        }
      }
      queue.length = 0;
      travelling.clear();
    },
  };
}
