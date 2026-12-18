// The history controller: the version list, which version is on screen
// (current, one checkpoint read-only, or two side by side), and the
// restore and recover confirmations. It talks to the runtime through the
// host's API and never changes the design itself: restore and recover are
// runtime writes, and the live channel brings their results back.

import type {
  ArtboardId,
  Checkpoint,
  CheckpointId,
  Comparison,
  PageId,
  RecoverMode,
  RestorePlan,
  VersionRef,
  WriteResult,
} from "@delight/protocol";
import { HistoryError, isStaleGeneration } from "./api";
import type { CheckpointContent, HistoryHost } from "./types";

/** What the canvas area shows. */
export type HistoryView =
  | { kind: "current" }
  | { kind: "checkpoint"; checkpointId: CheckpointId }
  | { kind: "compare"; checkpointId: CheckpointId; against: VersionRef };

export type ContentEntry =
  | { status: "loading" }
  | { status: "ready"; content: CheckpointContent }
  | { status: "failed"; message: string };

export interface ComparisonEntry {
  key: string;
  status: "loading" | "ready" | "failed";
  value?: Comparison;
  message?: string;
}

/** Restore the whole project, or bring one artboard back as a copy. */
export type RestoreScope = "project" | "artboard";

export interface RestoreState {
  checkpointId: CheckpointId;
  scope: RestoreScope;
  status: "planning" | "ready" | "restoring" | "failed";
  plan?: RestorePlan;
  /** Why the last try didn't go through, in words for the person. */
  message?: string;
  /** The plan was made again because the project moved on. */
  replanned: boolean;
}

export interface RecoverState {
  checkpointId: CheckpointId;
  artboardId?: ArtboardId;
  pageId?: PageId;
  mode: RecoverMode;
  status: "ready" | "recovering" | "failed";
  message?: string;
}

export interface HistoryState {
  checkpoints: readonly Checkpoint[];
  status: "idle" | "loading" | "ready" | "failed";
  message?: string;
  saving: boolean;
  saveMessage?: string;
  view: HistoryView;
  contents: ReadonlyMap<CheckpointId, ContentEntry>;
  comparison?: ComparisonEntry;
  restore: RestoreState | null;
  recover: RecoverState | null;
  /** Someone restored a version while this person was looking back. */
  restoredElsewhere: boolean;
}

export interface HistoryController {
  getState(): HistoryState;
  subscribe(listener: () => void): () => void;
  refresh(): Promise<void>;
  /** Saves the current design as a named version. True when it worked. */
  save(name: string, note?: string): Promise<boolean>;
  /** Shows a checkpoint read-only in place of the canvas. */
  open(checkpointId: CheckpointId): void;
  /** Shows a checkpoint beside another version (the current one by default). */
  compare(checkpointId: CheckpointId, against?: VersionRef): void;
  /** Returns to the live design. */
  back(): void;
  startRestore(checkpointId: CheckpointId): void;
  setRestoreScope(scope: RestoreScope): void;
  confirmRestore(): Promise<boolean>;
  cancelRestore(): void;
  startRecover(checkpointId: CheckpointId, artboardId?: ArtboardId): void;
  updateRecover(
    change: Partial<Pick<RecoverState, "artboardId" | "pageId" | "mode">>,
  ): void;
  confirmRecover(): Promise<boolean>;
  cancelRecover(): void;
  remove(checkpointId: CheckpointId): Promise<boolean>;
  dismissRestoredNotice(): void;
  /**
   * Starts following the project's generation (someone restoring a
   * version). Returns how to stop. Creating a controller has no effects of
   * its own, so React may make one and throw it away.
   */
  attach(): () => void;
}

const CURRENT: VersionRef = { kind: "current" };

export function versionKey(ref: VersionRef): string {
  return ref.kind === "current" ? "current" : ref.checkpointId;
}

function messageOf(error: unknown): string {
  if (error instanceof HistoryError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return "Something went wrong. Try again.";
}

/** Whole kibibytes or mebibytes, for "Frees 2.4 MB". */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

/** The first artboard a write created, such as a recovered copy. */
export function createdArtboard(result: WriteResult): ArtboardId | undefined {
  const created = result.created.find((entity) => entity.kind === "artboard");
  return created?.id as ArtboardId | undefined;
}

export function createHistoryController(host: HistoryHost): HistoryController {
  const listeners = new Set<() => void>();
  let state: HistoryState = {
    checkpoints: [],
    status: "idle",
    saving: false,
    view: { kind: "current" },
    contents: new Map(),
    restore: null,
    recover: null,
    restoredElsewhere: false,
  };

  function set(next: Partial<HistoryState>): void {
    state = { ...state, ...next };
    for (const listener of listeners) listener();
  }

  function subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function setContent(id: CheckpointId, entry: ContentEntry): void {
    const contents = new Map(state.contents);
    contents.set(id, entry);
    set({ contents });
  }

  function loadContent(id: CheckpointId): void {
    const known = state.contents.get(id);
    if (known && known.status !== "failed") return;
    setContent(id, { status: "loading" });
    host.api.content(host.projectId, id).then(
      (content) => setContent(id, { status: "ready", content }),
      (error) =>
        setContent(id, { status: "failed", message: messageOf(error) }),
    );
  }

  async function refresh(): Promise<void> {
    set({ status: state.checkpoints.length ? state.status : "loading" });
    try {
      const checkpoints = await host.api.list(host.projectId);
      set({ checkpoints, status: "ready", message: undefined });
    } catch (error) {
      set({ status: "failed", message: messageOf(error) });
    }
  }

  function loadComparison(checkpointId: CheckpointId, against: VersionRef) {
    const from: VersionRef = { kind: "checkpoint", checkpointId };
    const key = `${checkpointId}:${versionKey(against)}`;
    set({ comparison: { key, status: "loading" } });
    host.api.compare(host.projectId, from, against).then(
      (value) => {
        if (state.comparison?.key !== key) return;
        set({ comparison: { key, status: "ready", value } });
        if (against.kind === "current") {
          host.watchArtboards?.(value.artboards.map((a) => a.artboardId));
        }
      },
      (error) => {
        if (state.comparison?.key !== key) return;
        set({
          comparison: { key, status: "failed", message: messageOf(error) },
        });
      },
    );
  }

  async function plan(checkpointId: CheckpointId, replanned: boolean) {
    try {
      const restorePlan = await host.api.planRestore(
        host.projectId,
        checkpointId,
      );
      if (state.restore?.checkpointId !== checkpointId) return;
      set({
        restore: {
          ...state.restore,
          status: "ready",
          plan: restorePlan,
          replanned,
          message: replanned
            ? "The project changed while this was open, so the list below is new."
            : undefined,
        },
      });
    } catch (error) {
      if (state.restore?.checkpointId !== checkpointId) return;
      set({
        restore: {
          ...state.restore,
          status: "failed",
          message: messageOf(error),
        },
      });
    }
  }

  function onGenerationChanged(): void {
    void refresh();
    if (state.view.kind !== "current" && !state.restore) {
      set({ restoredElsewhere: true });
    }
    if (
      state.view.kind === "compare" &&
      state.view.against.kind === "current"
    ) {
      loadComparison(state.view.checkpointId, state.view.against);
    }
    const restore = state.restore;
    if (
      restore &&
      restore.status !== "restoring" &&
      restore.scope === "project"
    ) {
      set({ restore: { ...restore, status: "planning" } });
      void plan(restore.checkpointId, true);
    }
  }

  return {
    getState: () => state,

    subscribe,

    refresh,

    async save(name, note) {
      const trimmed = name.trim();
      if (!trimmed) {
        set({ saveMessage: "Name the version first." });
        return false;
      }
      set({ saving: true, saveMessage: undefined });
      try {
        const { checkpoint } = await host.api.save(host.projectId, {
          name: trimmed,
          note: note?.trim() ?? "",
        });
        set({
          saving: false,
          checkpoints: [
            checkpoint,
            ...state.checkpoints.filter((c) => c.id !== checkpoint.id),
          ],
          status: "ready",
        });
        host.notify(`Saved ${checkpoint.name}`);
        return true;
      } catch (error) {
        set({ saving: false, saveMessage: messageOf(error) });
        return false;
      }
    },

    open(checkpointId) {
      loadContent(checkpointId);
      set({
        view: { kind: "checkpoint", checkpointId },
        restoredElsewhere: false,
      });
    },

    compare(checkpointId, against = CURRENT) {
      loadContent(checkpointId);
      if (against.kind === "checkpoint") loadContent(against.checkpointId);
      set({
        view: { kind: "compare", checkpointId, against },
        restoredElsewhere: false,
      });
      loadComparison(checkpointId, against);
    },

    back() {
      set({
        view: { kind: "current" },
        comparison: undefined,
        restoredElsewhere: false,
      });
    },

    startRestore(checkpointId) {
      loadContent(checkpointId);
      set({
        recover: null,
        restore: {
          checkpointId,
          scope: "project",
          status: "planning",
          replanned: false,
        },
      });
      void plan(checkpointId, false);
    },

    setRestoreScope(scope) {
      if (!state.restore) return;
      set({ restore: { ...state.restore, scope } });
    },

    async confirmRestore() {
      const restore = state.restore;
      if (!restore?.plan || restore.status !== "ready") return false;
      const { checkpointId, plan: restorePlan } = restore;
      set({ restore: { ...restore, status: "restoring", message: undefined } });
      try {
        await host.api.restore(
          host.projectId,
          checkpointId,
          restorePlan.expectedGeneration,
        );
        const name =
          state.checkpoints.find((c) => c.id === checkpointId)?.name ??
          "the version";
        set({
          restore: null,
          view: { kind: "current" },
          comparison: undefined,
        });
        host.notify(
          `Restored ${name}. Your earlier design is saved as a version too.`,
        );
        void refresh();
        return true;
      } catch (error) {
        if (isStaleGeneration(error)) {
          set({
            restore: { ...restore, status: "planning", message: undefined },
          });
          await plan(checkpointId, true);
          return false;
        }
        set({
          restore: { ...restore, status: "failed", message: messageOf(error) },
        });
        return false;
      }
    },

    cancelRestore() {
      set({ restore: null });
    },

    startRecover(checkpointId, artboardId) {
      loadContent(checkpointId);
      const current = host.current();
      set({
        restore: null,
        recover: {
          checkpointId,
          artboardId,
          pageId: undefined,
          mode: "useCurrentLibrary",
          status: "ready",
        },
      });
      // The destination defaults to the page the artboard was on, when that
      // page still exists, and otherwise to the first page.
      const pickPage = () => {
        const entry = state.contents.get(checkpointId);
        const recover = state.recover;
        if (!recover || recover.checkpointId !== checkpointId || recover.pageId)
          return;
        if (recover.artboardId && (!entry || entry.status === "loading"))
          return;
        const savedPage =
          entry?.status === "ready" && recover.artboardId
            ? entry.content.artboards.find(
                (a) => a.artboard.id === recover.artboardId,
              )?.artboard.pageId
            : undefined;
        const pageId =
          current.pages.find((p) => p.id === savedPage)?.id ??
          current.pages[0]?.id;
        if (pageId) set({ recover: { ...recover, pageId } });
      };
      pickPage();
      const stop = subscribe(() => {
        if (
          state.recover?.checkpointId !== checkpointId ||
          state.recover.pageId
        ) {
          stop();
          return;
        }
        if (state.contents.get(checkpointId)?.status !== "loading") pickPage();
      });
    },

    updateRecover(change) {
      if (!state.recover) return;
      set({ recover: { ...state.recover, ...change, message: undefined } });
    },

    async confirmRecover() {
      const recover = state.recover;
      if (
        !recover?.artboardId ||
        !recover.pageId ||
        recover.status === "recovering"
      ) {
        return false;
      }
      const { artboardId, pageId } = recover;
      set({
        recover: { ...recover, status: "recovering", message: undefined },
      });
      const current = host.current();
      try {
        const result = await host.api.recover(host.projectId, {
          checkpointId: recover.checkpointId,
          artboardId,
          pageId,
          mode: recover.mode,
          expect: {
            generation: current.generation,
            document: current.documentRevision,
            library: current.libraryRevision,
            artboards: {},
          },
        });
        set({
          recover: null,
          view: { kind: "current" },
          comparison: undefined,
        });
        host.notify("Brought the artboard back as a copy.");
        const copy = createdArtboard(result);
        if (copy) host.openArtboard?.(copy, pageId);
        return true;
      } catch (error) {
        set({
          recover: { ...recover, status: "failed", message: messageOf(error) },
        });
        return false;
      }
    },

    cancelRecover() {
      set({ recover: null });
    },

    async remove(checkpointId) {
      try {
        const freed = await host.api.remove(host.projectId, checkpointId);
        const view =
          state.view.kind !== "current" &&
          state.view.checkpointId === checkpointId
            ? ({ kind: "current" } as const)
            : state.view;
        set({
          checkpoints: state.checkpoints.filter((c) => c.id !== checkpointId),
          view,
        });
        host.notify(
          freed > 0
            ? `Deleted the version and freed ${formatBytes(freed)}.`
            : "Deleted the version.",
        );
        return true;
      } catch (error) {
        host.notify(messageOf(error), "error");
        return false;
      }
    },

    dismissRestoredNotice() {
      set({ restoredElsewhere: false });
    },

    attach() {
      return host.onGenerationChanged(onGenerationChanged);
    },
  };
}
