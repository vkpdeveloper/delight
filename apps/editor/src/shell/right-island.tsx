import { History, Play, X } from "lucide-react";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import { RightPanel } from "@/panels/right-panel";
import { SHORTCUTS } from "@/shell/commands";
import { useEditor, useEditorState } from "@/shell/context";
import { RIGHT_WIDTH } from "@/shell/editor-store";
import { Island } from "@/shell/island";
import type { ShellLayout } from "@/shell/layout";
import { ResizeHandle } from "@/shell/resize-handle";
import { formatShortcut } from "@/shell/shortcuts";
import { PresenceSlot } from "@/shell/slot-content";

/**
 * The right island: presence, version history, Preview and Share, then
 * the Design, Activity and Issues tabs that follow the selection.
 */
export function RightIsland({
  layout,
}: {
  layout: Exclude<ShellLayout, "phone">;
}) {
  const { actions } = useEditor();
  const width = useEditorState((s) => s.rightWidth);
  const open = useEditorState((s) =>
    layout === "pane"
      ? s.drawer === "right" && !s.panelsHidden && !s.presenting
      : !s.panelsHidden && !s.presenting,
  );

  return (
    <Island
      side="right"
      label="Inspector"
      layout={layout}
      open={open}
      width={width}
    >
      <header className="flex h-11 shrink-0 items-center gap-1 pr-2 pl-3">
        <PresenceSlot className="mr-auto" />
        <HeaderActions />
        {layout === "pane" ? (
          <IconButton
            label="Close inspector"
            icon={X}
            onClick={actions.closeDrawer}
          />
        ) : null}
      </header>
      <RightPanel />
      {layout === "full" ? (
        <ResizeHandle
          label="Resize inspector"
          edge="left"
          value={width}
          min={RIGHT_WIDTH.min}
          max={RIGHT_WIDTH.max}
          onChange={actions.setRightWidth}
        />
      ) : null}
    </Island>
  );
}

/** Version history, Preview and Share; also used in the narrow layouts. */
export function HeaderActions({ compact = false }: { compact?: boolean }) {
  const { actions } = useEditor();
  const preview = useEditorState((s) => s.mode === "preview");

  return (
    <>
      <IconButton
        label="Version history"
        icon={History}
        onClick={() => actions.setHistoryOpen(true)}
      />
      <IconButton
        label="Preview"
        icon={Play}
        shortcut={formatShortcut(SHORTCUTS.preview)}
        aria-pressed={preview}
        onClick={actions.togglePreview}
      />
      {compact ? null : (
        <Button className="ml-1" onClick={() => void actions.share()}>
          Share
        </Button>
      )}
    </>
  );
}
