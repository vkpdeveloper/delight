// The editor's connection to the runtime.
//
// One SyncClient per tab. It says hello, keeps the subscriptions the editor
// asks for, applies snapshots, patches and presence to an immutable state
// for useSyncExternalStore, and sends this person's writes. It never loses
// input: an unacknowledged write is kept and resent with the same operation
// ID after a reconnect, so a write that committed just before the socket
// dropped is settled by its replayed result instead of being applied twice.

import {
  type ActorId,
  type ArtboardId,
  type ClientMessage,
  type CurrentRevisions,
  type Expectations,
  isRetryable,
  newIdBody,
  newOperationId,
  type Node,
  type NodeId,
  type Op,
  type OperationId,
  OpSchema,
  opScope,
  type PresenceUpdate,
  PresenceUpdateSchema,
  type ProjectId,
  PROTOCOL_VERSION,
  type ProtocolError,
  type ServerMessage,
  ServerMessageSchema,
  type Snapshot,
  type Subscription,
  type SubscriptionId,
  type WriteRequest,
} from "@delight/protocol";
import { backoffDelay, type BackoffOptions, DEFAULT_BACKOFF } from "./backoff";
import { Mutation, type NodeEdit } from "./mutation";
import {
  type SyncSocket,
  type SyncSocketFactory,
  webSocketFactory,
} from "./socket";
import {
  changedFields,
  type Draft,
  type FieldConflict,
  fieldKey,
  type FieldValue,
  initialState,
  type NodeField,
  type PendingWrite,
  readField,
  type SubscriptionState,
  type SyncState,
  valuesEqual,
  type WriteStatus,
} from "./state";
import type {
  OpInput,
  PresenceUpdateInput,
  ResyncCause,
  SubscriptionSpec,
  SyncClientOptions,
  SyncEvent,
  UnsavedInput,
  WriteHandle,
  WriteInput,
  WriteOutcome,
} from "./types";

type Timer = ReturnType<typeof setTimeout>;

type MessageOf<T extends ServerMessage["type"]> = Extract<
  ServerMessage,
  { type: T }
>;

type PatchNodeOp = Extract<Op, { op: "patchNode" }>;

/** What an outstanding request ID was for. */
type RequestRef =
  | { kind: "subscribe"; key: string }
  | { kind: "write"; operationId: OperationId; requestId: string };

/** A field another actor changed, kept to detect conflicts on rebase. */
interface RemoteEdit {
  artboardId: ArtboardId;
  actorId?: ActorId;
  /** The artboard revision of that change. */
  revision: number;
}

/** The client's own record of an unacknowledged write. */
interface WriteEntry {
  operationId: OperationId;
  ops: Op[];
  label?: string;
  dryRun: boolean;
  expectOverride?: Partial<Expectations>;
  /** Frozen once sent, so a resend is identical and replays. */
  request?: WriteRequest;
  /** The generation the write was made against. */
  generation?: number;
  requestId?: string;
  status: WriteStatus;
  rebaseAttempts: number;
  rebaseTarget?: CurrentRevisions;
  rebaseResynced: boolean;
  rebaseTimer?: Timer;
  retryTimer?: Timer;
  draftKey?: string;
  draftValue?: FieldValue;
  done: Promise<WriteOutcome>;
  resolve: (outcome: WriteOutcome) => void;
}

/** The parts of `document` the client uses to follow tab visibility. */
interface VisibilityDocument {
  visibilityState: string;
  addEventListener(type: string, listener: () => void): void;
  removeEventListener(type: string, listener: () => void): void;
}

/** A field that patches report as changed when a node is removed. */
const WHOLE_NODE = "*";

/** Remote field changes remembered for conflict checks. */
const MAX_REMOTE_EDITS = 10_000;

/** The stable key of a subscription. */
export function subscriptionKey(subscription: Subscription): string {
  switch (subscription.kind) {
    case "artboard":
      return `artboard:${subscription.artboardId}`;
    case "issues":
      return subscription.artboardId === undefined
        ? "issues"
        : `issues:${subscription.artboardId}`;
    default:
      return subscription.kind;
  }
}

/** The revision a snapshot reports for its scope, if it has one. */
function snapshotRevision(snapshot: Snapshot): number | undefined {
  switch (snapshot.kind) {
    case "outline":
      return snapshot.project.documentRevision;
    case "library":
      return snapshot.library.revision;
    case "artboard":
      return snapshot.artboard.revision;
    default:
      return undefined;
  }
}

/** Artboard and node IDs an op names, for its expectations. */
function referencedIds(op: Op): { artboards: string[]; nodes: string[] } {
  const artboards: string[] = [];
  const nodes: string[] = [];
  const visit = (value: unknown, depth: number) => {
    if (depth > 2 || typeof value !== "object" || value === null) {
      return;
    }
    for (const [key, field] of Object.entries(value)) {
      if (key === "artboardId" && typeof field === "string") {
        artboards.push(field);
      } else if (key === "nodeId" && typeof field === "string") {
        nodes.push(field);
      } else if (key === "nodeIds" && Array.isArray(field)) {
        for (const id of field) {
          if (typeof id === "string") {
            nodes.push(id);
          }
        }
      } else if (key === "parent") {
        visit(field, depth + 1);
      }
    }
  };
  visit(op, 0);
  return { artboards, nodes };
}

/** The fields a patchNode op sets, with the values it sets them to. */
function patchedFields(op: PatchNodeOp): Array<[NodeField, FieldValue]> {
  const fields: Array<[NodeField, FieldValue]> = [];
  if (op.name !== undefined) fields.push(["name", op.name]);
  if (op.visible !== undefined) fields.push(["visible", op.visible]);
  if (op.locked !== undefined) fields.push(["locked", op.locked]);
  for (const [key, value] of Object.entries(op.set)) {
    fields.push([key, value]);
  }
  for (const key of op.unset) {
    fields.push([key, undefined]);
  }
  return fields;
}

/** The patchNode op that sets one field. */
function patchFieldOp(
  nodeId: NodeId,
  field: NodeField,
  value: FieldValue,
): OpInput {
  if (field === "name") {
    if (typeof value !== "string") {
      throw new TypeError("A node name must be a string.");
    }
    return { op: "patchNode", nodeId, name: value };
  }
  if (field === "visible" || field === "locked") {
    if (typeof value !== "boolean") {
      throw new TypeError(`A node's ${field} field must be a boolean.`);
    }
    return field === "visible"
      ? { op: "patchNode", nodeId, visible: value }
      : { op: "patchNode", nodeId, locked: value };
  }
  if (value === undefined) {
    return { op: "patchNode", nodeId, unset: [field] };
  }
  if (typeof value !== "object") {
    throw new TypeError(`Property ${field} needs a property value.`);
  }
  return { op: "patchNode", nodeId, set: { [field]: value } };
}

/** Connects one editor tab to the runtime. */
export class SyncClient {
  private readonly url: string;
  private readonly projectId: ProjectId;
  private readonly clientId: string;
  private readonly socketFactory: SyncSocketFactory;
  private readonly backoff: BackoffOptions;
  private readonly random: () => number;
  private readonly pingIntervalMs: number;
  private readonly pongTimeoutMs: number;
  private readonly rebaseWaitMs: number;
  private readonly maxRebaseAttempts: number;
  private readonly now: () => number;

  private state: SyncState = initialState();
  private readonly storeListeners = new Set<() => void>();
  private readonly eventListeners = new Set<(event: SyncEvent) => void>();
  private readonly disposers: Array<() => void> = [];
  private batchDepth = 0;
  private dirty = false;

  private socket?: SyncSocket;
  private socketGeneration = 0;
  private closedByUser = true;
  private reconnectAttempt = 0;
  private reconnectTimer?: Timer;
  private pingTimer?: Timer;
  private pongTimer?: Timer;

  private requestCounter = 0;
  private readonly requests = new Map<string, RequestRef>();
  private readonly subscriptionIds = new Map<SubscriptionId, string>();
  private readonly watchers = new Map<string, number>();
  private entries: WriteEntry[] = [];
  private readonly remoteEdits = new Map<string, RemoteEdit>();
  private presenceUpdate?: PresenceUpdate;

  constructor(options: SyncClientOptions) {
    this.url = options.url;
    this.projectId = options.projectId;
    this.clientId = options.clientId ?? `tab_${newIdBody()}`;
    this.socketFactory = options.socketFactory ?? webSocketFactory;
    this.backoff = { ...DEFAULT_BACKOFF, ...options.backoff };
    this.random = options.random ?? Math.random;
    this.pingIntervalMs = options.pingIntervalMs ?? 15_000;
    this.pongTimeoutMs = options.pongTimeoutMs ?? 10_000;
    this.rebaseWaitMs = options.rebaseWaitMs ?? 2_000;
    this.maxRebaseAttempts = options.maxRebaseAttempts ?? 3;
    this.now = options.now ?? Date.now;
    if (options.trackVisibility ?? true) {
      this.followVisibility();
    }
  }

  // Store interface for useSyncExternalStore.

  /** Calls `listener` after every change. Returns an unsubscribe. */
  readonly subscribe = (listener: () => void): (() => void) => {
    this.storeListeners.add(listener);
    return () => {
      this.storeListeners.delete(listener);
    };
  };

  /** The current state. The same object until something changes. */
  readonly getSnapshot = (): SyncState => this.state;

  /** Calls `listener` for every event, in the order received. */
  onEvent(listener: (event: SyncEvent) => void): () => void {
    this.eventListeners.add(listener);
    return () => {
      this.eventListeners.delete(listener);
    };
  }

  // Connection.

  /** Opens the connection and keeps it open until close(). */
  connect(): void {
    if (this.socket !== undefined || this.reconnectTimer !== undefined) {
      return;
    }
    this.closedByUser = false;
    this.batch(() => this.openSocket());
  }

  /**
   * Closes the connection and stops reconnecting. Unsaved input stays in
   * the client and goes out if connect() is called again; the report says
   * what would be lost if the tab closed now.
   */
  close(): UnsavedInput {
    this.closedByUser = true;
    if (this.reconnectTimer !== undefined) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = undefined;
    }
    this.batch(() => {
      const socket = this.socket;
      this.dropConnection();
      socket?.close();
      this.setStatus("closed");
    });
    return this.unsavedInput();
  }

  /** Closes and removes every listener and timer. */
  dispose(): void {
    this.close();
    for (const entry of this.entries) {
      this.clearEntryTimers(entry);
    }
    for (const dispose of this.disposers.splice(0)) {
      dispose();
    }
    this.storeListeners.clear();
    this.eventListeners.clear();
  }

  // Subscriptions.

  /**
   * Watches part of the project. Watching the same thing twice shares one
   * subscription. Returns a function that stops watching.
   */
  watch(spec: SubscriptionSpec): () => void {
    const subscription = { ...spec, projectId: this.projectId } as Subscription;
    const key = subscriptionKey(subscription);
    const count = this.watchers.get(key) ?? 0;
    this.watchers.set(key, count + 1);
    if (count === 0) {
      this.batch(() => {
        const suspended =
          subscription.kind === "artboard" && !this.state.visible;
        this.putSubscription({
          key,
          subscription,
          status: suspended ? "suspended" : "subscribing",
          seq: 0,
        });
        if (!suspended) {
          this.sendSubscribe(key);
        }
      });
    }
    let released = false;
    return () => {
      if (!released) {
        released = true;
        this.release(key);
      }
    };
  }

  /**
   * Shows or hides the tab. Hiding releases artboard detail subscriptions;
   * showing asks for them again with fresh snapshots.
   */
  setVisible(visible: boolean): void {
    if (visible === this.state.visible) {
      return;
    }
    this.batch(() => {
      this.update({ visible });
      for (const sub of this.state.subscriptions.values()) {
        if (sub.subscription.kind !== "artboard") {
          continue;
        }
        if (!visible && sub.status !== "suspended") {
          this.forgetServerSubscription(sub, true);
          this.patchSubscription(sub.key, { status: "suspended" });
        } else if (visible && sub.status === "suspended") {
          this.sendSubscribe(sub.key);
        }
      }
    });
  }

  // Writes.

  /** Sends a write, or keeps it until the connection allows it. */
  write(input: WriteInput): WriteHandle {
    return this.batch(() => this.enqueueWrite(input));
  }

  /** Sends a conflicted write again over the other actor's value. */
  reapply(operationId: OperationId): boolean {
    const entry = this.findEntry(operationId);
    if (!entry || entry.status !== "conflict") {
      return false;
    }
    this.batch(() => {
      this.removeConflicts(operationId);
      entry.rebaseAttempts = 0;
      entry.status = "queued";
      entry.request = this.buildRequest(entry, true);
      this.updateLinkedDraft(entry, { status: "saving", remote: undefined });
      this.sendWrite(entry);
    });
    return true;
  }

  /** Drops a conflicted write and keeps the other actor's value. */
  acceptRemote(operationId: OperationId): boolean {
    const entry = this.findEntry(operationId);
    if (!entry || entry.status !== "conflict") {
      return false;
    }
    this.batch(() => {
      if (entry.draftKey !== undefined) {
        this.deleteDraft(entry.draftKey);
      }
      this.settle(entry, { status: "dropped", reason: "discarded" });
    });
    return true;
  }

  // Drafts: fields the person is editing.

  /**
   * Records what the person typed into a field. The draft stays until it
   * is saved or discarded, whatever arrives from the runtime meanwhile.
   */
  setDraft(nodeId: NodeId, field: NodeField, value: FieldValue): Draft | null {
    return this.batch(() => {
      const key = fieldKey(nodeId, field);
      const existing = this.state.drafts.get(key);
      let draft: Draft;
      if (existing) {
        draft = { ...existing, value };
      } else {
        const node = this.findNode(nodeId);
        if (!node) {
          return null;
        }
        draft = {
          key,
          artboardId: node.artboardId,
          nodeId,
          field,
          value,
          base: readField(node, field),
          status: "editing",
        };
      }
      this.putDraft(draft);
      return draft;
    });
  }

  /** Saves a draft as a write. Returns null when there is nothing to save. */
  commitDraft(
    nodeId: NodeId,
    field: NodeField,
    label?: string,
  ): WriteHandle | null {
    return this.batch(() => {
      const draft = this.state.drafts.get(fieldKey(nodeId, field));
      if (!draft || draft.status === "conflict") {
        return null;
      }
      if (!draft.remote && valuesEqual(draft.value, draft.base)) {
        this.deleteDraft(draft.key);
        return null;
      }
      const op = patchFieldOp(nodeId, field, draft.value);
      const handle = this.enqueueWrite(
        { ops: [op], label },
        { draftKey: draft.key, draftValue: draft.value },
      );
      const current = this.state.drafts.get(draft.key);
      if (current) {
        this.putDraft({
          ...current,
          status: "saving",
          operationId: handle.operationId,
        });
      }
      return handle;
    });
  }

  /** Throws a draft away. */
  discardDraft(nodeId: NodeId, field: NodeField): void {
    this.batch(() => this.deleteDraft(fieldKey(nodeId, field)));
  }

  /**
   * Settles a draft whose field another actor changed: `mine` saves the
   * person's value over theirs, `theirs` keeps the committed value.
   */
  resolveDraft(
    nodeId: NodeId,
    field: NodeField,
    choice: "mine" | "theirs",
  ): WriteHandle | null {
    return this.batch(() => {
      const draft = this.state.drafts.get(fieldKey(nodeId, field));
      if (!draft) {
        return null;
      }
      const entry =
        draft.operationId === undefined
          ? undefined
          : this.findEntry(draft.operationId);
      if (entry && entry.status === "conflict") {
        if (choice === "mine") {
          this.reapply(entry.operationId);
          return { operationId: entry.operationId, done: entry.done };
        }
        this.acceptRemote(entry.operationId);
        return null;
      }
      if (choice === "theirs") {
        this.deleteDraft(draft.key);
        return null;
      }
      this.putDraft({
        ...draft,
        status: "editing",
        base: draft.remote ? draft.remote.value : draft.base,
        remote: undefined,
      });
      return this.commitDraft(nodeId, field);
    });
  }

  // Presence.

  /** Reports this person's page, artboard, cursor, selection and follow. */
  setPresence(update: PresenceUpdateInput): void {
    const parsed = PresenceUpdateSchema.parse(update);
    this.presenceUpdate = parsed;
    if (this.isConnected()) {
      this.send({
        type: "presence",
        projectId: this.projectId,
        update: parsed,
      });
    }
  }

  // Closing.

  /** What closing the tab now would lose. */
  unsavedInput(): UnsavedInput {
    let drafts = 0;
    for (const draft of this.state.drafts.values()) {
      if (draftIsUnsaved(draft)) {
        drafts += 1;
      }
    }
    return {
      writes: this.entries.length,
      drafts,
      hasUnsavedInput: this.entries.length > 0 || drafts > 0,
    };
  }

  /**
   * A `beforeunload` handler: asks the browser to warn when input is
   * unsaved. Returns whether it asked.
   */
  handleBeforeUnload(event: {
    preventDefault(): void;
    returnValue?: unknown;
  }): boolean {
    if (!this.unsavedInput().hasUnsavedInput) {
      return false;
    }
    event.preventDefault();
    event.returnValue = "";
    return true;
  }

  // Internals: batching and state.

  private batch<T>(work: () => T): T {
    this.batchDepth += 1;
    try {
      return work();
    } finally {
      this.batchDepth -= 1;
      if (this.batchDepth === 0 && this.dirty) {
        this.dirty = false;
        for (const listener of [...this.storeListeners]) {
          listener();
        }
      }
    }
  }

  private update(fields: Partial<SyncState>): void {
    const next = { ...this.state, ...fields };
    next.mutationsPaused = next.status !== "connected";
    next.hasUnsavedInput =
      next.pendingWrites.length > 0 ||
      [...next.drafts.values()].some(draftIsUnsaved);
    this.state = next;
    this.dirty = true;
  }

  private emit(event: SyncEvent): void {
    for (const listener of [...this.eventListeners]) {
      try {
        listener(event);
      } catch (error) {
        queueMicrotask(() => {
          throw error;
        });
      }
    }
  }

  private setStatus(status: SyncState["status"]): void {
    if (this.state.status !== status) {
      this.update({ status });
      this.emit({ type: "status", status });
    }
  }

  private putSubscription(sub: SubscriptionState): void {
    const subscriptions = new Map(this.state.subscriptions);
    subscriptions.set(sub.key, sub);
    this.update({ subscriptions });
  }

  private patchSubscription(
    key: string,
    fields: Partial<SubscriptionState>,
  ): void {
    const sub = this.state.subscriptions.get(key);
    if (sub) {
      this.putSubscription({ ...sub, ...fields });
    }
  }

  private putDraft(draft: Draft): void {
    const drafts = new Map(this.state.drafts);
    drafts.set(draft.key, draft);
    this.update({ drafts });
  }

  private deleteDraft(key: string): void {
    if (this.state.drafts.has(key)) {
      const drafts = new Map(this.state.drafts);
      drafts.delete(key);
      this.update({ drafts });
    }
  }

  private updateLinkedDraft(entry: WriteEntry, fields: Partial<Draft>): void {
    if (entry.draftKey === undefined) {
      return;
    }
    const draft = this.state.drafts.get(entry.draftKey);
    if (draft && draft.operationId === entry.operationId) {
      this.putDraft({ ...draft, ...fields });
    }
  }

  private refreshPending(): void {
    const pendingWrites: PendingWrite[] = this.entries.map((entry) => ({
      operationId: entry.operationId,
      status: entry.status,
      label: entry.label,
      request: entry.request,
      draftKey: entry.draftKey,
    }));
    this.update({ pendingWrites });
  }

  private commit(mutation: Mutation, patchActorId?: ActorId): void {
    if (!mutation.changed) {
      return;
    }
    this.state = mutation.finish();
    this.dirty = true;
    this.trackNodeEdits(mutation.nodeEdits, patchActorId);
  }

  private findNode(nodeId: NodeId): Node | undefined {
    for (const nodes of this.state.nodes.values()) {
      const node = nodes.get(nodeId);
      if (node) {
        return node;
      }
    }
    return undefined;
  }

  private subscriptionFor(
    key: string | undefined,
  ): SubscriptionState | undefined {
    return key === undefined ? undefined : this.state.subscriptions.get(key);
  }

  private findEntry(operationId: OperationId): WriteEntry | undefined {
    return this.entries.find((entry) => entry.operationId === operationId);
  }

  private nextRequestId(prefix: string): string {
    this.requestCounter += 1;
    return `${prefix}${this.requestCounter}`;
  }

  private isConnected(): boolean {
    return this.socket !== undefined && this.state.status === "connected";
  }

  private send(message: ClientMessage): boolean {
    if (!this.socket) {
      return false;
    }
    try {
      this.socket.send(JSON.stringify(message));
      return true;
    } catch {
      return false;
    }
  }

  // Internals: the socket.

  private openSocket(): void {
    this.socketGeneration += 1;
    const generation = this.socketGeneration;
    this.setStatus(
      this.state.status === "idle" || this.state.status === "closed"
        ? "connecting"
        : "reconnecting",
    );
    const current = () => generation === this.socketGeneration;
    try {
      this.socket = this.socketFactory(this.url, {
        onOpen: () => {
          if (current()) this.batch(() => this.handleOpen());
        },
        onMessage: (data) => {
          if (current()) this.batch(() => this.handleMessage(data));
        },
        onClose: () => {
          if (current()) this.batch(() => this.handleClose());
        },
      });
    } catch {
      this.socket = undefined;
      this.scheduleReconnect();
    }
  }

  private handleOpen(): void {
    this.send({
      type: "hello",
      protocolVersion: PROTOCOL_VERSION,
      clientId: this.clientId,
    });
  }

  private handleClose(): void {
    this.dropConnection();
    if (this.closedByUser) {
      this.setStatus("closed");
    } else {
      this.scheduleReconnect();
    }
  }

  /** Forgets everything the runtime knew about this connection. */
  private dropConnection(): void {
    this.socketGeneration += 1;
    this.socket = undefined;
    this.stopPing();
    this.requests.clear();
    this.subscriptionIds.clear();
    for (const entry of this.entries) {
      if (entry.status === "sent") {
        entry.status = "queued";
      }
    }
    this.refreshPending();
    for (const sub of this.state.subscriptions.values()) {
      if (sub.status !== "suspended") {
        this.patchSubscription(sub.key, {
          status: "subscribing",
          subscriptionId: undefined,
        });
      }
    }
    this.update({});
  }

  private scheduleReconnect(): void {
    if (this.closedByUser) {
      return;
    }
    this.setStatus("reconnecting");
    const delay = backoffDelay(
      this.reconnectAttempt,
      this.backoff,
      this.random,
    );
    this.reconnectAttempt += 1;
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined;
      this.batch(() => this.openSocket());
    }, delay);
  }

  private startPing(): void {
    this.stopPing();
    if (this.pingIntervalMs <= 0) {
      return;
    }
    const tick = () => {
      this.pingTimer = undefined;
      if (!this.isConnected()) {
        return;
      }
      this.send({ type: "ping", t: Math.max(0, Math.floor(this.now())) });
      if (this.pongTimer === undefined) {
        this.pongTimer = setTimeout(() => {
          this.pongTimer = undefined;
          this.batch(() => {
            const socket = this.socket;
            this.handleClose();
            socket?.close();
          });
        }, this.pongTimeoutMs);
      }
      this.pingTimer = setTimeout(tick, this.pingIntervalMs);
    };
    this.pingTimer = setTimeout(tick, this.pingIntervalMs);
  }

  private stopPing(): void {
    if (this.pingTimer !== undefined) {
      clearTimeout(this.pingTimer);
      this.pingTimer = undefined;
    }
    if (this.pongTimer !== undefined) {
      clearTimeout(this.pongTimer);
      this.pongTimer = undefined;
    }
  }

  private followVisibility(): void {
    const doc = (globalThis as unknown as { document?: VisibilityDocument })
      .document;
    if (!doc || typeof doc.addEventListener !== "function") {
      return;
    }
    const listener = () => this.setVisible(doc.visibilityState !== "hidden");
    doc.addEventListener("visibilitychange", listener);
    this.disposers.push(() =>
      doc.removeEventListener("visibilitychange", listener),
    );
    this.state = { ...this.state, visible: doc.visibilityState !== "hidden" };
  }

  // Internals: incoming messages.

  private handleMessage(data: string): void {
    let json: unknown;
    try {
      json = JSON.parse(data);
    } catch {
      this.emit({ type: "invalidMessage", data, reason: "Not JSON." });
      return;
    }
    const parsed = ServerMessageSchema.safeParse(json);
    if (!parsed.success) {
      this.emit({
        type: "invalidMessage",
        data,
        reason: parsed.error.message,
      });
      return;
    }
    const message = parsed.data;
    switch (message.type) {
      case "welcome":
        this.onWelcome(message);
        break;
      case "subscribed":
        this.onSubscribed(message);
        break;
      case "patch":
        this.onPatch(message);
        break;
      case "writeAccepted":
        this.onWriteAccepted(message);
        break;
      case "error":
        this.onError(message);
        break;
      case "presenceUpserted": {
        const mutation = new Mutation(this.state);
        mutation.upsertPresence(message.state);
        this.commit(mutation);
        this.emit({ type: "presenceUpserted", state: message.state });
        break;
      }
      case "presenceRemoved": {
        const mutation = new Mutation(this.state);
        mutation.removePresence(message.actorId);
        this.commit(mutation);
        this.emit({ type: "presenceRemoved", actorId: message.actorId });
        break;
      }
      case "resyncRequired": {
        const key = this.subscriptionIds.get(message.subscriptionId);
        if (key !== undefined) {
          this.requestResync(key, message.reason);
        }
        break;
      }
      case "generationChanged":
        this.onGenerationChanged(message);
        break;
      case "pong":
        if (this.pongTimer !== undefined) {
          clearTimeout(this.pongTimer);
          this.pongTimer = undefined;
        }
        break;
    }
    for (const entry of [...this.entries]) {
      if (entry.status === "rebasing") {
        this.tryRebase(entry, false);
      }
    }
  }

  private onWelcome(message: MessageOf<"welcome">): void {
    if (message.protocolVersion !== PROTOCOL_VERSION) {
      this.closedByUser = true;
      const socket = this.socket;
      this.dropConnection();
      socket?.close();
      this.update({
        fatalError: {
          code: "invalid_request",
          message: `The runtime speaks sync protocol ${message.protocolVersion}, but this editor speaks ${PROTOCOL_VERSION}.`,
          nextAction: "Reload the editor.",
        },
      });
      this.setStatus("closed");
      return;
    }
    this.reconnectAttempt = 0;
    this.update({
      actor: message.actor,
      sessionId: message.sessionId,
      limits: message.limits,
      fatalError: undefined,
    });
    this.setStatus("connected");
    for (const sub of this.state.subscriptions.values()) {
      if (sub.status !== "suspended") {
        this.sendSubscribe(sub.key);
      }
    }
    if (this.presenceUpdate) {
      this.send({
        type: "presence",
        projectId: this.projectId,
        update: this.presenceUpdate,
      });
    }
    this.flushWrites();
    this.startPing();
  }

  private onSubscribed(message: MessageOf<"subscribed">): void {
    const ref = this.requests.get(message.requestId);
    let key: string | undefined;
    if (ref?.kind === "subscribe") {
      this.requests.delete(message.requestId);
      key = ref.key;
    } else {
      key = this.subscriptionIds.get(message.subscriptionId);
    }
    const sub = this.subscriptionFor(key);
    if (!sub || sub.status === "suspended") {
      this.send({
        type: "unsubscribe",
        subscriptionId: message.subscriptionId,
      });
      return;
    }
    if (
      sub.subscriptionId !== undefined &&
      sub.subscriptionId !== message.subscriptionId
    ) {
      this.subscriptionIds.delete(sub.subscriptionId);
    }
    this.subscriptionIds.set(message.subscriptionId, sub.key);
    const mutation = new Mutation(this.state);
    mutation.applySnapshot(sub.subscription, message.snapshot);
    mutation.set({ generation: message.generation });
    this.commit(mutation);
    this.patchSubscription(sub.key, {
      status: "live",
      subscriptionId: message.subscriptionId,
      seq: message.seq,
      revision: snapshotRevision(message.snapshot),
      error: undefined,
    });
    this.emit({
      type: "snapshot",
      key: sub.key,
      subscription: sub.subscription,
      snapshot: message.snapshot,
    });
    this.flushWrites();
  }

  private onPatch(message: MessageOf<"patch">): void {
    const key = this.subscriptionIds.get(message.subscriptionId);
    const sub = this.subscriptionFor(key);
    if (!sub || sub.status !== "live") {
      return;
    }
    if (message.seq <= sub.seq) {
      return;
    }
    const generation = this.state.generation;
    if (generation !== undefined && message.generation < generation) {
      return;
    }
    if (
      message.seq !== sub.seq + 1 ||
      (generation !== undefined && message.generation > generation)
    ) {
      this.requestResync(sub.key, "gap");
      return;
    }
    const mutation = new Mutation(this.state);
    mutation.applyChanges(message.changes);
    if (sub.subscription.kind === "library") {
      mutation.setLibraryRevision(message.revision);
    }
    this.commit(mutation, message.actorId);
    this.patchSubscription(sub.key, {
      seq: message.seq,
      revision: message.revision,
    });
    this.emit({
      type: "patch",
      key: sub.key,
      subscription: sub.subscription,
      patch: message,
    });
  }

  private onWriteAccepted(message: MessageOf<"writeAccepted">): void {
    const ref = this.requests.get(message.requestId);
    this.requests.delete(message.requestId);
    const operationId =
      ref?.kind === "write" ? ref.operationId : message.result.operationId;
    const entry = this.findEntry(operationId);
    if (!entry) {
      return;
    }
    if (entry.draftKey !== undefined) {
      const draft = this.state.drafts.get(entry.draftKey);
      if (draft && draft.operationId === entry.operationId) {
        if (valuesEqual(draft.value, entry.draftValue)) {
          this.deleteDraft(draft.key);
        } else {
          this.putDraft({
            ...draft,
            status: "editing",
            base: entry.draftValue,
            operationId: undefined,
            remote: undefined,
          });
        }
      }
    }
    this.settle(entry, { status: "accepted", result: message.result });
    this.emit({
      type: "writeAccepted",
      operationId: entry.operationId,
      result: message.result,
    });
  }

  private onError(message: MessageOf<"error">): void {
    const ref =
      message.requestId === undefined
        ? undefined
        : this.requests.get(message.requestId);
    if (ref && message.requestId !== undefined) {
      this.requests.delete(message.requestId);
    }
    if (ref?.kind === "write") {
      const entry = this.findEntry(ref.operationId);
      if (entry && entry.requestId === ref.requestId) {
        this.onWriteError(entry, message.error);
      }
      return;
    }
    if (ref?.kind === "subscribe") {
      this.patchSubscription(ref.key, {
        status: "failed",
        error: message.error,
      });
    }
    this.emit({
      type: "error",
      error: message.error,
      requestId: message.requestId,
    });
  }

  private onGenerationChanged(message: MessageOf<"generationChanged">): void {
    const previous = this.state.generation;
    this.update({ generation: message.generation });
    const dropped: OperationId[] = [];
    for (const entry of [...this.entries]) {
      const made = entry.generation ?? previous;
      if (made !== undefined && made < message.generation) {
        dropped.push(entry.operationId);
        this.updateLinkedDraft(entry, {
          status: "editing",
          operationId: undefined,
          remote: undefined,
        });
        this.settle(entry, { status: "dropped", reason: "generationChanged" });
      }
    }
    this.remoteEdits.clear();
    for (const sub of this.state.subscriptions.values()) {
      if (sub.status !== "suspended") {
        this.forgetServerSubscription(sub, false);
        this.sendSubscribe(sub.key);
      }
    }
    this.emit({
      type: "generationChanged",
      generation: message.generation,
      checkpointId: message.checkpointId,
      actorId: message.actorId,
      dropped,
    });
  }

  // Internals: subscriptions.

  private sendSubscribe(key: string): void {
    const sub = this.state.subscriptions.get(key);
    if (!sub) {
      return;
    }
    if (!this.isConnected()) {
      this.patchSubscription(key, { status: "subscribing" });
      return;
    }
    const requestId = this.nextRequestId("s");
    this.requests.set(requestId, { kind: "subscribe", key });
    this.patchSubscription(key, { status: "subscribing", error: undefined });
    this.send({ type: "subscribe", requestId, subscription: sub.subscription });
  }

  /** Stops the runtime's copy of a subscription; keeps the client's. */
  private forgetServerSubscription(
    sub: SubscriptionState,
    unsubscribe: boolean,
  ): void {
    if (sub.subscriptionId === undefined) {
      return;
    }
    if (unsubscribe && this.isConnected()) {
      this.send({ type: "unsubscribe", subscriptionId: sub.subscriptionId });
    }
    this.subscriptionIds.delete(sub.subscriptionId);
    this.patchSubscription(sub.key, { subscriptionId: undefined });
  }

  private requestResync(key: string, cause: ResyncCause): void {
    const sub = this.state.subscriptions.get(key);
    if (!sub || sub.subscriptionId === undefined || !this.isConnected()) {
      return;
    }
    if (sub.status === "resyncing") {
      return;
    }
    this.patchSubscription(key, { status: "resyncing" });
    this.send({ type: "resync", subscriptionId: sub.subscriptionId });
    this.emit({ type: "resync", key, cause });
  }

  private release(key: string): void {
    const count = (this.watchers.get(key) ?? 1) - 1;
    if (count > 0) {
      this.watchers.set(key, count);
      return;
    }
    this.watchers.delete(key);
    this.batch(() => {
      const sub = this.state.subscriptions.get(key);
      if (!sub) {
        return;
      }
      this.forgetServerSubscription(sub, true);
      const subscriptions = new Map(this.state.subscriptions);
      subscriptions.delete(key);
      this.update({ subscriptions });
      if (sub.subscription.kind === "artboard") {
        const mutation = new Mutation(this.state);
        mutation.dropNodes(sub.subscription.artboardId);
        this.state = mutation.finish();
        this.dirty = true;
      }
    });
  }

  // Internals: tracking remote edits for drafts and rebases.

  private trackNodeEdits(edits: NodeEdit[], patchActorId?: ActorId): void {
    const own = this.state.actor?.id;
    for (const edit of edits) {
      const { before, after } = edit;
      if (!before) {
        continue;
      }
      const actorId = after?.lastEditedBy ?? patchActorId;
      if (actorId !== undefined && actorId === own) {
        continue;
      }
      const fields = after ? changedFields(before, after) : [WHOLE_NODE];
      if (fields.length === 0) {
        continue;
      }
      const revision =
        after?.lastEditedRevision ??
        this.state.artboards.get(edit.artboardId)?.revision ??
        0;
      for (const field of fields) {
        const key = fieldKey(edit.nodeId, field);
        this.remoteEdits.delete(key);
        this.remoteEdits.set(key, {
          artboardId: edit.artboardId,
          actorId,
          revision,
        });
      }
      while (this.remoteEdits.size > MAX_REMOTE_EDITS) {
        const oldest = this.remoteEdits.keys().next().value;
        if (oldest === undefined) {
          break;
        }
        this.remoteEdits.delete(oldest);
      }
      this.markDraftsChanged(edit, fields, actorId);
    }
  }

  /** Keeps the person's drafts and records what changed under them. */
  private markDraftsChanged(
    edit: NodeEdit,
    fields: NodeField[],
    actorId: ActorId | undefined,
  ): void {
    for (const draft of this.state.drafts.values()) {
      if (draft.nodeId !== edit.nodeId) {
        continue;
      }
      let remoteValue: FieldValue;
      if (!edit.after) {
        remoteValue = undefined;
      } else if (fields.includes(draft.field)) {
        remoteValue = readField(edit.after, draft.field);
        if (
          valuesEqual(remoteValue, draft.value) ||
          valuesEqual(remoteValue, draft.base)
        ) {
          continue;
        }
      } else {
        continue;
      }
      const updated: Draft = {
        ...draft,
        remote: { value: remoteValue, actorId, removed: !edit.after },
      };
      this.putDraft(updated);
      this.emit({ type: "draftConflict", draft: updated });
    }
  }

  // Internals: writes.

  private enqueueWrite(
    input: WriteInput,
    draft?: { draftKey: string; draftValue: FieldValue },
  ): WriteHandle {
    const ops = input.ops.map((op: OpInput) => OpSchema.parse(op));
    const operationId = input.operationId ?? newOperationId();
    if (this.findEntry(operationId)) {
      throw new Error(`Operation ${operationId} is already pending.`);
    }
    let resolve: (outcome: WriteOutcome) => void = () => {};
    const done = new Promise<WriteOutcome>((settle) => {
      resolve = settle;
    });
    const entry: WriteEntry = {
      done,
      operationId,
      ops,
      label: input.label,
      dryRun: input.dryRun ?? false,
      expectOverride: input.expect,
      generation: input.expect?.generation ?? this.state.generation,
      status: "queued",
      rebaseAttempts: 0,
      rebaseResynced: false,
      draftKey: draft?.draftKey,
      draftValue: draft?.draftValue,
      resolve,
    };
    this.entries = [...this.entries, entry];
    this.sendWrite(entry);
    this.refreshPending();
    return { operationId, done };
  }

  private flushWrites(): void {
    for (const entry of this.entries) {
      if (entry.status === "queued" && entry.retryTimer === undefined) {
        this.sendWrite(entry);
      }
    }
  }

  private sendWrite(entry: WriteEntry): void {
    if (entry.retryTimer !== undefined) {
      clearTimeout(entry.retryTimer);
      entry.retryTimer = undefined;
    }
    if (!this.isConnected()) {
      if (entry.status === "sent") {
        entry.status = "queued";
      }
      this.refreshPending();
      return;
    }
    if (!entry.request) {
      entry.request = this.buildRequest(entry, false);
      if (!entry.request) {
        entry.status = "queued";
        this.refreshPending();
        return;
      }
    }
    entry.generation = entry.request.expect.generation;
    const requestId = this.nextRequestId("w");
    entry.requestId = requestId;
    this.requests.set(requestId, {
      kind: "write",
      operationId: entry.operationId,
      requestId,
    });
    entry.status = "sent";
    this.send({ type: "write", requestId, request: entry.request });
    this.refreshPending();
  }

  /**
   * The request for an entry, with expectations from the current state.
   * A rebase ignores the caller's revisions, which are known to be stale.
   * Undefined until the project generation is known.
   */
  private buildRequest(
    entry: WriteEntry,
    rebase: boolean,
  ): WriteRequest | undefined {
    const override = rebase ? undefined : entry.expectOverride;
    const generation = override?.generation ?? this.state.generation;
    if (generation === undefined) {
      return undefined;
    }
    const artboards: Record<string, number> = {};
    let document: number | undefined;
    let library: number | undefined;
    for (const op of entry.ops) {
      const scope = opScope(op);
      if (scope === "artboard") {
        for (const artboardId of this.artboardsOf(op)) {
          const revision = this.state.artboards.get(artboardId)?.revision;
          if (revision !== undefined) {
            artboards[artboardId] = revision;
          }
        }
      } else if (scope === "document") {
        document = this.state.project?.documentRevision;
      } else {
        library =
          this.state.library?.revision ?? this.state.project?.libraryRevision;
      }
    }
    Object.assign(artboards, override?.artboards);
    const expect: Expectations = { generation, artboards };
    const documentRevision = override?.document ?? document;
    if (documentRevision !== undefined) {
      expect.document = documentRevision;
    }
    const libraryRevision = override?.library ?? library;
    if (libraryRevision !== undefined) {
      expect.library = libraryRevision;
    }
    const request: WriteRequest = {
      projectId: this.projectId,
      operationId: entry.operationId,
      expect,
      ops: entry.ops,
      dryRun: entry.dryRun,
    };
    if (entry.label !== undefined) {
      request.label = entry.label;
    }
    return request;
  }

  private artboardsOf(op: Op): Set<ArtboardId> {
    const ids = referencedIds(op);
    const artboards = new Set<ArtboardId>(ids.artboards);
    for (const nodeId of ids.nodes) {
      const node = this.findNode(nodeId);
      if (node) {
        artboards.add(node.artboardId);
      }
    }
    return artboards;
  }

  private onWriteError(entry: WriteEntry, error: ProtocolError): void {
    if (error.code === "stale_revision") {
      this.startRebase(entry, error);
      return;
    }
    if (error.code === "stale_generation") {
      this.updateLinkedDraft(entry, {
        status: "editing",
        operationId: undefined,
      });
      this.settle(entry, { status: "dropped", reason: "generationChanged" });
      return;
    }
    if (isRetryable(error.code)) {
      entry.status = "queued";
      entry.retryTimer = setTimeout(() => {
        entry.retryTimer = undefined;
        this.batch(() => this.sendWrite(entry));
      }, error.retryAfterMs ?? 500);
      this.refreshPending();
      return;
    }
    this.failWrite(entry, error);
  }

  private failWrite(entry: WriteEntry, error: ProtocolError): void {
    this.updateLinkedDraft(entry, {
      status: "editing",
      operationId: undefined,
    });
    this.settle(entry, { status: "failed", error });
    this.emit({ type: "writeFailed", operationId: entry.operationId, error });
  }

  /**
   * Own-edit rebase: wait until the client has seen the revisions the
   * runtime reported, then retry with the same operation ID unless another
   * actor changed a field this write sets.
   */
  private startRebase(entry: WriteEntry, error: ProtocolError): void {
    entry.rebaseAttempts += 1;
    if (entry.rebaseAttempts > this.maxRebaseAttempts) {
      this.failWrite(entry, error);
      return;
    }
    entry.status = "rebasing";
    entry.rebaseTarget = error.current;
    entry.rebaseResynced = false;
    this.armRebaseTimer(entry);
    this.refreshPending();
    this.tryRebase(entry, false);
  }

  private armRebaseTimer(entry: WriteEntry): void {
    if (entry.rebaseTimer !== undefined) {
      clearTimeout(entry.rebaseTimer);
    }
    entry.rebaseTimer = setTimeout(() => {
      entry.rebaseTimer = undefined;
      this.batch(() => this.onRebaseTimeout(entry));
    }, this.rebaseWaitMs);
  }

  private onRebaseTimeout(entry: WriteEntry): void {
    if (entry.status !== "rebasing") {
      return;
    }
    if (!entry.rebaseResynced) {
      entry.rebaseResynced = true;
      for (const key of this.scopeKeys(entry)) {
        this.requestResync(key, "rebase");
      }
      this.armRebaseTimer(entry);
      return;
    }
    this.tryRebase(entry, true);
  }

  /** Subscriptions whose state a write's expectations depend on. */
  private scopeKeys(entry: WriteEntry): string[] {
    const expect = entry.request?.expect;
    if (!expect) {
      return [];
    }
    const keys = Object.keys(expect.artboards).map(
      (artboardId) => `artboard:${artboardId}`,
    );
    if (expect.document !== undefined) keys.push("outline");
    if (expect.library !== undefined) keys.push("library");
    return keys.filter((key) => this.state.subscriptions.has(key));
  }

  /** Whether the client has seen the revisions a stale error reported. */
  private caughtUp(entry: WriteEntry): boolean {
    const target = entry.rebaseTarget;
    const expect = entry.request?.expect;
    if (!target || !expect) {
      return true;
    }
    const generation = this.state.generation;
    if (generation !== undefined && target.generation > generation) {
      return false;
    }
    for (const artboardId of Object.keys(expect.artboards)) {
      const wanted = target.artboards[artboardId];
      const seen = this.state.artboards.get(artboardId)?.revision;
      if (!this.scopeSeen(`artboard:${artboardId}`, wanted, seen)) {
        return false;
      }
    }
    if (
      expect.document !== undefined &&
      !this.scopeSeen(
        "outline",
        target.documentRevision,
        this.state.project?.documentRevision,
      )
    ) {
      return false;
    }
    if (
      expect.library !== undefined &&
      !this.scopeSeen(
        "library",
        target.libraryRevision,
        this.state.library?.revision,
      )
    ) {
      return false;
    }
    return true;
  }

  /**
   * Whether a watched scope has reached `wanted`. A scope the client does
   * not watch cannot get further, so it counts as seen.
   */
  private scopeSeen(
    key: string,
    wanted: number | undefined,
    seen: number | undefined,
  ): boolean {
    const sub = this.state.subscriptions.get(key);
    if (!sub || sub.status === "suspended" || sub.status === "failed") {
      return true;
    }
    if (sub.status !== "live") {
      return false;
    }
    return wanted === undefined || (seen ?? -1) >= wanted;
  }

  private tryRebase(entry: WriteEntry, force: boolean): void {
    if (entry.status !== "rebasing" || !this.isConnected()) {
      return;
    }
    if (!force && !this.caughtUp(entry)) {
      return;
    }
    if (entry.rebaseTimer !== undefined) {
      clearTimeout(entry.rebaseTimer);
      entry.rebaseTimer = undefined;
    }
    const conflicts = this.findConflicts(entry);
    if (conflicts.length > 0) {
      entry.status = "conflict";
      this.update({ conflicts: [...this.state.conflicts, ...conflicts] });
      for (const conflict of conflicts) {
        this.updateLinkedDraft(entry, {
          status: "conflict",
          remote: {
            value: conflict.remote,
            actorId: conflict.remoteActorId,
            removed: this.findNode(conflict.nodeId) === undefined,
          },
        });
      }
      this.refreshPending();
      this.emit({ type: "conflict", conflicts });
      return;
    }
    entry.status = "queued";
    entry.request = this.buildRequest(entry, true);
    this.sendWrite(entry);
  }

  /** Fields this write sets that another actor changed since its base. */
  private findConflicts(entry: WriteEntry): FieldConflict[] {
    const expect = entry.request?.expect;
    if (!expect) {
      return [];
    }
    const own = this.state.actor?.id;
    const conflicts: FieldConflict[] = [];
    for (const op of entry.ops) {
      if (op.op !== "patchNode") {
        continue;
      }
      const node = this.findNode(op.nodeId);
      for (const [field, local] of patchedFields(op)) {
        const edit =
          this.remoteEdits.get(fieldKey(op.nodeId, field)) ??
          this.remoteEdits.get(fieldKey(op.nodeId, WHOLE_NODE));
        if (!edit || (edit.actorId !== undefined && edit.actorId === own)) {
          continue;
        }
        const artboardId = node?.artboardId ?? edit.artboardId;
        const base = expect.artboards[artboardId];
        if (base !== undefined && edit.revision <= base) {
          continue;
        }
        const remote = node ? readField(node, field) : undefined;
        if (node && valuesEqual(local, remote)) {
          continue;
        }
        conflicts.push({
          operationId: entry.operationId,
          artboardId,
          nodeId: op.nodeId,
          field,
          local,
          remote,
          remoteActorId: edit.actorId,
        });
      }
    }
    return conflicts;
  }

  private removeConflicts(operationId: OperationId): void {
    if (this.state.conflicts.some((c) => c.operationId === operationId)) {
      this.update({
        conflicts: this.state.conflicts.filter(
          (conflict) => conflict.operationId !== operationId,
        ),
      });
    }
  }

  private clearEntryTimers(entry: WriteEntry): void {
    if (entry.rebaseTimer !== undefined) {
      clearTimeout(entry.rebaseTimer);
      entry.rebaseTimer = undefined;
    }
    if (entry.retryTimer !== undefined) {
      clearTimeout(entry.retryTimer);
      entry.retryTimer = undefined;
    }
  }

  private settle(entry: WriteEntry, outcome: WriteOutcome): void {
    this.clearEntryTimers(entry);
    this.entries = this.entries.filter((other) => other !== entry);
    this.removeConflicts(entry.operationId);
    this.refreshPending();
    entry.resolve(outcome);
  }
}

/** Whether closing now would lose a draft. */
function draftIsUnsaved(draft: Draft): boolean {
  return (
    draft.status !== "editing" ||
    draft.remote !== undefined ||
    !valuesEqual(draft.value, draft.base)
  );
}
