import type { ShellData } from "@/data/model";
import { findNode } from "@/data/stand-in";
import { quietTransition } from "@/lib/view-transition";
import type {
  CanvasController,
  EditorMode,
  EditorTool,
} from "@/shell/canvas-contract";
import {
  type EditorState,
  type EditorStore,
  LEFT_WIDTH,
  type LeftTab,
  RIGHT_WIDTH,
  type RightTab,
  type SheetSnap,
  type SheetTab,
  type Theme,
  type Toast,
} from "@/shell/editor-store";
import { getShellLayout } from "@/shell/layout";
import {
  applyAgentMotion,
  applyTheme,
  prefersReducedMotion,
  saveAgentMotion,
  saveTheme,
} from "@/shell/preferences";
import { selectionReference } from "@/shell/selection-reference";

/** A mutable box holding the canvas controller once the canvas is ready. */
export interface CanvasHandle {
  current: CanvasController | null;
}

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

function nextFrame(run: () => void): void {
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(run);
  else setTimeout(run, 0);
}

/**
 * Everything the shell can do, in one place. Buttons, menus, shortcuts and
 * the command menu all call these, so every action has the same keyboard
 * route and the same behaviour whichever way it is reached.
 */
export function createActions(
  store: EditorStore,
  data: ShellData,
  canvas: CanvasHandle,
) {
  let toastId = 0;
  const toastTimers = new Map<number, ReturnType<typeof setTimeout>>();

  const actions = {
    setTool(tool: EditorTool) {
      store.set({ tool, mode: "edit" });
    },

    setMode(mode: EditorMode) {
      store.set({ mode });
    },

    togglePreview() {
      store.set((s) => ({ mode: s.mode === "edit" ? "preview" : "edit" }));
    },

    setPresenting(presenting: boolean) {
      store.set({ presenting, commandOpen: false, drawer: null });
      if (presenting) nextFrame(() => canvas.current?.fitPage());
    },

    /** Focus mode: hide or show both islands; the dock stays. */
    togglePanels() {
      store.set((s) => ({ panelsHidden: !s.panelsHidden, drawer: null }));
    },

    /** Shows the layers island, drawer or sheet, whichever this layout has. */
    showLeft(tab?: LeftTab) {
      const layout = getShellLayout();
      const state = store.get();
      const patch: Partial<EditorState> = {
        panelsHidden: false,
        presenting: false,
      };
      if (tab) patch.leftTab = tab;
      if (layout === "pane") patch.drawer = "left";
      if (layout === "phone") {
        patch.sheetTab = "layers";
        if (state.sheetSnap === "peek") patch.sheetSnap = "half";
      }
      store.set(patch);
    },

    /** Shows the inspector island, drawer or sheet on a given tab. */
    showRight(tab?: RightTab) {
      const layout = getShellLayout();
      const state = store.get();
      const patch: Partial<EditorState> = {
        panelsHidden: false,
        presenting: false,
      };
      if (tab) patch.rightTab = tab;
      if (layout === "pane") patch.drawer = "right";
      if (layout === "phone") {
        // The sheet has no Prototype tab; the phone shows the inspector.
        patch.sheetTab =
          tab === undefined || tab === "prototype" ? "design" : tab;
        if (state.sheetSnap === "peek") patch.sheetSnap = "half";
      }
      store.set(patch);
    },

    setLeftTab(leftTab: LeftTab) {
      store.set({ leftTab });
    },

    setRightTab(rightTab: RightTab) {
      store.set({ rightTab });
    },

    toggleDrawer(side: "left" | "right") {
      store.set((s) => ({
        drawer: s.drawer === side ? null : side,
        panelsHidden: false,
      }));
    },

    closeDrawer() {
      store.set({ drawer: null });
    },

    setSheet(snap: SheetSnap, tab?: SheetTab) {
      store.set(tab ? { sheetSnap: snap, sheetTab: tab } : { sheetSnap: snap });
    },

    setTheme(theme: Theme) {
      saveTheme(theme);
      store.set({ theme });
      // A short cross-fade between the two themes where the browser has
      // one, and an instant switch otherwise or with reduced motion.
      const swap = () => applyTheme(theme);
      if (
        typeof document !== "undefined" &&
        "startViewTransition" in document &&
        !prefersReducedMotion()
      ) {
        const transition = document.startViewTransition(swap);
        // A transition the browser skips (another one started, the tab is
        // hidden) rejects its promises; the theme has still changed.
        quietTransition(transition);
      } else {
        swap();
      }
    },

    toggleTheme() {
      actions.setTheme(store.get().theme === "dark" ? "light" : "dark");
    },

    setAgentMotion(on: boolean) {
      applyAgentMotion(on);
      saveAgentMotion(on);
      store.set({ agentMotion: on });
    },

    setCommandOpen(open: boolean) {
      store.set({ commandOpen: open });
    },

    toggleCommandMenu() {
      store.set((s) => ({ commandOpen: !s.commandOpen }));
    },

    setShortcutsOpen(open: boolean) {
      store.set({ shortcutsOpen: open, commandOpen: false });
    },

    setHistoryOpen(open: boolean) {
      store.set({ historyOpen: open, commandOpen: false });
    },

    /** A manual selection; it ends Follow. */
    select(ids: string[]) {
      store.set({ selection: ids, following: null });
    },

    /** Selects a layer anywhere in the project and brings it into view. */
    focusNode(id: string) {
      const found = findNode(data, id);
      if (!found) return;
      store.set({ pageId: found.pageId, selection: [id], following: null });
      nextFrame(() => canvas.current?.reveal(id));
    },

    follow(actorId: string | null) {
      if (!actorId) {
        store.set({ following: null });
        return;
      }
      const agent = data.collaborators.find((c) => c.id === actorId);
      const target = agent?.artboardId
        ? findNode(data, agent.artboardId)
        : null;
      store.set({
        following: actorId,
        presenting: false,
        ...(target ? { pageId: target.pageId } : {}),
      });
    },

    /** The canvas reports its zoom as it changes. */
    setZoom(zoom: number) {
      store.set({ zoom });
    },

    /** Called by the canvas on any manual pan, zoom or select. */
    userNavigated() {
      if (store.get().following) store.set({ following: null });
    },

    zoomIn() {
      actions.userNavigated();
      canvas.current?.zoomIn();
    },
    zoomOut() {
      actions.userNavigated();
      canvas.current?.zoomOut();
    },
    zoomTo(zoom: number) {
      actions.userNavigated();
      canvas.current?.zoomTo(zoom);
    },
    fitPage() {
      actions.userNavigated();
      canvas.current?.fitPage();
    },
    fitSelection() {
      actions.userNavigated();
      canvas.current?.fitSelection();
    },

    setPage(pageId: string) {
      if (store.get().pageId === pageId) return;
      store.set({ pageId, selection: [] });
      nextFrame(() => canvas.current?.fitPage());
    },

    setLeftWidth(width: number) {
      store.set({ leftWidth: clamp(width, LEFT_WIDTH.min, LEFT_WIDTH.max) });
    },

    setRightWidth(width: number) {
      store.set({ rightWidth: clamp(width, RIGHT_WIDTH.min, RIGHT_WIDTH.max) });
    },

    setLayerQuery(query: string) {
      store.set({ layerQuery: query });
    },

    /**
     * Shows the layer search and puts the cursor in it. The layers panel
     * keeps its search folded behind a button until it's wanted, so a
     * folded search is opened with that button, which focuses the field.
     */
    focusLayerSearch() {
      actions.showLeft("layers");
      nextFrame(() => {
        const targets = document.querySelectorAll<HTMLElement>(
          "[data-layer-search]",
        );
        for (const target of targets) {
          if (target.closest("[inert]")) continue;
          if (target instanceof HTMLInputElement) {
            target.focus();
            target.select();
          } else {
            target.click();
          }
          break;
        }
      });
    },

    toast(message: string, tone: Toast["tone"] = "default") {
      toastId += 1;
      const id = toastId;
      store.set((s) => ({
        toasts: [...s.toasts, { id, message, tone }].slice(-3),
      }));
      toastTimers.set(
        id,
        setTimeout(
          () => actions.dismissToast(id),
          tone === "error" ? 8000 : 4000,
        ),
      );
      return id;
    },

    dismissToast(id: number) {
      clearTimeout(toastTimers.get(id));
      toastTimers.delete(id);
      store.set((s) => ({ toasts: s.toasts.filter((t) => t.id !== id) }));
    },

    /** Stand-in until saving is wired to the server. */
    retrySave() {
      store.set({ saveState: { status: "saving" } });
      setTimeout(() => store.set({ saveState: { status: "saved" } }), 700);
    },

    /**
     * Copies a design link to the selection, for pasting into an agent's
     * chat in the host app: the agent's `selection` tool resolves it to
     * the same layers.
     */
    async copySelectionReference() {
      const state = store.get();
      const reference = selectionReference({
        data,
        pageId: state.pageId,
        selection: state.selection,
        location: window.location,
      });
      if (!reference) {
        actions.toast("Select something to copy a reference to it");
        return;
      }
      try {
        await navigator.clipboard.writeText(reference.url);
        actions.toast(`Copied a reference to ${reference.summary}`);
      } catch {
        actions.toast("Couldn't copy the reference", "error");
      }
    },

    async share() {
      try {
        await navigator.clipboard.writeText(window.location.href);
        actions.toast("Link copied");
      } catch {
        actions.toast("Couldn't copy the link", "error");
      }
    },

    /**
     * Esc steps back one level at a time: presentation, Follow, an open
     * drawer, Preview, the selection, then the current tool.
     */
    escape(): boolean {
      const s = store.get();
      if (s.presenting) store.set({ presenting: false });
      else if (s.following) store.set({ following: null });
      else if (s.drawer) store.set({ drawer: null });
      else if (s.mode === "preview") store.set({ mode: "edit" });
      else if (s.selection.length > 0) store.set({ selection: [] });
      else if (s.tool !== "select") store.set({ tool: "select" });
      else return false;
      return true;
    },
  };

  return actions;
}

export type EditorActions = ReturnType<typeof createActions>;
