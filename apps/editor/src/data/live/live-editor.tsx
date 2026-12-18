// The editor for one live project: opens the session, follows the design
// link it was opened with, mounts the shell with the live slots, and keeps
// the save state, presence and address bar in step with what's on screen.

import {
  type ArtboardId,
  designLinkForProject,
  type NodeId,
  type PageId,
  parseDesignLink,
} from "@delight/protocol";
import {
  type ReactNode,
  useEffect,
  useLayoutEffect,
  useState,
  useSyncExternalStore,
} from "react";
import type { ShellData } from "@/data/model";
import { useRenderWorker } from "@/features/render-worker";
import { LiveUndo } from "@/features/undo";
import { Presence } from "@/motion";
import { EditorProvider, useEditor } from "@/shell/context";
import { EditorShell } from "@/shell/editor-shell";
import type { EditorState } from "@/shell/editor-store";
import { LiveSessionProvider, useLiveVersion } from "./context";
import { type LinkTarget, linkPath, resolveLink } from "./links";
import { LiveSession } from "./session";
import { emptyShellData, fillShellData } from "./shell-data";
import { LIVE_SLOTS } from "./slots";

export interface LiveEditorProps {
  projectId: string;
  /** The runtime's live channel; the page's own `/ws` by default. */
  socketUrl?: string;
}

export function LiveEditor({ projectId, socketUrl }: LiveEditorProps) {
  const [session, setSession] = useState<LiveSession | null>(null);
  // Lend this tab's preview to the runtime's rendered checks.
  useRenderWorker(projectId);

  useEffect(() => {
    const next = new LiveSession(projectId, socketUrl);
    next.start();
    setSession(next);
    return () => {
      next.dispose();
      setSession(null);
    };
  }, [projectId, socketUrl]);

  if (!session) return <Waiting message="Opening the project…" />;
  return (
    <LiveSessionProvider session={session}>
      <LiveProject session={session} />
    </LiveSessionProvider>
  );
}

// ---- opening

type Opening =
  | { state: "waiting" }
  | { state: "empty" }
  | { state: "open"; target: LinkTarget };

function LiveProject({ session }: { session: LiveSession }) {
  const [opening, setOpening] = useState<Opening>({ state: "waiting" });

  useEffect(() => {
    let cancelled = false;
    const link =
      parseDesignLink(window.location.pathname + window.location.search) ??
      designLinkForProject(session.projectId);
    const attempt = async () => {
      while (!cancelled) {
        const target = await resolveLink(session, {
          ...link,
          projectId: session.projectId,
        });
        if (cancelled) return;
        if (target) {
          session.setPage(target.pageId);
          session.releaseExtraWatches();
          setOpening({ state: "open", target });
          return;
        }
        if (session.state.project !== undefined) {
          setOpening({ state: "empty" });
          return;
        }
      }
    };
    void attempt();
    return () => {
      cancelled = true;
    };
  }, [session]);

  if (opening.state === "open") {
    return <LiveShell session={session} target={opening.target} />;
  }
  if (opening.state === "empty") {
    return <Waiting message="This project has no pages yet." />;
  }
  return <Connecting session={session} />;
}

function Connecting({ session }: { session: LiveSession }) {
  useLiveVersion(session);
  const status = session.state.status;
  return (
    <Waiting
      message={
        status === "reconnecting" || status === "closed"
          ? "Can't reach Delight yet. Trying again…"
          : "Opening the project…"
      }
    />
  );
}

function Waiting({ message }: { message: string }) {
  return (
    <div className="flex h-dvh w-full items-center justify-center bg-background text-sm text-muted-foreground">
      <output aria-live="polite">{message}</output>
    </div>
  );
}

// ---- the shell

function LiveShell({
  session,
  target,
}: {
  session: LiveSession;
  target: LinkTarget;
}) {
  const [data] = useState<ShellData>(() => emptyShellData(session.projectId));
  // Fill the shell's own data in place; re-render the shell only when what
  // it shows (names, counts, people) changed, not on every write.
  const getSignature = () => fillShellData(data, session);
  useSyncExternalStore(session.subscribe, getSignature, getSignature);
  const [initialState] = useState<Partial<EditorState>>(() => ({
    pageId: target.pageId,
    selection: target.selection,
  }));

  return (
    <EditorProvider data={data} initialState={initialState}>
      <LiveBridge session={session} />
      <EditorShell slots={LIVE_SLOTS} />
      <LiveUndo session={session} />
      <ConnectionBanner session={session} />
      <LinkNote explanation={target.explanation} />
    </EditorProvider>
  );
}

function pageOf(session: LiveSession, id: string): PageId | undefined {
  const view = session.view();
  const artboard = view.artboards.get(id as ArtboardId);
  if (artboard) return artboard.pageId;
  const node = session.findNode(id as NodeId, view);
  return node ? view.artboards.get(node.artboardId)?.pageId : undefined;
}

function artboardOf(session: LiveSession, id: string): ArtboardId | undefined {
  const view = session.view();
  if (view.artboards.has(id as ArtboardId)) return id as ArtboardId;
  return session.findNode(id as NodeId, view)?.artboardId;
}

function saveStateOf(session: LiveSession): EditorState["saveState"] {
  const state = session.state;
  const offline = state.status !== "connected";
  const pending = state.pendingWrites.length > 0 || state.hasUnsavedInput;
  if (offline && pending) {
    return {
      status: "failed",
      message:
        "Delight can't be reached. Your edits are kept in this tab and are sent when it reconnects.",
    };
  }
  if (pending) return { status: "saving" };
  return { status: "saved" };
}

/** Connects the shell's actions and state to the live session. */
function LiveBridge({ session }: { session: LiveSession }) {
  const { store, actions, canvas } = useEditor();

  // The shell's stand-in actions, replaced before anything can call them.
  useState(() => {
    actions.retrySave = () => {
      session.reconnect();
    };
    actions.focusNode = (id: string) => {
      const pageId = pageOf(session, id);
      if (!pageId) {
        actions.toast("That layer isn't on a loaded page.", "error");
        return;
      }
      store.set({ pageId, selection: [id], following: null });
      requestAnimationFrame(() => canvas.current?.reveal(id));
    };
    return null;
  });

  // Save state follows the connection and the writes in flight.
  useLayoutEffect(() => {
    const update = () => store.set({ saveState: saveStateOf(session) });
    update();
    return session.client.subscribe(update);
  }, [session, store]);

  // Runtime notices become toasts.
  useEffect(
    () =>
      session.onNotice((notice) => actions.toast(notice.message, notice.tone)),
    [session, actions],
  );

  // The canvas asks to follow an agent from its activity tags.
  useEffect(() => {
    const onFollow = (event: Event) => {
      const actorId = (event as CustomEvent<{ actorId?: string }>).detail
        ?.actorId;
      if (actorId) actions.follow(actorId);
    };
    window.addEventListener("delight:follow", onFollow);
    return () => window.removeEventListener("delight:follow", onFollow);
  }, [actions]);

  // Where this person is and what they selected, for everyone else; and
  // the address bar as a design link to it.
  useEffect(() => {
    let last = "";
    const report = () => {
      const { pageId, selection, following } = store.get();
      const key = `${pageId}|${selection.join(",")}|${following ?? ""}`;
      if (key === last) return;
      last = key;
      const nodes = selection.filter(
        (id) => !session.view().artboards.has(id as ArtboardId),
      );
      const firstArtboard = selection
        .map((id) => artboardOf(session, id))
        .find((id) => id !== undefined);
      try {
        session.client.setPresence({
          pageId: pageId || undefined,
          artboardId: firstArtboard,
          selection: nodes,
          following: following ?? undefined,
        });
      } catch {
        // An ID the runtime doesn't know yet; the next change reports again.
      }
      const path = linkPath(
        session.projectId,
        (pageId || undefined) as PageId | undefined,
        selection,
        (id) => artboardOf(session, id),
      );
      if (window.location.pathname + window.location.search !== path) {
        window.history.replaceState(window.history.state, "", path);
      }
    };
    report();
    return store.subscribe(report);
  }, [session, store]);

  return null;
}

// ---- disconnected

function ConnectionBanner({ session }: { session: LiveSession }) {
  const { actions } = useEditor();
  useLiveVersion(session);
  const [seenConnected, setSeenConnected] = useState(false);
  const status = session.state.status;
  useEffect(() => {
    if (status === "connected") setSeenConnected(true);
  }, [status]);
  const offline =
    seenConnected && (status === "reconnecting" || status === "closed");
  const unsaved =
    session.state.pendingWrites.length > 0 || session.state.hasUnsavedInput;

  return (
    <div className="pointer-events-none fixed inset-x-0 top-3 z-50 flex justify-center">
      <Presence show={offline} kind="popover" side="top">
        <div
          role="status"
          data-testid="connection-banner"
          className="pointer-events-auto flex items-center gap-3 rounded-lg border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md"
        >
          <span>
            {unsaved
              ? "Can't reach Delight. Your edits are kept here and sent when it's back."
              : "Can't reach Delight. Reconnecting…"}
          </span>
          <button
            type="button"
            className="font-medium text-primary underline-offset-2 hover:underline"
            onClick={actions.retrySave}
          >
            Retry now
          </button>
        </div>
      </Presence>
    </div>
  );
}

// ---- a link that couldn't open exactly what it named

function LinkNote({ explanation }: { explanation?: string }): ReactNode {
  const [shown, setShown] = useState(explanation !== undefined);
  if (explanation === undefined) return null;
  return (
    <div className="pointer-events-none fixed inset-x-0 bottom-20 z-50 flex justify-center">
      <Presence show={shown} kind="popover" side="bottom">
        <div
          role="status"
          data-testid="link-note"
          className="pointer-events-auto flex max-w-md items-start gap-3 rounded-lg border bg-popover px-3 py-2 text-sm text-popover-foreground shadow-md"
        >
          <span>{explanation}</span>
          <button
            type="button"
            className="shrink-0 font-medium text-primary underline-offset-2 hover:underline"
            onClick={() => setShown(false)}
          >
            Dismiss
          </button>
        </div>
      </Presence>
    </div>
  );
}
