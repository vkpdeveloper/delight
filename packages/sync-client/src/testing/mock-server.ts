// An in-process stand-in for the runtime's `/ws` endpoint, for tests of the
// sync client and of editor features that use it.
//
// It keeps a small project in memory, speaks the sync protocol over a
// socket pair that delivers frames asynchronously and in order, commits
// node writes with revision checks and operation-ID replay, and lets a test
// misbehave on purpose: drop the socket after a commit but before the ack,
// skip a sequence number, ask for a resync, restore a checkpoint, or write
// as another actor.

import {
  type Actor,
  type Artboard,
  type ArtboardId,
  type Change,
  type ClientMessage,
  ClientMessageSchema,
  type CursorTarget,
  type Expectations,
  type Node,
  type NodeId,
  newNodeId,
  newSubscriptionId,
  type Op,
  type OperationId,
  OpSchema,
  type Page,
  PROTOCOL_VERSION,
  type PresenceState,
  type Project,
  type ProjectId,
  type ProtocolError,
  type ServerMessage,
  type Snapshot,
  type Subscription,
  type SubscriptionId,
  type WriteRequest,
  type WriteResult,
} from "@delight/protocol";
import type {
  SyncSocket,
  SyncSocketFactory,
  SyncSocketHandlers,
} from "../socket";
import type { OpInput } from "../types";

export const MOCK_PROJECT_ID: ProjectId = "prj_0193f2a4c1d27000";
export const MOCK_PAGE_ID = "pg_0193f2a4c1d27101";

/** The person every mock connection signs in as, unless told otherwise. */
export const MAYA: Actor = {
  id: "act_0193f2a4c1d27702",
  kind: "person",
  displayName: "Maya Chen",
  color: "#0090ff",
};

/** Another person editing the same project. */
export const JONAS: Actor = {
  id: "act_0193f2a4c1d27703",
  kind: "person",
  displayName: "Jonas Berg",
  color: "#30a46c",
};

/** A Codex agent. */
export const AMBER_FALCON: Actor = {
  id: "act_0193f2a4c1d27701",
  kind: "agent",
  displayName: "Amber Falcon",
  color: "#e5484d",
  agent: {
    sessionId: "ses_0193f2a4c1d27801",
    client: { name: "codex-mcp-client", version: "0.98.0" },
    clientKind: "codex",
    model: "gpt-6.3-astra",
    reasoningEffort: "high",
  },
};

/** A Claude Code agent. */
export const COBALT_HERON: Actor = {
  id: "act_0193f2a4c1d27704",
  kind: "agent",
  displayName: "Cobalt Heron",
  color: "#8e4ec6",
  agent: {
    sessionId: "ses_0193f2a4c1d27802",
    client: { name: "claude-code", version: "2.1.0" },
    clientKind: "claudeCode",
    model: "claude-sonnet-4-5",
    reasoningEffort: "medium",
  },
};

const SYSTEM: Actor = {
  id: "act_0193f2a4c1d27700",
  kind: "system",
  displayName: "Delight",
  color: "#8b8d98",
};

const TIME = "2026-12-17T09:00:00Z";

interface MockSubscription {
  subscription: Subscription;
  seq: number;
}

/** What a commit produced, before it is published. */
interface Commit {
  result: WriteResult;
  changes: Map<ArtboardId, Change[]>;
  cursor?: CursorTarget;
}

type Outcome =
  { ok: true; commit: Commit } | { ok: false; error: ProtocolError };

/** A message the server received, with the connection it came on. */
export interface ReceivedMessage {
  connection: number;
  message: ClientMessage;
}

const NOT_CHECKED = "Not checked by the mock server.";

/** One client connection to the mock server. */
export class MockConnection {
  readonly id: number;
  actor: Actor;
  readonly subscriptions = new Map<SubscriptionId, MockSubscription>();
  closed = false;
  readonly clientSide: SyncSocket;

  private readonly server: MockSyncServer;
  private readonly handlers: SyncSocketHandlers;

  constructor(
    server: MockSyncServer,
    id: number,
    actor: Actor,
    handlers: SyncSocketHandlers,
  ) {
    this.server = server;
    this.id = id;
    this.actor = actor;
    this.handlers = handlers;
    this.clientSide = {
      send: (data) => {
        if (this.closed) {
          return;
        }
        queueMicrotask(() => {
          if (!this.closed) {
            server.receive(this, data);
          }
        });
      },
      close: () => this.close(),
    };
  }

  /** Opens the connection from the server side. */
  open(): void {
    if (!this.closed) {
      this.handlers.onOpen();
    }
  }

  /** Sends a message to the client, after anything already queued. */
  deliver(message: ServerMessage): void {
    if (this.closed) {
      return;
    }
    const data = JSON.stringify(message);
    queueMicrotask(() => {
      if (!this.closed) {
        this.handlers.onMessage(data);
      }
    });
  }

  /** Drops the connection; frames still queued are lost. */
  close(): void {
    if (this.closed) {
      return;
    }
    this.closed = true;
    this.server.forget(this);
    queueMicrotask(() => this.handlers.onClose({ code: 1006 }));
  }
}

export interface MockSyncServerOptions {
  /** The actor each new connection signs in as. */
  actorForConnection?: (index: number) => Actor;
  generation?: number;
}

/** An in-memory runtime that speaks the sync protocol. */
export class MockSyncServer {
  readonly projectId = MOCK_PROJECT_ID;
  project: Project;
  readonly pages = new Map<string, Page>();
  readonly artboards = new Map<ArtboardId, Artboard>();
  readonly nodes = new Map<ArtboardId, Map<NodeId, Node>>();
  readonly presence = new Map<string, PresenceState>();
  /** Every message the server received, in order. */
  readonly received: ReceivedMessage[] = [];
  /** Open connections. */
  connections: MockConnection[] = [];
  /** Connections ever opened. */
  connectionCount = 0;
  /** When true, the next client write commits, then the socket drops. */
  dropBeforeNextAck = false;
  /** When true, refuse new connections, as a server that is down would. */
  refuseConnections = false;

  private readonly committed = new Map<
    OperationId,
    { content: string; result: WriteResult }
  >();
  private readonly actorForConnection: (index: number) => Actor;
  private skipNextSeq = false;
  private orderCounter = 0;

  constructor(options: MockSyncServerOptions = {}) {
    this.actorForConnection = options.actorForConnection ?? (() => MAYA);
    this.project = {
      id: MOCK_PROJECT_ID,
      name: "Acme Billing",
      formatVersion: 1,
      generation: options.generation ?? 1,
      documentRevision: 1,
      libraryRevision: 1,
      createdAt: TIME,
      updatedAt: TIME,
    };
    this.pages.set(MOCK_PAGE_ID, {
      id: MOCK_PAGE_ID,
      name: "Billing",
      order: "a0",
    });
  }

  /** Pass to SyncClient as `socketFactory`. */
  readonly socketFactory: SyncSocketFactory = (_url, handlers) => {
    const index = this.connectionCount;
    this.connectionCount += 1;
    const connection = new MockConnection(
      this,
      index,
      this.actorForConnection(index),
      handlers,
    );
    if (this.refuseConnections) {
      connection.close();
      return connection.clientSide;
    }
    this.connections.push(connection);
    queueMicrotask(() => connection.open());
    return connection.clientSide;
  };

  // Seeding.

  /** Adds an artboard without publishing anything. */
  addArtboard(id: ArtboardId, name = "Billing settings / Desktop"): Artboard {
    const artboard: Artboard = {
      id,
      pageId: MOCK_PAGE_ID,
      name,
      order: this.nextOrder(),
      x: 0,
      y: 0,
      width: 1280,
      height: 960,
      revision: 1,
      modes: {},
      locked: false,
    };
    this.artboards.set(id, artboard);
    this.nodes.set(id, new Map());
    return artboard;
  }

  /** Adds a node without publishing anything. */
  addNode(
    artboardId: ArtboardId,
    fields: Partial<Node> & { id: NodeId; name: string },
  ): Node {
    const node: Node = {
      artboardId,
      order: this.nextOrder(),
      kind: "frame",
      visible: true,
      locked: false,
      props: {},
      lastEditedRevision: 0,
      ...fields,
    };
    this.nodeMap(artboardId).set(node.id, node);
    return node;
  }

  nodeCount(artboardId: ArtboardId): number {
    return this.nodeMap(artboardId).size;
  }

  node(nodeId: NodeId): Node | undefined {
    for (const nodes of this.nodes.values()) {
      const node = nodes.get(nodeId);
      if (node) {
        return node;
      }
    }
    return undefined;
  }

  /** Messages of one type the server received. */
  receivedOfType<T extends ClientMessage["type"]>(
    type: T,
  ): Array<Extract<ClientMessage, { type: T }>> {
    return this.received
      .map((entry) => entry.message)
      .filter(
        (message): message is Extract<ClientMessage, { type: T }> =>
          message.type === type,
      );
  }

  // Misbehaving on purpose.

  /** Makes the next patch on every subscription skip one sequence number. */
  skipSeq(): void {
    this.skipNextSeq = true;
  }

  /** Tells every client to resync each subscription of `kind`. */
  requireResync(kind: Subscription["kind"], reason: "behind" = "behind"): void {
    for (const connection of this.connections) {
      for (const [subscriptionId, sub] of connection.subscriptions) {
        if (sub.subscription.kind === kind) {
          connection.deliver({
            type: "resyncRequired",
            subscriptionId,
            reason,
          });
        }
      }
    }
  }

  /** Drops every connection. */
  disconnectAll(): void {
    for (const connection of [...this.connections]) {
      connection.close();
    }
  }

  /** Restores a checkpoint: advances the generation and tells every client. */
  restore(): void {
    this.project = {
      ...this.project,
      generation: this.project.generation + 1,
    };
    for (const connection of this.connections) {
      connection.subscriptions.clear();
      connection.deliver({
        type: "generationChanged",
        projectId: this.projectId,
        generation: this.project.generation,
        actorId: SYSTEM.id,
      });
    }
  }

  /**
   * Commits ops as another actor against the current revisions and
   * publishes them. An agent's presence goes out before its patches.
   */
  remoteWrite(
    actor: Actor,
    ops: OpInput[],
    label = "Editing",
  ): WriteResult | ProtocolError {
    const parsed = ops.map((op) => OpSchema.parse(op));
    const artboards: Record<string, number> = {};
    for (const op of parsed) {
      for (const artboardId of this.artboardsOf(op)) {
        const artboard = this.artboards.get(artboardId);
        if (artboard) {
          artboards[artboardId] = artboard.revision;
        }
      }
    }
    const request: WriteRequest = {
      projectId: this.projectId,
      operationId: `op_remote${this.nextOrder()}`,
      expect: { generation: this.project.generation, artboards },
      ops: parsed,
      dryRun: false,
      label,
    };
    const outcome = this.commit(actor, request);
    if (!outcome.ok) {
      return outcome.error;
    }
    this.publish(actor, request, outcome.commit);
    return outcome.commit.result;
  }

  // Protocol.

  /** Handles one frame from a client. */
  receive(connection: MockConnection, data: string): void {
    const parsed = ClientMessageSchema.safeParse(JSON.parse(data));
    if (!parsed.success) {
      connection.deliver({
        type: "error",
        error: { code: "invalid_request", message: parsed.error.message },
      });
      return;
    }
    const message = parsed.data;
    this.received.push({ connection: connection.id, message });
    switch (message.type) {
      case "hello":
        connection.deliver({
          type: "welcome",
          protocolVersion: PROTOCOL_VERSION,
          sessionId: `ws_${connection.id}`,
          actor: connection.actor,
          serverTime: TIME,
          limits: {
            maxMessageBytes: 1_048_576,
            maxOpsPerBatch: 500,
            maxQueuedPatches: 256,
            presenceTtlMs: 30_000,
          },
        });
        return;
      case "subscribe": {
        const subscriptionId = newSubscriptionId();
        const seq = 100;
        connection.subscriptions.set(subscriptionId, {
          subscription: message.subscription,
          seq,
        });
        connection.deliver({
          type: "subscribed",
          requestId: message.requestId,
          subscriptionId,
          seq,
          generation: this.project.generation,
          snapshot: this.snapshot(message.subscription),
        });
        return;
      }
      case "unsubscribe":
        connection.subscriptions.delete(message.subscriptionId);
        return;
      case "resync": {
        const sub = connection.subscriptions.get(message.subscriptionId);
        if (!sub) {
          connection.deliver({
            type: "error",
            error: { code: "not_found", message: "No such subscription." },
          });
          return;
        }
        connection.deliver({
          type: "subscribed",
          requestId: `resync-${message.subscriptionId}`,
          subscriptionId: message.subscriptionId,
          seq: sub.seq,
          generation: this.project.generation,
          snapshot: this.snapshot(sub.subscription),
        });
        return;
      }
      case "write":
        this.handleWrite(connection, message.requestId, message.request);
        return;
      case "presence": {
        const state: PresenceState = {
          actor: connection.actor,
          ...message.update,
          activity: "idle",
          updatedAt: TIME,
        };
        this.presence.set(connection.actor.id, state);
        this.broadcastPresence(state);
        return;
      }
      case "ping":
        connection.deliver({ type: "pong", t: message.t });
        return;
    }
  }

  /** Removes a closed connection. */
  forget(connection: MockConnection): void {
    this.connections = this.connections.filter((other) => other !== connection);
  }

  private handleWrite(
    connection: MockConnection,
    requestId: string,
    request: WriteRequest,
  ): void {
    const content = JSON.stringify(request);
    const prior = this.committed.get(request.operationId);
    if (prior) {
      if (prior.content === content) {
        connection.deliver({
          type: "writeAccepted",
          requestId,
          result: { ...prior.result, replayed: true },
        });
      } else {
        connection.deliver({
          type: "error",
          requestId,
          error: {
            code: "operation_id_reused",
            message: "This operation ID was used for a different write.",
          },
        });
      }
      return;
    }
    const outcome = this.commit(connection.actor, request);
    if (!outcome.ok) {
      connection.deliver({ type: "error", requestId, error: outcome.error });
      return;
    }
    this.committed.set(request.operationId, {
      content,
      result: outcome.commit.result,
    });
    this.publish(connection.actor, request, outcome.commit);
    if (this.dropBeforeNextAck) {
      // The patches above still reach the client; the ack never does.
      this.dropBeforeNextAck = false;
      queueMicrotask(() => connection.close());
      return;
    }
    connection.deliver({
      type: "writeAccepted",
      requestId,
      result: outcome.commit.result,
    });
  }

  private current() {
    const artboards: Record<string, number> = {};
    for (const [id, artboard] of this.artboards) {
      artboards[id] = artboard.revision;
    }
    return {
      generation: this.project.generation,
      documentRevision: this.project.documentRevision,
      libraryRevision: this.project.libraryRevision,
      artboards,
    };
  }

  private checkExpectations(expect: Expectations): ProtocolError | undefined {
    if (expect.generation !== this.project.generation) {
      return {
        code: "stale_generation",
        message: "A checkpoint was restored since the read.",
        current: this.current(),
      };
    }
    for (const [artboardId, revision] of Object.entries(expect.artboards)) {
      const artboard = this.artboards.get(artboardId);
      if (!artboard) {
        return { code: "not_found", message: `No artboard ${artboardId}.` };
      }
      if (artboard.revision !== revision) {
        return {
          code: "stale_revision",
          message: `${artboard.name} is at revision ${artboard.revision}, but the batch expected ${revision}.`,
          path: `expect.artboards.${artboardId}`,
          current: this.current(),
        };
      }
    }
    return undefined;
  }

  /** Applies node ops atomically. */
  private commit(actor: Actor, request: WriteRequest): Outcome {
    const stale = this.checkExpectations(request.expect);
    if (stale) {
      return { ok: false, error: stale };
    }
    const working = new Map<ArtboardId, Map<NodeId, Node>>();
    const touched = new Map<ArtboardId, Set<NodeId>>();
    const removed = new Map<ArtboardId, Set<NodeId>>();
    const created: NodeId[] = [];
    const mapFor = (artboardId: ArtboardId) => {
      let map = working.get(artboardId);
      if (!map) {
        map = new Map(this.nodeMap(artboardId));
        working.set(artboardId, map);
      }
      return map;
    };
    const mark = (
      into: Map<ArtboardId, Set<NodeId>>,
      artboardId: ArtboardId,
      nodeId: NodeId,
    ) => {
      const set = into.get(artboardId) ?? new Set<NodeId>();
      set.add(nodeId);
      into.set(artboardId, set);
    };
    const context = { mapFor, mark, touched, removed, created };
    for (const [index, op] of request.ops.entries()) {
      const error = this.applyOp(op, context);
      if (error) {
        return { ok: false, error: { ...error, opIndex: index } };
      }
    }
    const cursor = firstTarget(touched) ?? firstTarget(removed);
    const changes = new Map<ArtboardId, Change[]>();
    const artboardRevisions: Record<string, number> = {};
    for (const [artboardId, map] of working) {
      const previous = this.artboards.get(artboardId);
      if (!previous) {
        continue;
      }
      const revision = previous.revision + 1;
      const artboard: Artboard = {
        ...previous,
        revision,
        lastEditedBy: actor.id,
      };
      this.artboards.set(artboardId, artboard);
      artboardRevisions[artboardId] = revision;
      const list: Change[] = [];
      for (const nodeId of touched.get(artboardId) ?? []) {
        const node = map.get(nodeId);
        if (node) {
          const stamped: Node = {
            ...node,
            lastEditedBy: actor.id,
            lastEditedRevision: revision,
          };
          map.set(nodeId, stamped);
          list.push({ type: "nodeUpserted", node: stamped });
        }
      }
      for (const nodeId of removed.get(artboardId) ?? []) {
        list.push({ type: "nodeRemoved", id: nodeId });
      }
      list.push({ type: "artboardUpserted", artboard });
      changes.set(artboardId, list);
      this.nodes.set(artboardId, map);
    }
    const result: WriteResult = {
      projectId: this.projectId,
      operationId: request.operationId,
      actorId: actor.id,
      generation: this.project.generation,
      documentRevision: this.project.documentRevision,
      libraryRevision: this.project.libraryRevision,
      artboards: artboardRevisions,
      created: created.map((id) => ({ kind: "node" as const, id })),
      checks: {
        structure: { status: "passed" },
        shadcn: { status: "skipped", reason: NOT_CHECKED },
        visual: { status: "skipped", reason: NOT_CHECKED },
      },
      replayed: false,
      link: `/p/${this.projectId}`,
    };
    return { ok: true, commit: { result, changes, cursor } };
  }

  private applyOp(
    op: Op,
    context: {
      mapFor: (artboardId: ArtboardId) => Map<NodeId, Node>;
      mark: (
        into: Map<ArtboardId, Set<NodeId>>,
        artboardId: ArtboardId,
        nodeId: NodeId,
      ) => void;
      touched: Map<ArtboardId, Set<NodeId>>;
      removed: Map<ArtboardId, Set<NodeId>>;
      created: NodeId[];
    },
  ): ProtocolError | undefined {
    switch (op.op) {
      case "insertNodes": {
        const { artboardId } = op.parent;
        if (!this.artboards.has(artboardId)) {
          return { code: "not_found", message: `No artboard ${artboardId}.` };
        }
        const map = context.mapFor(artboardId);
        for (const fresh of op.nodes) {
          const id = fresh.id ?? newNodeId();
          if (map.has(id)) {
            return { code: "invalid_op", message: `Node ${id} exists.` };
          }
          const node: Node = {
            id,
            artboardId,
            order: this.nextOrder(),
            kind: fresh.kind,
            name: fresh.name,
            visible: true,
            locked: false,
            props: fresh.props,
            lastEditedRevision: 0,
          };
          const parentId = fresh.parentId ?? op.parent.nodeId;
          if (parentId !== undefined) node.parentId = parentId;
          if (fresh.instance !== undefined) node.instance = fresh.instance;
          if (fresh.slot !== undefined) node.slot = fresh.slot;
          map.set(id, node);
          context.created.push(id);
          context.mark(context.touched, artboardId, id);
        }
        return undefined;
      }
      case "patchNode": {
        const found = this.locate(op.nodeId, context.mapFor);
        if (!found) {
          return { code: "not_found", message: `No node ${op.nodeId}.` };
        }
        const { map, node } = found;
        const props = { ...node.props, ...op.set };
        for (const key of op.unset) {
          delete props[key];
        }
        const next: Node = { ...node, props };
        if (op.name !== undefined) next.name = op.name;
        if (op.visible !== undefined) next.visible = op.visible;
        if (op.locked !== undefined) next.locked = op.locked;
        map.set(node.id, next);
        context.mark(context.touched, node.artboardId, node.id);
        return undefined;
      }
      case "deleteNodes": {
        for (const nodeId of op.nodeIds) {
          const found = this.locate(nodeId, context.mapFor);
          if (!found) {
            return { code: "not_found", message: `No node ${nodeId}.` };
          }
          const doomed = [nodeId];
          while (doomed.length > 0) {
            const id = doomed.pop();
            if (id === undefined) break;
            found.map.delete(id);
            context.touched.get(found.node.artboardId)?.delete(id);
            context.mark(context.removed, found.node.artboardId, id);
            for (const child of found.map.values()) {
              if (child.parentId === id) doomed.push(child.id);
            }
          }
        }
        return undefined;
      }
      default:
        return {
          code: "invalid_op",
          message: `The mock server does not apply ${op.op}.`,
        };
    }
  }

  private locate(
    nodeId: NodeId,
    mapFor: (artboardId: ArtboardId) => Map<NodeId, Node>,
  ): { map: Map<NodeId, Node>; node: Node } | undefined {
    for (const artboardId of this.nodes.keys()) {
      const map = mapFor(artboardId);
      const node = map.get(nodeId);
      if (node) {
        return { map, node };
      }
    }
    return undefined;
  }

  private publish(actor: Actor, request: WriteRequest, commit: Commit): void {
    const { cursor } = commit;
    if (actor.kind === "agent" && cursor) {
      const state: PresenceState = {
        actor,
        pageId: MOCK_PAGE_ID,
        artboardId: cursor.artboardId,
        cursor,
        selection: [],
        activity: "writing",
        updatedAt: TIME,
      };
      if (request.label !== undefined) {
        state.label = request.label;
      }
      this.presence.set(actor.id, state);
      this.broadcastPresence(state);
    }
    for (const connection of this.connections) {
      for (const [subscriptionId, sub] of connection.subscriptions) {
        const changes = this.changesFor(sub.subscription, commit);
        if (changes.length === 0) {
          continue;
        }
        sub.seq += this.skipNextSeq ? 2 : 1;
        const revision =
          sub.subscription.kind === "artboard"
            ? (this.artboards.get(sub.subscription.artboardId)?.revision ?? 0)
            : this.project.documentRevision;
        const patch: Extract<ServerMessage, { type: "patch" }> = {
          type: "patch",
          subscriptionId,
          seq: sub.seq,
          generation: this.project.generation,
          revision,
          operationId: request.operationId,
          actorId: actor.id,
          changes,
        };
        if (cursor) {
          patch.cursor = cursor;
        }
        connection.deliver(patch);
      }
    }
    this.skipNextSeq = false;
  }

  private changesFor(subscription: Subscription, commit: Commit): Change[] {
    if (subscription.kind === "artboard") {
      return commit.changes.get(subscription.artboardId) ?? [];
    }
    if (subscription.kind === "outline") {
      const changes: Change[] = [];
      for (const artboardId of commit.changes.keys()) {
        const artboard = this.artboards.get(artboardId);
        if (artboard) {
          changes.push({ type: "artboardUpserted", artboard });
        }
      }
      return changes;
    }
    return [];
  }

  private broadcastPresence(state: PresenceState): void {
    for (const connection of this.connections) {
      for (const sub of connection.subscriptions.values()) {
        if (sub.subscription.kind === "presence") {
          connection.deliver({
            type: "presenceUpserted",
            projectId: this.projectId,
            state,
          });
        }
      }
    }
  }

  private snapshot(subscription: Subscription): Snapshot {
    switch (subscription.kind) {
      case "outline":
        return {
          kind: "outline",
          project: this.project,
          pages: [...this.pages.values()],
          artboards: [...this.artboards.values()],
        };
      case "library":
        return {
          kind: "library",
          library: {
            revision: this.project.libraryRevision,
            collections: [],
            variables: [],
            components: [],
            assets: [],
          },
          policy: { enforcement: "guided", rules: [] },
          exceptions: [],
        };
      case "artboard": {
        const artboard = this.artboards.get(subscription.artboardId);
        if (!artboard) {
          throw new Error(`No artboard ${subscription.artboardId}.`);
        }
        return {
          kind: "artboard",
          artboard,
          nodes: [...this.nodeMap(subscription.artboardId).values()],
        };
      }
      case "presence":
        return { kind: "presence", presence: [...this.presence.values()] };
      case "issues":
        return { kind: "issues", issues: [] };
    }
  }

  private artboardsOf(op: Op): ArtboardId[] {
    switch (op.op) {
      case "insertNodes":
      case "insertTsx":
        return [op.parent.artboardId];
      case "patchNode": {
        const node = this.node(op.nodeId);
        return node ? [node.artboardId] : [];
      }
      case "deleteNodes":
        return op.nodeIds.flatMap((nodeId) => {
          const node = this.node(nodeId);
          return node ? [node.artboardId] : [];
        });
      default:
        return [];
    }
  }

  private nodeMap(artboardId: ArtboardId): Map<NodeId, Node> {
    let map = this.nodes.get(artboardId);
    if (!map) {
      map = new Map();
      this.nodes.set(artboardId, map);
    }
    return map;
  }

  private nextOrder(): string {
    this.orderCounter += 1;
    return `a${this.orderCounter.toString(36).padStart(6, "0")}`;
  }
}

/** A node cursor on the first node in a set of touched nodes. */
function firstTarget(
  nodes: Map<ArtboardId, Set<NodeId>>,
): CursorTarget | undefined {
  for (const [artboardId, ids] of nodes) {
    for (const nodeId of ids) {
      return { kind: "node", artboardId, nodeId };
    }
  }
  return undefined;
}
