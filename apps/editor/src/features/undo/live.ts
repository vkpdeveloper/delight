// Connecting undo to the live session (W2-02). The session is described by
// the few members undo uses, so tests can stand in for it.

import type { Actor, ActorId, Op, Patch } from "@delight/protocol";
import type { UndoController } from "./controller";
import type { UndoHost, UndoWorld, WriteHandle } from "./types";

/** A write the session sent for this person, with the project before it. */
export interface UndoSentWrite {
  handle: WriteHandle;
  ops: readonly Op[];
  label: string;
  before: UndoWorld;
}

/** The parts of the live session undo needs. */
export interface UndoSession {
  /** The project as drawn: committed state plus pending writes. */
  view(): UndoWorld;
  write(ops: readonly Op[], label: string): WriteHandle;
  /** Calls `listener` for every write the editor sends. */
  onWrite(listener: (write: UndoSentWrite) => void): () => void;
  readonly state: { readonly actor?: Actor | undefined };
  actors: { get(id: ActorId): Actor | undefined };
  client: {
    onEvent(
      listener: (event: { type: string; patch?: Patch }) => void,
    ): () => void;
  };
}

/** Who "you" are before the runtime's hello names you. */
export const UNKNOWN_PERSON: Actor = {
  id: "act_you000000000" as ActorId,
  kind: "person",
  displayName: "You",
  color: "#5452d1",
};

/** An undo host over the live session, writing as the session's person. */
export function sessionHost(session: UndoSession): UndoHost {
  return {
    get me() {
      return session.state.actor ?? UNKNOWN_PERSON;
    },
    world: () => session.view(),
    write: (ops, label) => session.write(ops, label),
    actor: (id) => session.actors.get(id),
  };
}

/**
 * Records every write the editor sends, feeds the session's patches to the
 * controller and clears undo when a checkpoint is restored. Returns the
 * function that stops it.
 */
export function connectUndo(
  controller: UndoController,
  session: UndoSession,
): () => void {
  const stopWrites = session.onWrite((sent) => {
    controller.record(sent.handle, sent.ops, sent.label, sent.before);
  });
  const stopEvents = session.client.onEvent((event) => {
    if (event.type === "patch" && event.patch) {
      controller.observePatch(event.patch);
    } else if (event.type === "generationChanged") {
      controller.reset();
    }
  });
  return () => {
    stopWrites();
    stopEvents();
  };
}
