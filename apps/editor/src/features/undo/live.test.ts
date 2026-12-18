import type { Actor, Op, Patch, WriteResult } from "@delight/protocol";
import { describe, expect, test } from "vitest";
import { UndoController } from "./controller";
import { color, FakeProject, flush, maya, patchNode } from "./fixtures";
import {
  connectUndo,
  sessionHost,
  type UndoSentWrite,
  type UndoSession,
  UNKNOWN_PERSON,
} from "./live";
import type { WriteHandle } from "./types";

/** A stand-in for the live session: every panel write goes through it. */
class FakeSession implements UndoSession {
  readonly project = new FakeProject();
  readonly state: { actor?: Actor } = { actor: maya };
  readonly sent: { ops: readonly Op[]; label: string }[] = [];
  private writeListeners = new Set<(write: UndoSentWrite) => void>();
  private eventListeners = new Set<
    (event: { type: string; patch?: Patch }) => void
  >();

  readonly actors = {
    get: (id: string) => (id === maya.id ? maya : undefined),
  };
  readonly client = {
    onEvent: (listener: (event: { type: string; patch?: Patch }) => void) => {
      this.eventListeners.add(listener);
      return () => {
        this.eventListeners.delete(listener);
      };
    },
  };

  view() {
    return this.project.world;
  }

  onWrite(listener: (write: UndoSentWrite) => void): () => void {
    this.writeListeners.add(listener);
    return () => {
      this.writeListeners.delete(listener);
    };
  }

  write(ops: readonly Op[], label: string): WriteHandle {
    const before = this.view();
    const operationId = this.project.nextOperationId();
    const patch = this.project.apply(ops, maya, operationId);
    const handle: WriteHandle = {
      operationId,
      done: new Promise((resolve) =>
        setTimeout(() =>
          resolve({
            status: "accepted",
            result: { operationId } as unknown as WriteResult,
          }),
        ),
      ),
    };
    this.sent.push({ ops, label });
    for (const listener of [...this.writeListeners]) {
      listener({ handle, ops, label, before });
    }
    queueMicrotask(() => this.emit({ type: "patch", patch }));
    return handle;
  }

  emit(event: { type: string; patch?: Patch }): void {
    for (const listener of [...this.eventListeners]) listener(event);
  }
}

function connected() {
  const session = new FakeSession();
  const controller = new UndoController(sessionHost(session), {
    patchWaitMs: 0,
  });
  const stop = connectUndo(controller, session);
  return { session, controller, stop };
}

describe("undo over the live session", () => {
  test("a panel's write through the session becomes the next undo", async () => {
    const { session, controller } = connected();
    session.write(
      [patchNode("n_card", { set: { fill: color("#222222") } })],
      "Changing fill",
    );
    await flush();

    const next = controller.getSnapshot().undo;
    expect(next?.title).toBe("Undo: Changing fill");
    expect(next?.author).toEqual(maya);
  });

  test("undo's own write is not recorded as a new step", async () => {
    const { session, controller } = connected();
    session.write(
      [patchNode("n_card", { set: { fill: color("#222222") } })],
      "Changing fill",
    );
    await flush();

    expect(await controller.undo()).toEqual({ status: "done" });
    await flush();

    expect(session.project.node("n_card")?.props.fill).toEqual(
      color("#111111"),
    );
    expect(session.sent).toHaveLength(2);
    const snapshot = controller.getSnapshot();
    expect(snapshot.undo).toBeUndefined();
    expect(snapshot.redo?.title).toBe("Redo: Changing fill");
  });

  test("a restored checkpoint clears undo", async () => {
    const { session, controller } = connected();
    session.write([patchNode("n_card", { name: "Plan" })], "Renaming Card");
    await flush();
    expect(controller.getSnapshot().undo).toBeDefined();

    session.emit({ type: "generationChanged" });

    expect(controller.getSnapshot().undo).toBeUndefined();
  });

  test("stopping stops recording", async () => {
    const { session, controller, stop } = connected();
    stop();
    session.write([patchNode("n_card", { name: "Plan" })], "Renaming Card");
    await flush();
    expect(controller.getSnapshot().undo).toBeUndefined();
  });

  test("before the runtime names the person, undo writes as you", () => {
    const session = new FakeSession();
    session.state.actor = undefined;
    const host = sessionHost(session);
    expect(host.me).toEqual(UNKNOWN_PERSON);
    session.state.actor = maya;
    expect(host.me).toEqual(maya);
  });
});
