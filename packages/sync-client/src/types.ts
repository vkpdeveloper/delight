// Public types of the sync client that are not part of its state.

import type {
  ActorId,
  ArtboardId,
  CheckpointId,
  Expectations,
  Generation,
  OperationId,
  OpSchema,
  Patch,
  PresenceState,
  PresenceUpdateSchema,
  ProjectId,
  ProtocolError,
  ResyncReason,
  Snapshot,
  Subscription,
  WriteResult,
} from "@delight/protocol";
import type { z } from "zod";
import type { BackoffOptions } from "./backoff";
import type { SyncSocketFactory } from "./socket";
import type { ConnectionStatus, Draft, FieldConflict } from "./state";

/** An op as callers may write it; defaults are filled in. */
export type OpInput = z.input<typeof OpSchema>;

/** A presence update as callers may write it; defaults are filled in. */
export type PresenceUpdateInput = z.input<typeof PresenceUpdateSchema>;

/** Something to watch, without the project ID the client already knows. */
export type SubscriptionSpec =
  | { kind: "outline" }
  | { kind: "library" }
  | { kind: "presence" }
  | { kind: "issues"; artboardId?: ArtboardId }
  | { kind: "artboard"; artboardId: ArtboardId };

/** A write as the editor asks for it. */
export interface WriteInput {
  ops: readonly OpInput[];
  /** What the person is doing, in a few words. */
  label?: string;
  /**
   * Revisions to send instead of the ones the client knows. The client
   * fills in everything left out from its current state.
   */
  expect?: Partial<Expectations>;
  dryRun?: boolean;
  /** Reuses an operation ID; one is generated when absent. */
  operationId?: OperationId;
}

/** How a write ended. The promise never rejects. */
export type WriteOutcome =
  | { status: "accepted"; result: WriteResult }
  | { status: "failed"; error: ProtocolError }
  /**
   * `generationChanged`: a checkpoint was restored before the write was
   * accepted. `discarded`: the person accepted the other actor's value.
   */
  | { status: "dropped"; reason: "generationChanged" | "discarded" };

/** A write in flight. */
export interface WriteHandle {
  operationId: OperationId;
  done: Promise<WriteOutcome>;
}

/** What closing the tab now would lose. */
export interface UnsavedInput {
  /** Writes the runtime has not acknowledged. */
  writes: number;
  /** Drafts not yet saved. */
  drafts: number;
  hasUnsavedInput: boolean;
}

/** Why the client asked for a fresh snapshot. */
export type ResyncCause = ResyncReason | "gap" | "rebase";

/**
 * Something that happened, delivered in the order the runtime sent it: an
 * agent's `presenceUpserted` arrives before the `patch` of its write.
 */
export type SyncEvent =
  | { type: "status"; status: ConnectionStatus }
  | {
      type: "snapshot";
      key: string;
      subscription: Subscription;
      snapshot: Snapshot;
    }
  | { type: "patch"; key: string; subscription: Subscription; patch: Patch }
  | { type: "presenceUpserted"; state: PresenceState }
  | { type: "presenceRemoved"; actorId: ActorId }
  | { type: "resync"; key: string; cause: ResyncCause }
  | {
      type: "generationChanged";
      generation: Generation;
      checkpointId?: CheckpointId;
      actorId: ActorId;
      /** Writes dropped because they were made against the old generation. */
      dropped: OperationId[];
    }
  | { type: "writeAccepted"; operationId: OperationId; result: WriteResult }
  | { type: "writeFailed"; operationId: OperationId; error: ProtocolError }
  | { type: "conflict"; conflicts: FieldConflict[] }
  | { type: "draftConflict"; draft: Draft }
  | { type: "error"; error: ProtocolError; requestId?: string }
  | { type: "invalidMessage"; data: string; reason: string };

/** Options for a SyncClient. */
export interface SyncClientOptions {
  /** The runtime's WebSocket URL, such as `wss://host/ws`. */
  url: string;
  projectId: ProjectId;
  /** Identifies this tab across reconnects; generated when absent. */
  clientId?: string;
  /** Defaults to the global WebSocket. */
  socketFactory?: SyncSocketFactory;
  backoff?: Partial<BackoffOptions>;
  /** Random numbers in [0, 1) for reconnect jitter. */
  random?: () => number;
  /** Milliseconds between pings while connected; 0 turns pings off. */
  pingIntervalMs?: number;
  /** Milliseconds to wait for a pong before treating the socket as dead. */
  pongTimeoutMs?: number;
  /**
   * Milliseconds to wait for patches to catch up after a stale write
   * before asking for fresh snapshots.
   */
  rebaseWaitMs?: number;
  /** Stale retries of one write before it fails. */
  maxRebaseAttempts?: number;
  /** Follow `document.visibilityState` when a document exists. */
  trackVisibility?: boolean;
  /** Clock for ping timestamps. */
  now?: () => number;
}
