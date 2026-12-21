import { History, Link as LinkIcon, Play, X } from "lucide-react";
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
      ? s.drawer === "right" &&
        !s.panelsHidden &&
        !s.presenting &&
        s.mode !== "preview"
      : !s.panelsHidden && !s.presenting && s.mode !== "preview",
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

/**
 * Copies a link to the selection for an agent's chat. Shown wherever the
 * selection's details are, so it is one click from what was picked.
 */
export function CopyReferenceButton() {
  const { actions } = useEditor();
  const selected = useEditorState((s) => s.selection.length > 0);
  return (
    <IconButton
      label="Copy selection reference"
      icon={LinkIcon}
      shortcut={formatShortcut(SHORTCUTS.copyReference)}
      disabled={!selected}
      onClick={() => void actions.copySelectionReference()}
    />
  );
}

/**
 * The selection reference, version history, Preview and Share; also used
 * in the narrow layouts.
 */
export function HeaderActions({ compact = false }: { compact?: boolean }) {
  const { actions } = useEditor();
  const preview = useEditorState((s) => s.mode === "preview");

  return (
    <>
      <CopyReferenceButton />
      <IconButton
        label="Version history"
        icon={History}
        // A narrow pane's top bar has room for it from 560px; below that
        // it stays in the command menu.
        className={compact ? "hidden min-[560px]:inline-flex" : undefined}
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
