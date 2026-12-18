// One open project: the sync client, presence, the actor directory, the
// canvas mirror and everything that turns runtime messages into what the
// editor draws. The React side reads it through `useLiveSession`.

import { type CanvasStore, createCanvasStore } from "@delight/canvas";
import type {
  ActorId,
  Artboard,
  ArtboardId,
  Library,
  Node,
  NodeId,
  Op,
  OperationId,
  Page,
  PageId,
  Patch,
  ProtocolError,
  WriteResult,
} from "@delight/protocol";
import {
  type OpInput,
  SyncClient,
  type SyncEvent,
  type SyncState,
  type WriteHandle,
} from "@delight/sync-client";
import {
  createPresenceStore,
  type PresenceStoreController,
} from "@/features/presence";
import { compareOrder } from "@/features/preview/tree";
import { readableError } from "@/lib/readable-error";
import { ActorDirectory } from "./actors";
import { CanvasMirror, type MirrorPage } from "./canvas-mirror";
import { EMPTY_LIBRARY, toLibrary } from "./library";
import { type OverlayView, opsArtboards, overlayArtboard } from "./overlay";
import { Tombstones } from "./tombstones";

export interface LiveView {
  pages: readonly Page[];
  artboards: ReadonlyMap<ArtboardId, Artboard>;
  nodes: ReadonlyMap<ArtboardId, ReadonlyMap<NodeId, Node>>;
  library: Library;
}

export type Notice = { message: string; tone: "default" | "error" };

/** A write this person sent, for undo. */
export interface SentWrite {
  handle: WriteHandle;
  ops: readonly Op[];
  label: string;
  /** The view just before it was sent. */
  before: LiveView;
}

type Released = OverlayView;

const EMPTY_NODES: ReadonlyMap<NodeId, Node> = new Map();

/** The runtime's WebSocket address for the page the editor was served from. */
export function defaultSocketUrl(): string {
  const { protocol, host } = window.location;
  return `${protocol === "https:" ? "wss" : "ws"}://${host}/ws`;
}

function byOrder<T extends { order: string; id: string }>(a: T, b: T): number {
  const order = compareOrder(a.order, b.order);
  return order !== 0 ? order : compareOrder(a.id, b.id);
}

export class LiveSession {
  readonly client: SyncClient;
  readonly presence: PresenceStoreController;
  readonly actors: ActorDirectory;
  readonly tombstones: Tombstones;
  readonly canvasStore: CanvasStore;
  readonly mirror: CanvasMirror;

  private released: Released = { artboards: new Map(), nodes: new Map() };
  private myOps = new Map<OperationId, Op[]>();
  private provisional = new Map<NodeId, OperationId>();
  private lastState: SyncState;
  private pageId: PageId | null = null;
  private pageWatches = new Map<ArtboardId, () => void>();
  private extraWatches = new Map<ArtboardId, () => void>();
  private dirty = new Set<ArtboardId>();
  private dirtyAll = false;
  private syncOrigin: ActorId | null = null;
  private syncQueued = false;
  private listeners = new Set<() => void>();
  private noticeListeners = new Set<(notice: Notice) => void>();
  private version = 0;
  private overlayCache: {
    state: SyncState;
    pending: SyncState["pendingWrites"];
    view: LiveView;
  } | null = null;
  private canvasOverlay: {
    released: Released;
    pending: SyncState["pendingWrites"];
    view: OverlayView;
  } | null = null;
  private disposers: (() => void)[] = [];
  private started = false;

  constructor(
    readonly projectId: string,
    url = defaultSocketUrl(),
  ) {
    this.client = new SyncClient({ url, projectId });
    this.presence = createPresenceStore();
    this.actors = new ActorDirectory(projectId);
    this.tombstones = new Tombstones(projectId);
    this.canvasStore = createCanvasStore();
    this.mirror = new CanvasMirror(this.canvasStore);
    this.lastState = this.client.getSnapshot();
  }

  // ---- lifecycle

  start(): void {
    if (this.started) return;
    this.started = true;
    this.disposers.push(this.client.onEvent((event) => this.onEvent(event)));
    this.disposers.push(
      this.client.subscribe(() => {
        const state = this.client.getSnapshot();
        const previous = this.lastState;
        this.lastState = state;
        if (state.actor && state.actor !== previous.actor) {
          this.actors.remember(state.actor);
        }
        if (state.pendingWrites !== previous.pendingWrites) {
          this.markDirty("all", null);
        }
        this.bump();
      }),
    );
    this.disposers.push(this.client.watch({ kind: "outline" }));
    this.disposers.push(this.client.watch({ kind: "library" }));
    this.disposers.push(this.client.watch({ kind: "presence" }));
    if (typeof document !== "undefined") {
      const onVisibility = () =>
        this.client.setVisible(document.visibilityState !== "hidden");
      document.addEventListener("visibilitychange", onVisibility);
      this.disposers.push(() =>
        document.removeEventListener("visibilitychange", onVisibility),
      );
    }
    if (typeof window !== "undefined") {
      const onBeforeUnload = (event: BeforeUnloadEvent) => {
        this.tombstones.flush();
        this.client.handleBeforeUnload(event);
      };
      window.addEventListener("beforeunload", onBeforeUnload);
      this.disposers.push(() =>
        window.removeEventListener("beforeunload", onBeforeUnload),
      );
    }
    this.client.connect();
  }

  dispose(): void {
    for (const dispose of this.disposers.splice(0)) dispose();
    for (const release of this.pageWatches.values()) release();
    for (const release of this.extraWatches.values()) release();
    this.pageWatches.clear();
    this.extraWatches.clear();
    this.presence.dispose();
    this.tombstones.flush();
    this.client.dispose();
    this.listeners.clear();
    this.noticeListeners.clear();
  }

  /** Tries the connection again now, rather than waiting for the backoff. */
  reconnect(): void {
    this.client.close();
    this.client.connect();
  }

  // ---- subscriptions for React

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getVersion = (): number => this.version;

  onNotice(listener: (notice: Notice) => void): () => void {
    this.noticeListeners.add(listener);
    return () => {
      this.noticeListeners.delete(listener);
    };
  }

  private notice(message: string, tone: Notice["tone"] = "default"): void {
    for (const listener of [...this.noticeListeners])
      listener({ message, tone });
  }

  private bumpQueued = false;

  /** Tells React once per frame at most; agents can write many times a frame. */
  private bump(): void {
    if (this.bumpQueued) return;
    this.bumpQueued = true;
    const run = () => {
      this.bumpQueued = false;
      this.version += 1;
      for (const listener of [...this.listeners]) listener();
    };
    if (typeof requestAnimationFrame === "function") {
      requestAnimationFrame(run);
      // Hidden tabs get no frames; don't let the panels fall behind.
      setTimeout(() => {
        if (this.bumpQueued) run();
      }, 250);
    } else setTimeout(run, 0);
  }

  get state(): SyncState {
    return this.client.getSnapshot();
  }

  /** This person, once the runtime has said who they are. */
  get selfActorId(): ActorId | undefined {
    return this.state.actor?.id;
  }

  // ---- the live view (committed state plus this person's pending writes)

  /** Ops of every write that hasn't settled, oldest first. */
  private pendingOps(pending: SyncState["pendingWrites"]): Op[] {
    const ops: Op[] = [];
    for (const write of pending) {
      const mine = this.myOps.get(write.operationId);
      if (mine) ops.push(...mine);
      else if (write.request && !write.request.dryRun) {
        ops.push(...(write.request.ops as Op[]));
      }
    }
    return ops;
  }

  private overlay(base: OverlayView, ops: readonly Op[]): OverlayView {
    if (ops.length === 0) return base;
    // New artboards first, so ops inside them have somewhere to land.
    let created: Map<ArtboardId, Artboard> | undefined;
    let count = 0;
    for (const op of ops) {
      if (op.op !== "createArtboard" || !op.id || base.artboards.has(op.id)) {
        continue;
      }
      count += 1;
      created ??= new Map(base.artboards);
      created.set(op.id, {
        id: op.id,
        pageId: op.pageId,
        name: op.name,
        order: `~pending${String(count).padStart(4, "0")}`,
        x: op.x,
        y: op.y,
        width: op.width,
        height: op.height,
        revision: 0,
        modes: op.modes ?? {},
        locked: false,
      });
    }
    if (created) base = { artboards: created, nodes: base.nodes };
    const touched = opsArtboards(ops, base);
    if (touched.size === 0) return base;
    const artboards = new Map(base.artboards);
    const nodes = new Map(base.nodes);
    for (const id of touched) {
      const result = overlayArtboard(
        base.artboards.get(id),
        base.nodes.get(id),
        ops,
      );
      if (result.artboard) artboards.set(id, result.artboard);
      else artboards.delete(id);
      if (result.nodes) nodes.set(id, result.nodes);
    }
    return { artboards, nodes };
  }

  /** What the panels show: the project with pending writes drawn in. */
  view(): LiveView {
    const state = this.state;
    const cached = this.overlayCache;
    if (
      cached &&
      cached.state === state &&
      cached.pending === state.pendingWrites
    ) {
      return cached.view;
    }
    const overlaid = this.overlay(
      { artboards: state.artboards, nodes: state.nodes },
      this.pendingOps(state.pendingWrites),
    );
    const view: LiveView = {
      pages: [...state.pages.values()].sort(byOrder),
      artboards: overlaid.artboards,
      nodes: overlaid.nodes,
      library: state.library ? toLibrary(state.library) : EMPTY_LIBRARY,
    };
    this.overlayCache = { state, pending: state.pendingWrites, view };
    return view;
  }

  artboardsOnPage(pageId: PageId, view: LiveView = this.view()): Artboard[] {
    return [...view.artboards.values()]
      .filter((artboard) => artboard.pageId === pageId)
      .sort(byOrder);
  }

  findNode(nodeId: NodeId, view: LiveView = this.view()): Node | undefined {
    for (const nodes of view.nodes.values()) {
      const node = nodes.get(nodeId);
      if (node) return node;
    }
    return undefined;
  }

  // ---- the page on the canvas

  get currentPageId(): PageId | null {
    return this.pageId;
  }

  /** Shows a page: watches its artboards and loads the canvas. */
  setPage(pageId: PageId): void {
    if (this.pageId === pageId) {
      this.updatePageWatches();
      return;
    }
    this.pageId = pageId;
    this.updatePageWatches();
    this.mirror.load(this.canvasPage());
  }

  private updatePageWatches(): void {
    const pageId = this.pageId;
    const wanted = new Set(
      pageId
        ? [...this.state.artboards.values()]
            .filter((artboard) => artboard.pageId === pageId)
            .map((artboard) => artboard.id)
        : [],
    );
    for (const [id, release] of this.pageWatches) {
      if (!wanted.has(id)) {
        release();
        this.pageWatches.delete(id);
      }
    }
    for (const id of wanted) {
      if (!this.pageWatches.has(id)) {
        this.pageWatches.set(
          id,
          this.client.watch({ kind: "artboard", artboardId: id }),
        );
      }
    }
  }

  /** Watches artboards off the current page, for following a link. */
  watchArtboards(ids: readonly ArtboardId[]): void {
    for (const id of ids) {
      if (this.pageWatches.has(id) || this.extraWatches.has(id)) continue;
      this.extraWatches.set(
        id,
        this.client.watch({ kind: "artboard", artboardId: id }),
      );
    }
  }

  releaseExtraWatches(): void {
    for (const [id, release] of this.extraWatches) {
      if (!this.pageWatches.has(id)) release();
    }
    this.extraWatches.clear();
  }

  /** Whether an artboard's nodes have arrived. */
  hasNodes(artboardId: ArtboardId): boolean {
    for (const sub of this.state.subscriptions.values()) {
      if (
        sub.subscription.kind === "artboard" &&
        sub.subscription.artboardId === artboardId
      ) {
        return sub.status === "live";
      }
    }
    return false;
  }

  private canvasView(): OverlayView {
    const pending = this.state.pendingWrites;
    const cached = this.canvasOverlay;
    if (
      cached &&
      cached.released === this.released &&
      cached.pending === pending
    ) {
      return cached.view;
    }
    const view = this.overlay(this.released, this.pendingOps(pending));
    this.canvasOverlay = { released: this.released, pending, view };
    return view;
  }

  /** The page the canvas should show now. */
  canvasPage(): MirrorPage {
    const pageId = this.pageId ?? "";
    const view = this.canvasView();
    const page = this.state.pages.get(pageId);
    const artboards = [...view.artboards.values()]
      .filter((artboard) => artboard.pageId === pageId)
      .sort(byOrder);
    return {
      pageId,
      name: page?.name ?? "",
      artboards,
      nodes: (id) => view.nodes.get(id) ?? EMPTY_NODES,
      library: this.state.library
        ? toLibrary(this.state.library)
        : EMPTY_LIBRARY,
    };
  }

  private markDirty(target: ArtboardId | "all", actorId: ActorId | null): void {
    if (target === "all") this.dirtyAll = true;
    else this.dirty.add(target);
    if (actorId && actorId !== this.selfActorId) this.syncOrigin = actorId;
    if (this.syncQueued) return;
    this.syncQueued = true;
    queueMicrotask(() => this.flushCanvas());
  }

  /** Sends the canvas what changed since the last flush. */
  flushCanvas(): void {
    this.syncQueued = false;
    if (this.pageId === null) return;
    const dirty: ReadonlySet<ArtboardId> | "all" = this.dirtyAll
      ? "all"
      : new Set(this.dirty);
    const origin = this.syncOrigin
      ? ({ kind: "remote", actorId: this.syncOrigin } as const)
      : ({ kind: "local" } as const);
    this.dirty.clear();
    this.dirtyAll = false;
    this.syncOrigin = null;
    this.mirror.sync(
      this.canvasPage(),
      dirty,
      origin,
      new Set(this.provisional.keys()),
    );
  }

  // ---- runtime events

  private releaseArtboard(artboardId: ArtboardId, state: SyncState): void {
    const nodes = new Map(this.released.nodes);
    const current = state.nodes.get(artboardId);
    if (current) nodes.set(artboardId, current);
    else nodes.delete(artboardId);
    this.released = { artboards: state.artboards, nodes };
  }

  private recordRemovals(patch: Patch, before: SyncState): void {
    for (const change of patch.changes) {
      if (change.type === "nodeRemoved") {
        for (const [artboardId, nodes] of before.nodes) {
          const node = nodes.get(change.id);
          if (!node) continue;
          this.tombstones.record(node.id, {
            kind: "node",
            name: node.name,
            artboardId,
            parentId: node.parentId,
          });
          break;
        }
      } else if (change.type === "artboardRemoved") {
        const artboard = before.artboards.get(change.id);
        if (artboard) {
          this.tombstones.record(artboard.id, {
            kind: "artboard",
            name: artboard.name,
            pageId: artboard.pageId,
          });
        }
      } else if (change.type === "nodeUpserted") {
        this.tombstones.forget(change.node.id);
      } else if (change.type === "artboardUpserted") {
        this.tombstones.forget(change.artboard.id);
      }
    }
  }

  private onEvent(event: SyncEvent): void {
    const state = this.client.getSnapshot();
    const before = this.lastState;
    switch (event.type) {
      case "snapshot": {
        const snapshot = event.snapshot;
        if (snapshot.kind === "artboard") {
          this.releaseArtboard(snapshot.artboard.id, state);
          this.markDirty(snapshot.artboard.id, null);
        } else if (snapshot.kind === "outline") {
          this.released = { ...this.released, artboards: state.artboards };
          this.updatePageWatches();
          this.markDirty("all", null);
        } else if (snapshot.kind === "library") {
          this.markDirty("all", null);
        } else if (snapshot.kind === "presence") {
          for (const item of snapshot.presence)
            this.actors.remember(item.actor);
          this.presence.reset(snapshot.presence);
        }
        break;
      }
      case "patch": {
        const patch = event.patch;
        this.recordRemovals(patch, before);
        const subscription = event.subscription;
        if (subscription.kind === "artboard") {
          const artboardId = subscription.artboardId;
          const nodes = state.nodes.get(artboardId);
          const artboards = state.artboards;
          this.presence.receivePatch(patch, () => {
            const next = new Map(this.released.nodes);
            if (nodes) next.set(artboardId, nodes);
            this.released = { artboards, nodes: next };
            this.markDirty(artboardId, patch.actorId ?? null);
          });
        } else if (subscription.kind === "outline") {
          const artboards = state.artboards;
          const touched = new Set<ArtboardId>();
          for (const change of patch.changes) {
            if (change.type === "artboardUpserted")
              touched.add(change.artboard.id);
            if (change.type === "artboardRemoved") touched.add(change.id);
          }
          this.updatePageWatches();
          this.presence.receivePatch(patch, () => {
            this.released = { ...this.released, artboards };
            for (const id of touched) this.markDirty(id, patch.actorId ?? null);
            if (touched.size === 0) this.markDirty("all", null);
          });
        } else if (subscription.kind === "library") {
          this.markDirty("all", null);
        }
        break;
      }
      case "presenceUpserted":
        this.actors.remember(event.state.actor);
        this.presence.upsert(event.state);
        break;
      case "presenceRemoved":
        this.presence.remove(event.actorId);
        break;
      case "generationChanged":
        this.markDirty("all", null);
        this.notice(
          "An earlier version was restored. The canvas shows it now.",
        );
        break;
      case "writeFailed":
        this.notice(
          readableError(
            event.error,
            "Your change couldn't be saved. Try again.",
          ),
          "error",
        );
        break;
      case "error":
        if (event.requestId === undefined)
          this.notice(
            readableError(
              event.error,
              "Something went wrong. Reload the page to keep working.",
            ),
            "error",
          );
        break;
      default:
        break;
    }
    this.lastState = state;
  }

  // ---- writes

  private writeListeners = new Set<(sent: SentWrite) => void>();

  /** Hears every write this person sends, with the view just before it. */
  onWrite(listener: (sent: SentWrite) => void): () => void {
    this.writeListeners.add(listener);
    return () => {
      this.writeListeners.delete(listener);
    };
  }

  /** Sends a write and draws it ahead until the runtime answers. */
  write(
    ops: readonly Op[],
    label: string,
    provisional: readonly NodeId[] = [],
  ): WriteHandle {
    const before = this.writeListeners.size > 0 ? this.view() : undefined;
    const handle = this.client.write({ ops: ops as OpInput[], label });
    if (before) {
      for (const listener of [...this.writeListeners]) {
        listener({ handle, ops, label, before });
      }
    }
    this.myOps.set(handle.operationId, [...ops]);
    for (const id of provisional) this.provisional.set(id, handle.operationId);
    this.markDirty("all", null);
    void handle.done.then((outcome) => {
      this.myOps.delete(handle.operationId);
      for (const [id, operationId] of this.provisional) {
        if (operationId === handle.operationId) this.provisional.delete(id);
      }
      if (outcome.status === "failed") {
        this.markDirty("all", null);
      } else if (outcome.status === "dropped") {
        this.notice(
          outcome.reason === "generationChanged"
            ? "An earlier version was restored before your change was saved, so your change was dropped."
            : "Your change was dropped.",
        );
      }
      this.markDirty("all", null);
      this.bump();
    });
    return handle;
  }

  /** A write the library panels can await. Rejects with the runtime's error. */
  writeForResult = (request: {
    ops: Op[];
    dryRun?: boolean;
    label?: string;
  }): Promise<WriteResult> => {
    const handle = request.dryRun
      ? this.client.write({
          ops: request.ops as OpInput[],
          label: request.label,
          dryRun: true,
        })
      : this.write(request.ops, request.label ?? "Edit library");
    return handle.done.then((outcome) => {
      if (outcome.status === "accepted") return outcome.result;
      if (outcome.status === "failed") throw outcome.error;
      const error: ProtocolError = {
        code:
          outcome.reason === "generationChanged"
            ? "stale_generation"
            : "conflict",
        message:
          outcome.reason === "generationChanged"
            ? "An earlier version was restored first, so this change was dropped."
            : "This change was dropped.",
      };
      throw error;
    });
  };
}
