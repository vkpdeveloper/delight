// The state the sync client keeps, as immutable values for React's
// useSyncExternalStore. Every change replaces the top-level object and only
// the collections it touched, so unchanged parts keep their identity.

import type {
  Actor,
  ActorId,
  Artboard,
  ArtboardId,
  Asset,
  AssetId,
  CollectionId,
  ComponentDefinition,
  ComponentId,
  ExceptionId,
  Generation,
  Issue,
  IssueId,
  Node,
  NodeId,
  OperationId,
  Page,
  PageId,
  Policy,
  PolicyException,
  PresenceState,
  Project,
  PropValue,
  ProtocolError,
  Revision,
  Subscription,
  SubscriptionId,
  SyncLimits,
  Variable,
  VariableCollection,
  VariableId,
  WriteRequest,
} from "@delight/protocol";

/** Where the connection to the runtime stands. */
export type ConnectionStatus =
  "idle" | "connecting" | "connected" | "reconnecting" | "closed";

/** Where one subscription stands. */
export type SubscriptionStatus =
  /** Asked for, or waiting for the connection to ask. */
  | "subscribing"
  /** Has a snapshot and applies patches in order. */
  | "live"
  /** Asked for a fresh snapshot after a gap or a resync notice. */
  | "resyncing"
  /** Released while the tab is hidden; asked for again when it shows. */
  | "suspended"
  /** The runtime refused it. */
  | "failed";

/** One thing the client watches. */
export interface SubscriptionState {
  /** Stable key, such as `outline` or `artboard:ab_…`. */
  key: string;
  subscription: Subscription;
  status: SubscriptionStatus;
  /** The runtime's ID for it, while the runtime knows it. */
  subscriptionId?: SubscriptionId;
  /** The last applied sequence number. */
  seq: number;
  /** The scope's revision after the last snapshot or patch. */
  revision?: Revision;
  error?: ProtocolError;
}

/** The project library, keyed by ID. */
export interface LibraryState {
  revision: Revision;
  collections: ReadonlyMap<CollectionId, VariableCollection>;
  variables: ReadonlyMap<VariableId, Variable>;
  components: ReadonlyMap<ComponentId, ComponentDefinition>;
  assets: ReadonlyMap<AssetId, Asset>;
}

/**
 * A node field the editor edits: `name`, `visible`, `locked`, or a property
 * key such as `gap` or `md:gap`.
 */
export type NodeField = string;

/** A field's value. `undefined` means unset. */
export type FieldValue = PropValue | string | boolean | undefined;

/** Plain node fields that are not properties. */
export const NODE_FIELDS: readonly NodeField[] = ["name", "visible", "locked"];

/** Where one of this person's writes stands. */
export type WriteStatus =
  /** Waiting for a connection; kept and resent with the same operation ID. */
  | "queued"
  /** Sent and waiting for `writeAccepted`. */
  | "sent"
  /** Refused as stale; waiting to retry against the new revision. */
  | "rebasing"
  /** Another actor changed the same field; waiting for reapply or accept. */
  | "conflict";

/** An unacknowledged write. Until it is accepted it counts as unsaved. */
export interface PendingWrite {
  operationId: OperationId;
  status: WriteStatus;
  label?: string;
  /** The request as last sent, once it has been sent. */
  request?: WriteRequest;
  /** The draft this write saves, if any. */
  draftKey?: string;
}

/** A field another actor changed while this person's edit was in flight. */
export interface FieldConflict {
  operationId: OperationId;
  artboardId: ArtboardId;
  nodeId: NodeId;
  field: NodeField;
  /** What this person set. */
  local: FieldValue;
  /** What is committed now. */
  remote: FieldValue;
  remoteActorId?: ActorId;
}

/** What happened to a draft's field on the runtime while it was edited. */
export interface RemoteValue {
  value: FieldValue;
  actorId?: ActorId;
  /** True when the node itself was deleted. */
  removed: boolean;
}

/** A field this person is editing that is not saved yet. */
export interface Draft {
  key: string;
  artboardId: ArtboardId;
  nodeId: NodeId;
  field: NodeField;
  /** What the person typed. */
  value: FieldValue;
  /** The committed value when editing began. */
  base: FieldValue;
  status: "editing" | "saving" | "conflict";
  /** The write that saves it, while saving. */
  operationId?: OperationId;
  /** Set when another actor changed the field meanwhile. */
  remote?: RemoteValue;
}

/** Everything the client knows. Replaced, never mutated. */
export interface SyncState {
  status: ConnectionStatus;
  /** This tab's actor, from `welcome`. */
  actor?: Actor;
  sessionId?: string;
  limits?: SyncLimits;
  generation?: Generation;
  project?: Project;
  pages: ReadonlyMap<PageId, Page>;
  artboards: ReadonlyMap<ArtboardId, Artboard>;
  /** Nodes of artboards watched in detail, per artboard. */
  nodes: ReadonlyMap<ArtboardId, ReadonlyMap<NodeId, Node>>;
  library?: LibraryState;
  policy?: Policy;
  presence: ReadonlyMap<ActorId, PresenceState>;
  issues: ReadonlyMap<IssueId, Issue>;
  /** Recorded rule exceptions, from the library subscription. */
  exceptions: ReadonlyMap<ExceptionId, PolicyException>;
  subscriptions: ReadonlyMap<string, SubscriptionState>;
  /** Unacknowledged writes, oldest first. */
  pendingWrites: readonly PendingWrite[];
  conflicts: readonly FieldConflict[];
  drafts: ReadonlyMap<string, Draft>;
  /** True while shared edits cannot be sent; they are kept until then. */
  mutationsPaused: boolean;
  /** True when closing now would lose this person's input. */
  hasUnsavedInput: boolean;
  /** Whether the tab is shown. */
  visible: boolean;
  /** Why the client stopped, when it stopped for good. */
  fatalError?: ProtocolError;
}

export function initialState(): SyncState {
  return {
    status: "idle",
    pages: new Map(),
    artboards: new Map(),
    nodes: new Map(),
    presence: new Map(),
    issues: new Map(),
    exceptions: new Map(),
    subscriptions: new Map(),
    pendingWrites: [],
    conflicts: [],
    drafts: new Map(),
    mutationsPaused: true,
    hasUnsavedInput: false,
    visible: true,
  };
}

/** The key of a draft or a tracked field. */
export function fieldKey(nodeId: NodeId, field: NodeField): string {
  return `${nodeId}#${field}`;
}

/** Reads a field of a node. */
export function readField(node: Node, field: NodeField): FieldValue {
  switch (field) {
    case "name":
      return node.name;
    case "visible":
      return node.visible;
    case "locked":
      return node.locked;
    default:
      return node.props[field];
  }
}

/** The fields that differ between two versions of a node. */
export function changedFields(before: Node, after: Node): NodeField[] {
  const fields: NodeField[] = [];
  for (const field of NODE_FIELDS) {
    if (!valuesEqual(readField(before, field), readField(after, field))) {
      fields.push(field);
    }
  }
  const keys = new Set([
    ...Object.keys(before.props),
    ...Object.keys(after.props),
  ]);
  for (const key of keys) {
    if (!valuesEqual(before.props[key], after.props[key])) {
      fields.push(key);
    }
  }
  return fields;
}

/** Structural equality for JSON values. */
export function valuesEqual(left: unknown, right: unknown): boolean {
  if (left === right) {
    return true;
  }
  if (
    typeof left !== "object" ||
    typeof right !== "object" ||
    left === null ||
    right === null
  ) {
    return false;
  }
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right)) {
      return false;
    }
    if (left.length !== right.length) {
      return false;
    }
    return left.every((item, index) => valuesEqual(item, right[index]));
  }
  const leftRecord = left as Record<string, unknown>;
  const rightRecord = right as Record<string, unknown>;
  const leftKeys = Object.keys(leftRecord).filter(
    (key) => leftRecord[key] !== undefined,
  );
  const rightKeys = Object.keys(rightRecord).filter(
    (key) => rightRecord[key] !== undefined,
  );
  if (leftKeys.length !== rightKeys.length) {
    return false;
  }
  return leftKeys.every((key) =>
    valuesEqual(leftRecord[key], rightRecord[key]),
  );
}
