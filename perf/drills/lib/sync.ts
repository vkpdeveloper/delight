// A live-sync client for /ws that mirrors artboards the way the editor does:
// a snapshot from `subscribed`, then patches in `seq` order, a `resync` on a
// gap or `resyncRequired`, and a new connection when the old one drops.

import type { Json } from "./mcp.ts";
import { canonical } from "./util.ts";

const PROTOCOL_VERSION = 1;

export type Counters = {
  connects: number;
  closes: number;
  snapshots: number;
  patches: number;
  changes: number;
  duplicatePatches: number;
  gaps: number;
  resyncRequired: number;
  resyncReasons: Record<string, number>;
  resyncsSent: number;
  generationChanged: number;
  errors: number;
  lastError?: string;
};

type Mirror = {
  artboardId: string;
  subscriptionId?: string;
  seq: number;
  /** The subscription's scope revision after the last snapshot or patch. */
  revision: number;
  artboard: Json | null;
  nodes: Map<string, Json>;
  synced: boolean;
  resyncPending: boolean;
};

/** What a mirror holds, in a form two mirrors can be compared by. */
export type ArtboardState = {
  revision: number;
  artboard: string;
  nodes: Record<string, string>;
};

export type ViewerState = {
  connected: boolean;
  synced: boolean;
  counters: Counters;
  artboards: Record<string, ArtboardState>;
};

export class SyncViewer {
  readonly counters: Counters = {
    connects: 0,
    closes: 0,
    snapshots: 0,
    patches: 0,
    changes: 0,
    duplicatePatches: 0,
    gaps: 0,
    resyncRequired: 0,
    resyncReasons: {},
    resyncsSent: 0,
    generationChanged: 0,
    errors: 0,
  };
  private readonly mirrors = new Map<string, Mirror>();
  private readonly bySubscription = new Map<string, string>();
  private readonly requests = new Map<string, string>();
  private ws: WebSocket | null = null;
  private connected = false;
  private closed = false;
  private requestSeq = 0;
  private pinger: ReturnType<typeof setInterval> | null = null;

  constructor(
    readonly url: string,
    readonly projectId: string,
    artboardIds: string[],
    readonly clientId: string,
    /** Open a new connection when the server drops this one. */
    readonly reconnect: boolean,
  ) {
    for (const artboardId of artboardIds) {
      this.mirrors.set(artboardId, {
        artboardId,
        seq: 0,
        revision: -1,
        artboard: null,
        nodes: new Map(),
        synced: false,
        resyncPending: false,
      });
    }
  }

  start(): void {
    this.closed = false;
    this.connect();
    this.pinger = setInterval(
      () => this.send({ type: "ping", t: Date.now() }),
      10_000,
    );
  }

  close(): void {
    this.closed = true;
    if (this.pinger) clearInterval(this.pinger);
    this.ws?.close();
  }

  /** True once every artboard has a snapshot and no resync is waiting. */
  get synced(): boolean {
    return (
      this.connected &&
      [...this.mirrors.values()].every(
        (mirror) => mirror.synced && !mirror.resyncPending,
      )
    );
  }

  /** Resolves once synced, or rejects after `timeoutMs`. */
  async waitSynced(timeoutMs: number): Promise<void> {
    const deadline = Date.now() + timeoutMs;
    while (!this.synced) {
      if (Date.now() > deadline) {
        throw new Error(
          `the viewer did not sync within ${timeoutMs} ms (last error: ${this.counters.lastError ?? "none"})`,
        );
      }
      await Bun.sleep(20);
    }
  }

  state(): ViewerState {
    const artboards: Record<string, ArtboardState> = {};
    for (const mirror of this.mirrors.values()) {
      const nodes: Record<string, string> = {};
      for (const [id, node] of mirror.nodes) nodes[id] = canonical(node);
      artboards[mirror.artboardId] = {
        revision: mirror.revision,
        artboard: canonical(mirror.artboard),
        nodes,
      };
    }
    return {
      connected: this.connected,
      synced: this.synced,
      counters: {
        ...this.counters,
        resyncReasons: { ...this.counters.resyncReasons },
      },
      artboards,
    };
  }

  private connect(): void {
    const wsUrl = `${this.url.replace(/^http/, "ws")}/ws`;
    // Bun's WebSocket takes headers; the Origin is this server's own.
    const ws = new WebSocket(wsUrl, {
      headers: { Origin: this.url },
    } as unknown as string[]);
    this.ws = ws;
    ws.onopen = () => {
      this.send({
        type: "hello",
        protocolVersion: PROTOCOL_VERSION,
        clientId: this.clientId,
      });
    };
    ws.onmessage = (event) => {
      let message: Json;
      try {
        message = JSON.parse(String(event.data));
      } catch {
        this.counters.errors += 1;
        this.counters.lastError = "a message that is not JSON";
        return;
      }
      this.handle(message);
    };
    ws.onerror = () => {
      this.counters.lastError = "socket error";
    };
    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.connected = false;
      this.counters.closes += 1;
      for (const mirror of this.mirrors.values()) {
        mirror.synced = false;
        mirror.resyncPending = false;
        mirror.subscriptionId = undefined;
      }
      this.bySubscription.clear();
      this.requests.clear();
      if (this.reconnect && !this.closed) setTimeout(() => this.connect(), 250);
    };
  }

  private send(message: Json): void {
    const ws = this.ws;
    if (!ws || ws.readyState !== WebSocket.OPEN) return;
    try {
      ws.send(JSON.stringify(message));
    } catch (error) {
      this.counters.lastError = `send failed: ${String(error)}`;
    }
  }

  private handle(message: Json): void {
    switch (message.type) {
      case "welcome": {
        this.connected = true;
        this.counters.connects += 1;
        for (const mirror of this.mirrors.values()) {
          const requestId = `drill-${++this.requestSeq}`;
          this.requests.set(requestId, mirror.artboardId);
          this.send({
            type: "subscribe",
            requestId,
            subscription: {
              kind: "artboard",
              projectId: this.projectId,
              artboardId: mirror.artboardId,
            },
          });
        }
        return;
      }
      case "subscribed": {
        const snapshot = message.snapshot ?? {};
        const artboardId: string | undefined =
          (message.requestId && this.requests.get(message.requestId)) ||
          this.bySubscription.get(message.subscriptionId) ||
          snapshot.artboard?.id;
        if (message.requestId) this.requests.delete(message.requestId);
        const mirror = artboardId ? this.mirrors.get(artboardId) : undefined;
        if (!mirror) return;
        if (
          mirror.subscriptionId &&
          mirror.subscriptionId !== message.subscriptionId
        ) {
          this.bySubscription.delete(mirror.subscriptionId);
        }
        mirror.subscriptionId = message.subscriptionId;
        this.bySubscription.set(message.subscriptionId, mirror.artboardId);
        mirror.seq = message.seq;
        mirror.artboard = snapshot.artboard ?? null;
        mirror.revision = snapshot.artboard?.revision ?? -1;
        mirror.nodes = new Map(
          (snapshot.nodes ?? []).map((node: Json) => [node.id, node]),
        );
        mirror.synced = true;
        mirror.resyncPending = false;
        this.counters.snapshots += 1;
        return;
      }
      case "patch": {
        const artboardId = this.bySubscription.get(message.subscriptionId);
        const mirror = artboardId ? this.mirrors.get(artboardId) : undefined;
        if (!mirror?.synced || mirror.resyncPending) return;
        if (message.seq <= mirror.seq) {
          this.counters.duplicatePatches += 1;
          return;
        }
        if (message.seq !== mirror.seq + 1) {
          this.counters.gaps += 1;
          this.resync(mirror);
          return;
        }
        this.counters.patches += 1;
        for (const change of message.changes ?? []) {
          this.counters.changes += 1;
          apply(mirror, change);
        }
        mirror.seq = message.seq;
        mirror.revision = message.revision;
        return;
      }
      case "resyncRequired": {
        this.counters.resyncRequired += 1;
        const reason = String(message.reason ?? "unknown");
        this.counters.resyncReasons[reason] =
          (this.counters.resyncReasons[reason] ?? 0) + 1;
        const artboardId = this.bySubscription.get(message.subscriptionId);
        const mirror = artboardId ? this.mirrors.get(artboardId) : undefined;
        if (mirror) this.resync(mirror);
        return;
      }
      case "generationChanged": {
        this.counters.generationChanged += 1;
        for (const mirror of this.mirrors.values()) this.resync(mirror);
        return;
      }
      case "error": {
        this.counters.errors += 1;
        this.counters.lastError = `${message.error?.code}: ${message.error?.message}`;
        return;
      }
      default:
        return;
    }
  }

  private resync(mirror: Mirror): void {
    if (!mirror.subscriptionId) return;
    mirror.resyncPending = true;
    this.counters.resyncsSent += 1;
    this.send({ type: "resync", subscriptionId: mirror.subscriptionId });
  }
}

function apply(mirror: Mirror, change: Json): void {
  switch (change.type) {
    case "artboardUpserted":
      if (change.artboard?.id === mirror.artboardId)
        mirror.artboard = change.artboard;
      return;
    case "artboardRemoved":
      if (change.id === mirror.artboardId) {
        mirror.artboard = null;
        mirror.nodes.clear();
      }
      return;
    case "nodeUpserted":
      if (
        change.node?.artboardId === undefined ||
        change.node.artboardId === mirror.artboardId
      ) {
        mirror.nodes.set(change.node.id, change.node);
      } else {
        mirror.nodes.delete(change.node.id);
      }
      return;
    case "nodeRemoved":
      mirror.nodes.delete(change.id);
      return;
    default:
      return;
  }
}

/** A fresh read: a new connection's snapshots of the same artboards. */
export async function freshRead(
  url: string,
  projectId: string,
  artboardIds: string[],
): Promise<Record<string, ArtboardState>> {
  const viewer = new SyncViewer(
    url,
    projectId,
    artboardIds,
    `drill-fresh-${Date.now()}`,
    false,
  );
  viewer.start();
  try {
    await viewer.waitSynced(30_000);
    return viewer.state().artboards;
  } finally {
    viewer.close();
  }
}

/** The differences between two mirrors of the same artboards, at most `limit`. */
export function differences(
  seen: Record<string, ArtboardState>,
  fresh: Record<string, ArtboardState>,
  limit = 12,
): string[] {
  const out: string[] = [];
  const add = (line: string) => {
    if (out.length < limit) out.push(line);
  };
  for (const [artboardId, want] of Object.entries(fresh)) {
    const got = seen[artboardId];
    if (!got) {
      add(`${artboardId}: missing from the viewer`);
      continue;
    }
    if (got.revision !== want.revision) {
      add(
        `${artboardId}: viewer at revision ${got.revision}, fresh read at ${want.revision}`,
      );
    }
    if (got.artboard !== want.artboard)
      add(`${artboardId}: the artboard record differs`);
    for (const [id, node] of Object.entries(want.nodes)) {
      if (!(id in got.nodes))
        add(`${artboardId}: node ${id} is missing from the viewer`);
      else if (got.nodes[id] !== node) add(`${artboardId}: node ${id} differs`);
    }
    for (const id of Object.keys(got.nodes)) {
      if (!(id in want.nodes))
        add(
          `${artboardId}: node ${id} is in the viewer but not in a fresh read`,
        );
    }
  }
  return out;
}

export function nodeCount(state: Record<string, ArtboardState>): number {
  return Object.values(state).reduce(
    (sum, artboard) => sum + Object.keys(artboard.nodes).length,
    0,
  );
}
