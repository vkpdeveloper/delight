// Undo and redo for the person using this editor. Only their own writes
// go on the stacks, so an agent's work is never undone from here; an undo
// that would overwrite someone's newer change stops and says why.

import type {
  Actor,
  Op,
  OperationId,
  Patch,
  ProtocolError,
} from "@delight/protocol";
import { plan } from "./inverse";
import { describeField } from "./records";
import {
  footprintOf,
  observePatch,
  refusalOf,
  type Step,
  type StepKind,
  touchesOf,
  type WriteRecord,
} from "./step";
import type {
  Blocked,
  NextStep,
  UndoHost,
  UndoSnapshot,
  UndoWorld,
  WriteHandle,
} from "./types";

export interface UndoOptions {
  /** Steps kept per stack; the oldest go first. */
  maxSteps?: number;
  /** Writes with the same label and targets this close together join one step. */
  mergeWindowMs?: number;
  /** Tries again this many times when another write got in first. */
  retries?: number;
  /** How long to wait for a write's patch after it was accepted. */
  patchWaitMs?: number;
}

export type UndoResult =
  | { status: "done" }
  | { status: "empty" }
  | { status: "busy" }
  | { status: "stopped"; step: NextStep }
  | { status: "failed"; error: ProtocolError };

type Direction = "undo" | "redo";

const DEFAULTS: Required<UndoOptions> = {
  maxSteps: 100,
  mergeWindowMs: 1000,
  retries: 2,
  patchWaitMs: 500,
};

/** Writes remembered for routing late patches, beyond the stacks. */
const MAX_TRACKED_WRITES = 512;

interface Tracked extends WriteRecord {
  patched: boolean;
  onPatched: Set<() => void>;
}

export class UndoController {
  private readonly options: Required<UndoOptions>;
  private undoStack: Step[] = [];
  private redoStack: Step[] = [];
  private writes = new Map<OperationId, Tracked>();
  private nextId = 1;
  private busy = false;
  /** True while the controller itself is sending, so the host's write hook skips it. */
  private sending = false;
  private stopped: NextStep | undefined;
  private listeners = new Set<() => void>();
  private version = 0;
  private cache: { version: number; snapshot: UndoSnapshot } | undefined;

  constructor(
    private readonly host: UndoHost,
    options: UndoOptions = {},
  ) {
    this.options = { ...DEFAULTS, ...options };
  }

  // ---- React

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** What the toolbar shows; the same object until something changes. */
  getSnapshot = (): UndoSnapshot => {
    if (this.cache?.version === this.version) return this.cache.snapshot;
    const snapshot: UndoSnapshot = {
      undo: this.describeTop("undo"),
      redo: this.describeTop("redo"),
      busy: this.busy,
      stopped: this.stopped,
    };
    this.cache = { version: this.version, snapshot };
    return snapshot;
  };

  private changed(): void {
    this.version += 1;
    for (const listener of this.listeners) listener();
  }

  /** Something in the project changed: the next steps may have too. */
  refresh(): void {
    if (this.undoStack.length > 0 || this.redoStack.length > 0) this.changed();
  }

  // ---- recording the person's writes

  private now(): number {
    return this.host.now?.() ?? Date.now();
  }

  /** Sends a write as the person and records it for undo. */
  write(
    ops: Op[],
    label: string,
    options: { gesture?: string } = {},
  ): WriteHandle {
    const before = this.host.world();
    const handle = this.send(ops, label);
    this.record(handle, ops, label, before, options);
    return handle;
  }

  private send(ops: readonly Op[], label: string): WriteHandle {
    this.sending = true;
    try {
      return this.host.write(ops, label);
    } finally {
      this.sending = false;
    }
  }

  /**
   * Records a write the host already sent. `before` is the project as
   * drawn just before it was sent. Writes from one drag or typing session
   * share a `gesture` and become one step.
   */
  record(
    handle: WriteHandle,
    ops: readonly Op[],
    label: string,
    before: UndoWorld,
    options: { gesture?: string } = {},
  ): void {
    // The controller's own writes (and undo itself) are recorded elsewhere.
    if (this.sending) return;
    const write = this.track(handle, label, before);
    const footprint = footprintOf(ops);
    const top = this.undoStack.at(-1);
    this.redoStack = [];
    this.stopped = undefined;
    if (top && this.joins(top, write, footprint, options.gesture)) {
      top.writes.push(write);
    } else {
      this.undoStack.push({
        id: this.nextId++,
        kind: "write",
        label,
        gesture: options.gesture,
        footprint,
        writes: [write],
      });
      this.trim(this.undoStack);
    }
    this.changed();
  }

  private joins(
    top: Step,
    write: WriteRecord,
    footprint: string,
    gesture: string | undefined,
  ): boolean {
    if (top.kind !== "write") return false;
    if (gesture !== undefined || top.gesture !== undefined) {
      return gesture === top.gesture;
    }
    const last = top.writes.at(-1);
    return (
      last !== undefined &&
      top.label === write.label &&
      top.footprint === footprint &&
      write.at - last.at <= this.options.mergeWindowMs
    );
  }

  private trim(stack: Step[]): void {
    while (stack.length > this.options.maxSteps) stack.shift();
  }

  private track(
    handle: WriteHandle,
    label: string,
    before: UndoWorld,
  ): Tracked {
    const write: Tracked = {
      operationId: handle.operationId,
      label,
      at: this.now(),
      before,
      touches: new Map(),
      status: "pending",
      done: handle.done,
      patched: false,
      onPatched: new Set(),
    };
    this.writes.set(handle.operationId, write);
    while (this.writes.size > MAX_TRACKED_WRITES) {
      const oldest = this.writes.keys().next().value;
      if (oldest === undefined) break;
      this.writes.delete(oldest);
    }
    void handle.done.then(
      (outcome) => {
        write.status = outcome.status === "accepted" ? "accepted" : "failed";
        if (write.status === "failed") this.forget(write);
        this.changed();
      },
      () => {
        write.status = "failed";
        this.forget(write);
        this.changed();
      },
    );
    return write;
  }

  /** Takes a write that didn't save out of its step. */
  private forget(write: WriteRecord): void {
    for (const stack of [this.undoStack, this.redoStack]) {
      for (const step of stack) {
        step.writes = step.writes.filter((item) => item !== write);
      }
      const kept = stack.filter((step) => step.writes.length > 0);
      stack.splice(0, stack.length, ...kept);
    }
  }

  /** Every patch the editor receives; the person's own fill their steps. */
  observePatch(patch: Patch): void {
    const write =
      patch.operationId === undefined
        ? undefined
        : this.writes.get(patch.operationId);
    if (write && observePatch(write, patch)) {
      write.patched = true;
      for (const resolve of write.onPatched) resolve();
      write.onPatched.clear();
    }
    this.refresh();
  }

  /** Hides the note about the last undo or redo that stopped. */
  dismiss(): void {
    if (this.stopped === undefined) return;
    this.stopped = undefined;
    this.changed();
  }

  /** A checkpoint was restored: no step applies to the project any more. */
  reset(): void {
    this.undoStack = [];
    this.redoStack = [];
    this.writes.clear();
    this.stopped = undefined;
    this.changed();
  }

  // ---- undo and redo

  undo(): Promise<UndoResult> {
    return this.walk("undo");
  }

  redo(): Promise<UndoResult> {
    return this.walk("redo");
  }

  private stack(direction: Direction): Step[] {
    return direction === "undo" ? this.undoStack : this.redoStack;
  }

  private async walk(direction: Direction): Promise<UndoResult> {
    if (this.busy) return { status: "busy" };
    this.busy = true;
    this.stopped = undefined;
    this.changed();
    try {
      return await this.run(direction);
    } finally {
      this.busy = false;
      this.changed();
    }
  }

  private async run(direction: Direction): Promise<UndoResult> {
    const stack = this.stack(direction);
    for (;;) {
      const step = stack.at(-1);
      if (!step) return { status: "empty" };
      await this.settled(step);
      if (stack.at(-1) !== step) continue;

      const refusal = refusalOf(step);
      if (refusal !== undefined) {
        stack.pop();
        return this.stop(step, direction, {
          reason: "refused",
          message: refusal,
        });
      }
      const touches = touchesOf(step);
      if (touches.length === 0) {
        stack.pop();
        continue;
      }

      let attempt = 0;
      for (;;) {
        const world = this.host.world();
        const planned = plan(touches, world);
        if (!planned.ok) return this.stop(step, direction, planned.blocked);
        if (planned.ops.length === 0) {
          stack.pop();
          break;
        }
        const handle = this.send(planned.ops, titleOf(direction, step));
        const write = this.track(handle, titleOf(direction, step), world);
        const outcome = await handle.done.catch(
          (error: unknown): { status: "failed"; error: ProtocolError } => ({
            status: "failed",
            error: {
              code: "internal",
              message: error instanceof Error ? error.message : String(error),
            },
          }),
        );
        if (outcome.status === "accepted") {
          this.settle(direction, step, write);
          return { status: "done" };
        }
        const error: ProtocolError =
          outcome.status === "failed"
            ? outcome.error
            : {
                code: "stale_generation",
                message:
                  "An earlier version was restored before the undo was saved, so the undo was dropped.",
              };
        const raced = error.code === "stale_revision";
        if (
          !raced ||
          outcome.status === "dropped" ||
          attempt >= this.options.retries
        ) {
          return { status: "failed", error };
        }
        attempt += 1;
      }
    }
  }

  /** Waits until every write of the step has an answer and its patch. */
  private async settled(step: Step): Promise<void> {
    await Promise.all(
      step.writes.map((write) => write.done.catch(() => undefined)),
    );
    await Promise.all(
      step.writes.map((write) => {
        const tracked = this.writes.get(write.operationId);
        if (!tracked || tracked.patched || tracked.status !== "accepted") {
          return undefined;
        }
        return new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, this.options.patchWaitMs);
          tracked.onPatched.add(() => {
            clearTimeout(timer);
            resolve();
          });
        });
      }),
    );
  }

  private settle(direction: Direction, step: Step, write: WriteRecord): void {
    const from = this.stack(direction);
    const at = from.indexOf(step);
    if (at >= 0) from.splice(at, 1);
    const kind: StepKind = direction === "undo" ? "undo" : "redo";
    const walked: Step = {
      id: this.nextId++,
      kind,
      label: step.label,
      footprint: step.footprint,
      writes: [write],
    };
    const to = direction === "undo" ? this.redoStack : this.undoStack;
    to.push(walked);
    this.trim(to);
  }

  private stop(step: Step, direction: Direction, blocked: Blocked): UndoResult {
    const next = this.next(step, direction, blocked);
    this.stopped = next;
    return { status: "stopped", step: next };
  }

  // ---- describing steps

  private next(step: Step, direction: Direction, blocked?: Blocked): NextStep {
    const by =
      blocked && "by" in blocked && blocked.by !== undefined
        ? this.actorFor(blocked.by)
        : undefined;
    return {
      title: titleOf(direction, step),
      label: step.label,
      author: this.host.me,
      ready: blocked === undefined,
      explanation: blocked
        ? explain(direction, step, blocked, by, this.host.me)
        : undefined,
      blockedBy: by,
    };
  }

  private actorFor(id: string): Actor | undefined {
    if (id === this.host.me.id) return this.host.me;
    return this.host.actor(id);
  }

  private describeTop(direction: Direction): NextStep | undefined {
    const step = this.stack(direction).at(-1);
    if (!step) return undefined;
    if (step.writes.some((write) => write.status === "pending")) {
      return this.next(step, direction);
    }
    const refusal = refusalOf(step);
    if (refusal !== undefined) {
      return this.next(step, direction, {
        reason: "refused",
        message: refusal,
      });
    }
    const planned = plan(touchesOf(step), this.host.world());
    return this.next(step, direction, planned.ok ? undefined : planned.blocked);
  }
}

/** "Undo: Moving Card", or "Undo" when the write had no label. */
export function titleOf(direction: Direction, step: Step): string {
  const verb = direction === "undo" ? "Undo" : "Redo";
  return step.label ? `${verb}: ${step.label}` : verb;
}

/** The sentence the toolbar shows when an undo or redo can't run. */
export function explain(
  direction: Direction,
  step: Step,
  blocked: Blocked,
  by: Actor | undefined,
  me: Actor,
): string {
  const verb = direction === "undo" ? "undo" : "redo";
  const name = step.label ? `“${step.label}”` : "your last change";
  const who =
    by === undefined
      ? "Someone else"
      : by.id === me.id
        ? "You"
        : by.displayName;
  switch (blocked.reason) {
    case "changedLater":
      return `Can't ${verb} ${name}: ${who} changed ${describeField(blocked.field)} on ${blocked.what} after it, so ${verb} stops here and keeps their change.`;
    case "addedInside":
      return `Can't ${verb} ${name}: ${who} added ${blocked.child} inside ${blocked.what} after it, so ${verb} stops here and keeps it.`;
    case "deletedLater":
      return `Can't ${verb} ${name}: ${blocked.what} was deleted after it.`;
    case "restored":
      return `Can't ${verb} ${name}: ${blocked.what} is already back.`;
    case "parentGone":
      return `Can't ${verb} ${name}: what held ${blocked.what} was deleted after it.`;
    case "notLoaded":
      return `Open the page with ${blocked.what} to ${verb} ${name}.`;
    case "unsupported":
      return `Can't ${verb} ${name}: changing ${describeField(blocked.change)} on ${blocked.what} can't be undone here.`;
    case "refused":
      return blocked.message;
  }
}
