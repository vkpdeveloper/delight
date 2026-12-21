import {
  lazy,
  type ReactNode,
  Suspense,
  useMemo,
  useState,
  useSyncExternalStore,
} from "react";
import { TooltipProvider } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import {
  BottomSheet,
  SHEET_PEEK,
  sheetVisibleHeight,
} from "@/shell/bottom-sheet";
import type { CanvasInsets, CanvasSlotProps } from "@/shell/canvas-contract";
import { useEditor, useEditorState } from "@/shell/context";
import type { EditorState } from "@/shell/editor-store";
import { useKeepInView } from "@/shell/keep-in-view";
import { type ShellLayout, useShellLayout } from "@/shell/layout";
import { LeftIsland } from "@/shell/left-island";
import {
  centerOffset,
  FollowPill,
  PresentHint,
  Toasts,
} from "@/shell/overlays";
import { PaneBar } from "@/shell/pane-bar";
import { RightIsland } from "@/shell/right-island";
import { type ShellSlots, ShellSlotsProvider, useSlot } from "@/shell/slots";
import { StandInCanvas } from "@/shell/stand-in-canvas";
import { ToolDock } from "@/shell/tool-dock";

// Dialogs load the first time they open, which keeps the first load light.
const CommandMenu = lazy(() =>
  import("@/shell/command-menu").then((m) => ({ default: m.CommandMenu })),
);
const ShortcutsDialog = lazy(() =>
  import("@/shell/shortcuts-dialog").then((m) => ({
    default: m.ShortcutsDialog,
  })),
);
const HistorySheet = lazy(() =>
  import("@/shell/history-sheet").then((m) => ({ default: m.HistorySheet })),
);

/**
 * Renders a dialog once it has first opened and keeps it mounted after,
 * so its closing animation still plays.
 */
function OnceOpened({
  open,
  children,
}: {
  open: (state: EditorState) => boolean;
  children: ReactNode;
}) {
  const isOpen = useEditorState(open);
  const [opened, setOpened] = useState(isOpen);
  if (isOpen && !opened) setOpened(true);
  if (!opened && !isOpen) return null;
  return <Suspense fallback={null}>{children}</Suspense>;
}

/** Gap between the window edge and floating chrome. */
const EDGE = 8;
/** Room the dock takes at the bottom: 44px pill, 12px above the edge. */
const DOCK_ROOM = 68;
/** Room the narrow layouts' top bar takes. */
const BAR_ROOM = 56;

function subscribeResize(onChange: () => void): () => void {
  window.addEventListener("resize", onChange);
  return () => window.removeEventListener("resize", onChange);
}

function useWindowSize(): { width: number; height: number } {
  const width = useSyncExternalStore(
    subscribeResize,
    () => window.innerWidth,
    () => 1280,
  );
  const height = useSyncExternalStore(
    subscribeResize,
    () => window.innerHeight,
    () => 800,
  );
  return { width, height };
}

/**
 * How much of each canvas edge the chrome covers right now. Fit keeps
 * content clear of it, so an open drawer or the bottom sheet never hides
 * what was fitted.
 */
function useCanvasInsets(layout: ShellLayout): CanvasInsets {
  const presenting = useEditorState((s) => s.presenting);
  const panelsHidden = useEditorState((s) => s.panelsHidden);
  const leftWidth = useEditorState((s) => s.leftWidth);
  const rightWidth = useEditorState((s) => s.rightWidth);
  const drawer = useEditorState((s) => s.drawer);
  const snap = useEditorState((s) => s.sheetSnap);
  const { width, height } = useWindowSize();

  let top = 0;
  let right = 0;
  let bottom = 0;
  let left = 0;
  if (!presenting) {
    if (layout === "full") {
      top = EDGE;
      left = panelsHidden ? EDGE : leftWidth + EDGE * 2;
      right = panelsHidden ? EDGE : rightWidth + EDGE * 2;
      bottom = DOCK_ROOM;
    } else if (layout === "pane") {
      const cap = Math.max(0, width - 48);
      top = BAR_ROOM;
      left = drawer === "left" ? Math.min(leftWidth, cap) + EDGE * 2 : EDGE;
      right = drawer === "right" ? Math.min(rightWidth, cap) + EDGE * 2 : EDGE;
      bottom = DOCK_ROOM;
    } else {
      top = BAR_ROOM;
      left = EDGE;
      right = EDGE;
      bottom =
        sheetVisibleHeight(snap === "full" ? "half" : snap, height) + DOCK_ROOM;
    }
  }

  return useMemo(
    () => ({ top, right, bottom, left }),
    [top, right, bottom, left],
  );
}

export interface EditorShellProps {
  /**
   * Features to mount in the shell's slots: the canvas, the panels and the
   * presence list. A slot left out shows the shell's stand-in.
   */
  slots?: ShellSlots;
}

/**
 * The editor: a full-bleed canvas with floating chrome around it. In a
 * normal window the islands sit at the sides; in a narrow agent pane they
 * become drawers, one at a time; on a phone they become one bottom sheet.
 * The canvas element never changes between layouts, so zoom, selection
 * and Follow all survive a resize of the host pane.
 */
export function EditorShell({ slots }: EditorShellProps) {
  return (
    <ShellSlotsProvider slots={slots}>
      <ShellFrame />
    </ShellSlotsProvider>
  );
}

function ShellFrame() {
  const layout = useShellLayout();
  const insets = useCanvasInsets(layout);
  useKeepInView(insets);
  const { height } = useWindowSize();
  const snap = useEditorState((s) => s.sheetSnap);
  const phone = layout === "phone";
  const sheetRoom = phone ? sheetVisibleHeight(snap, height) : 0;

  return (
    <TooltipProvider>
      {/* Clip, not hide: closed drawers wait just past the edge, and a
          clipped box can't be scrolled to them by focus or script. */}
      <div
        data-layout={layout}
        className="relative isolate h-dvh w-full overflow-clip bg-canvas"
      >
        <a
          href="#canvas"
          className="sr-only z-50 rounded-md bg-popover px-3 py-1.5 text-sm shadow-popover inset-ring inset-ring-border focus:not-sr-only focus:absolute focus:top-2 focus:left-1/2 focus:-translate-x-1/2"
        >
          Skip to canvas
        </a>
        {phone ? null : <LeftIsland layout={layout} />}
        {layout === "full" ? null : <PaneBar layout={layout} />}
        <main
          id="canvas"
          tabIndex={-1}
          aria-label="Canvas"
          className="absolute inset-0 outline-none"
        >
          <CanvasSlot insets={insets} />
        </main>
        {phone ? null : <RightIsland layout={layout} />}
        <DockArea layout={layout} insets={insets} />
        {phone ? <BottomSheet /> : null}
        <FollowPill
          top={layout === "full" ? 12 : BAR_ROOM + 4}
          left={insets.left}
          right={insets.right}
        />
        <Toasts
          bottom={(phone ? sheetRoom : 0) + DOCK_ROOM + 8}
          left={insets.left}
          right={insets.right}
        />
        <PresentHint />
        <OnceOpened open={(s) => s.commandOpen}>
          <CommandMenu />
        </OnceOpened>
        <OnceOpened open={(s) => s.shortcutsOpen}>
          <ShortcutsDialog />
        </OnceOpened>
        <HistorySlot layout={layout} />
      </div>
    </TooltipProvider>
  );
}

/**
 * Version history: the feature in the `history` slot when there is one,
 * otherwise the stand-in sheet, mounted once it has first opened.
 */
function HistorySlot({ layout }: { layout: ShellLayout }) {
  const Feature = useSlot("history");
  const { actions } = useEditor();
  const open = useEditorState((s) => s.historyOpen);
  if (Feature) {
    return (
      <Feature
        open={open}
        onOpenChange={actions.setHistoryOpen}
        layout={layout}
      />
    );
  }
  return (
    <OnceOpened open={(s) => s.historyOpen}>
      <HistorySheet />
    </OnceOpened>
  );
}

/** The canvas slot. The stand-in fills it until the canvas engine lands. */
function CanvasSlot({ insets }: { insets: CanvasInsets }) {
  const Canvas = useSlot("canvas");
  const { data, actions, canvas } = useEditor();
  const pageId = useEditorState((s) => s.pageId);
  const tool = useEditorState((s) => s.tool);
  const mode = useEditorState((s) => s.mode);
  const presenting = useEditorState((s) => s.presenting);
  const selection = useEditorState((s) => s.selection);
  const following = useEditorState((s) => s.following);
  const agentMotion = useEditorState((s) => s.agentMotion);

  const props: CanvasSlotProps = {
    pageId,
    tool,
    mode,
    presenting,
    insets,
    selection,
    followActorId: following,
    agentMotion,
    onSelectionChange: actions.select,
    onZoomChange: actions.setZoom,
    onUserNavigate: actions.userNavigated,
    onToolChange: actions.setTool,
    onReady: (controller) => {
      canvas.current = controller;
    },
  };

  if (Canvas) return <Canvas {...props} />;
  return (
    <StandInCanvas
      {...props}
      data={data}
      onAgentClick={(agentId) => actions.follow(agentId)}
    />
  );
}

/**
 * The dock floats at the bottom centre of the visible canvas. On a phone
 * it rides above the bottom sheet and steps aside when the sheet is full.
 */
function DockArea({
  layout,
  insets,
}: {
  layout: ShellLayout;
  insets: CanvasInsets;
}) {
  const presenting = useEditorState(
    (s) => s.presenting || s.mode === "preview",
  );
  const snap = useEditorState((s) => s.sheetSnap);
  const phone = layout === "phone";
  const hidden = presenting || (phone && snap === "full");
  const y = hidden
    ? "8px"
    : phone && snap === "half"
      ? `calc(${SHEET_PEEK}px - 50dvh)`
      : "0px";

  return (
    <div
      inert={hidden}
      className={cn(
        "absolute left-1/2 z-20 transition-[translate,opacity] duration-220 ease-delight",
        hidden && "pointer-events-none opacity-0",
      )}
      style={{
        bottom: phone ? SHEET_PEEK + 12 : 12,
        translate: `${centerOffset(insets.left, insets.right)} ${y}`,
      }}
    >
      <ToolDock compact={phone} />
    </div>
  );
}
