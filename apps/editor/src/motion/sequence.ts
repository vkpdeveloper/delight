import type {
  ActorId,
  CursorTarget,
  Patch,
  PresenceState,
  SubscriptionId,
} from "@delight/protocol";
import { useEffect, useRef } from "react";
import { type MotionClock, systemClock } from "./clock";
import { isAgentMotionOn } from "./reduced-motion";
import { agentTimings } from "./tokens";

/**
 * The timing rule for an agent's write, from the sync contract: the
 * runtime sends the agent's `presenceUpserted` (its cursor on the node it
 * is about to change) and only then the write's `patch`, carrying the
 * same cursor. The editor starts the cursor moving on the presence update
 * and starts the change arriving when the cursor lands or 80 ms after the
 * patch arrived, whichever comes first. So the cursor visibly leads, and
 * the first frame that shows the change is never more than 80 ms late.
 *
 * Patches are released in the order they arrived on each subscription,
 * so a store that applies them on release always sees `seq` in order. A
 * patch with no cursor (a person's own write, for example) is released at
 * once unless an earlier patch on its subscription is still waiting.
 */

/** The parts of a presence update the sequencer reads. */
export type SequencedPresence = Pick<PresenceState, "actor" | "cursor">;

/** The parts of a patch the sequencer reads. */
export type SequencedPatch = Pick<
  Patch,
  "subscriptionId" | "actorId" | "cursor"
>;

export interface AgentWriteSequencerOptions<P extends SequencedPatch> {
  /**
   * Start, or turn, the agent's cursor towards `target`. Call
   * `cursorLanded(actorId)` when it gets there (the `onLand` of
   * `useCursorSpring`).
   */
  moveCursor: (actorId: ActorId, target: CursorTarget) => void;
  /**
   * Start the change arriving: apply the patch, or reveal what it changed
   * with `arrive`, `glide` and `leave`.
   */
  arrive: (patch: P) => void;
  clock?: MotionClock;
  /** Returns false while agent motion is off or reduced. */
  motionOn?: () => boolean;
  /** The longest a change waits for its cursor, 80 ms by default. */
  maxLeadMs?: number;
}

export interface AgentWriteSequencer<P extends SequencedPatch> {
  /** Call for every `presenceUpserted`. */
  presence(state: SequencedPresence): void;
  /** Call for every `patch`, in the order they arrive. */
  patch(patch: P): void;
  /** Call when an agent's cursor lands on its latest target. */
  cursorLanded(actorId: ActorId): void;
  /** Releases every waiting patch now, for example before a resync. */
  flush(): void;
  /**
   * Drops waiting patches, timers and cursor runs without releasing them.
   * The sequencer can be used again afterwards.
   */
  dispose(): void;
}

interface CursorRun {
  target: CursorTarget;
  startedAt: number;
  landed: boolean;
}

interface Waiting<P> {
  patch: P;
  actorId?: ActorId;
  /** The latest moment the change may start. */
  deadline: number;
  timer?: number;
}

/** Whether two cursor targets point at the same place. */
export function isSameCursorTarget(a: CursorTarget, b: CursorTarget): boolean {
  if (a.kind === "node" && b.kind === "node") {
    return a.artboardId === b.artboardId && a.nodeId === b.nodeId;
  }
  if (a.kind === "point" && b.kind === "point") {
    return a.artboardId === b.artboardId && a.x === b.x && a.y === b.y;
  }
  return false;
}

export function createAgentWriteSequencer<P extends SequencedPatch>(
  options: AgentWriteSequencerOptions<P>,
): AgentWriteSequencer<P> {
  const clock = options.clock ?? systemClock;
  const maxLeadMs = options.maxLeadMs ?? agentTimings.maxLeadMs;
  const motionOn = options.motionOn ?? isAgentMotionOn;
  const runs = new Map<ActorId, CursorRun>();
  const queues = new Map<SubscriptionId, Waiting<P>[]>();

  function startCursor(actorId: ActorId, target: CursorTarget): void {
    const run = runs.get(actorId);
    if (run && isSameCursorTarget(run.target, target)) return;
    runs.set(actorId, { target, startedAt: clock.now(), landed: false });
    options.moveCursor(actorId, target);
  }

  function isReady(entry: Waiting<P>, now: number): boolean {
    if (!entry.actorId) return true;
    if (now >= entry.deadline) return true;
    return runs.get(entry.actorId)?.landed ?? true;
  }

  function release(entry: Waiting<P>): void {
    if (entry.timer !== undefined) clock.clearTimer(entry.timer);
    options.arrive(entry.patch);
  }

  function pump(): void {
    const now = clock.now();
    for (const [subscription, queue] of queues) {
      let head = queue[0];
      while (head && isReady(head, now)) {
        queue.shift();
        release(head);
        head = queue[0];
      }
      if (queue.length === 0) queues.delete(subscription);
    }
  }

  function cursorLanded(actorId: ActorId): void {
    const run = runs.get(actorId);
    if (run) run.landed = true;
    pump();
  }

  return {
    presence(state) {
      if (state.actor.kind !== "agent" || !state.cursor) return;
      startCursor(state.actor.id, state.cursor);
      if (!motionOn()) cursorLanded(state.actor.id);
    },
    patch(patch) {
      const now = clock.now();
      const queue = queues.get(patch.subscriptionId) ?? [];
      const { actorId, cursor } = patch;
      const sequenced =
        actorId !== undefined && cursor !== undefined && motionOn();
      if (sequenced) {
        // A patch whose presence update never came starts its own cursor
        // now, so the change still never arrives before its cursor sets off.
        startCursor(actorId, cursor);
      }
      const entry: Waiting<P> = {
        patch,
        actorId: sequenced ? actorId : undefined,
        deadline: now + maxLeadMs,
      };
      if (queue.length === 0 && isReady(entry, now)) {
        release(entry);
        return;
      }
      queue.push(entry);
      queues.set(patch.subscriptionId, queue);
      if (entry.actorId) {
        entry.timer = clock.setTimer(() => {
          entry.timer = undefined;
          pump();
        }, maxLeadMs);
      }
    },
    cursorLanded,
    flush() {
      for (const queue of queues.values()) {
        for (const entry of queue.splice(0)) release(entry);
      }
      queues.clear();
    },
    dispose() {
      for (const queue of queues.values()) {
        for (const entry of queue) {
          if (entry.timer !== undefined) clock.clearTimer(entry.timer);
        }
      }
      queues.clear();
      runs.clear();
    },
  };
}

/**
 * One sequencer for the life of a component. The callbacks may change
 * between renders; the sequencer always calls the latest ones.
 */
export function useAgentWriteSequencer<P extends SequencedPatch>(
  options: AgentWriteSequencerOptions<P>,
): AgentWriteSequencer<P> {
  const latest = useRef(options);
  latest.current = options;
  const sequencer = useRef<AgentWriteSequencer<P> | undefined>(undefined);
  let current = sequencer.current;
  if (!current) {
    current = createAgentWriteSequencer<P>({
      clock: options.clock,
      maxLeadMs: options.maxLeadMs,
      motionOn: () => (latest.current.motionOn ?? isAgentMotionOn)(),
      moveCursor: (actorId, target) =>
        latest.current.moveCursor(actorId, target),
      arrive: (patch) => latest.current.arrive(patch),
    });
    sequencer.current = current;
  }
  useEffect(() => () => sequencer.current?.dispose(), []);
  return current;
}
