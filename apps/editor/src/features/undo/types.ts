// The undo feature's view of the editor. The host (the live session after
// W2-02) gives it the project as drawn, sends writes as the person, and
// forwards every patch so the feature can see what each write changed.

import type {
  Actor,
  ActorId,
  Artboard,
  ArtboardId,
  Node,
  NodeId,
  Op,
  OperationId,
  Page,
  Patch,
  ProtocolError,
  WriteResult,
} from "@delight/protocol";

/**
 * The project as the editor shows it at one moment. Maps are never
 * changed in place, so holding one keeps that moment.
 */
export interface UndoWorld {
  pages: readonly Page[];
  artboards: ReadonlyMap<ArtboardId, Artboard>;
  /** Nodes of the artboards the editor has loaded, per artboard. */
  nodes: ReadonlyMap<ArtboardId, ReadonlyMap<NodeId, Node>>;
}

/** How a write ended, as the sync client reports it. */
export type WriteOutcome =
  | { status: "accepted"; result: WriteResult }
  | { status: "failed"; error: ProtocolError }
  | { status: "dropped"; reason: string };

/** A write in flight. */
export interface WriteHandle {
  operationId: OperationId;
  done: Promise<WriteOutcome>;
}

/** What the undo feature needs from the editor. */
export interface UndoHost {
  /** The person using this editor. */
  me: Actor;
  /** The project as drawn right now, pending writes included. */
  world(): UndoWorld;
  /** Sends a write as the person. */
  write(ops: readonly Op[], label: string): WriteHandle;
  /** Looks up any actor who wrote in the project, for naming them. */
  actor(id: ActorId): Actor | undefined;
  /** Milliseconds; `Date.now` by default. */
  now?: () => number;
}

/** Something that is a page, an artboard or a layer, by kind and ID. */
export type EntityKey =
  | `page:${string}`
  | `artboard:${string}`
  | `node:${string}`;

export type EntityRecord =
  | { kind: "page"; value: Page }
  | { kind: "artboard"; value: Artboard }
  | { kind: "node"; value: Node };

/** One thing a step changed: how it was before and after the step. */
export interface Touch {
  key: EntityKey;
  /** Absent when the step created it. */
  before?: EntityRecord;
  /** Absent when the step deleted it. */
  after?: EntityRecord;
}

/** Why an undo or redo can't run right now. */
export type Blocked =
  | {
      reason: "changedLater";
      what: string;
      field: string;
      by?: ActorId;
    }
  | { reason: "deletedLater"; what: string }
  | { reason: "restored"; what: string }
  | { reason: "parentGone"; what: string }
  | { reason: "addedInside"; what: string; child: string; by?: ActorId }
  | { reason: "notLoaded"; what: string }
  | { reason: "unsupported"; what: string; change: string }
  | { reason: "refused"; message: string };

/** What the next undo or redo would do, for the toolbar. */
export interface NextStep {
  /** "Undo: Moving Card", or "Undo" for a write without a label. */
  title: string;
  /** The write's own label, without "Undo: " or "Redo: ". */
  label?: string;
  /** Whose edit it is: always the person, since undo only takes theirs. */
  author: Actor;
  /** Whether it can run now; `explanation` says why not. */
  ready: boolean;
  explanation?: string;
  /** Who made the conflicting change, when someone did. */
  blockedBy?: Actor;
}

export interface UndoSnapshot {
  undo?: NextStep;
  redo?: NextStep;
  /** True while an undo or redo is being saved. */
  busy: boolean;
  /** The last undo or redo that stopped, until the next one runs. */
  stopped?: NextStep;
}

export type { Patch };
