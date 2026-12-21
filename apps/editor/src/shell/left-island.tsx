import { X } from "lucide-react";
import { IconButton } from "@/components/ui/icon-button";
import { cn } from "@/lib/utils";
import { LeftPanel } from "@/panels/left-panel";
import { useEditor, useEditorState } from "@/shell/context";
import { LEFT_WIDTH } from "@/shell/editor-store";
import { Island } from "@/shell/island";
import type { ShellLayout } from "@/shell/layout";
import { MainMenu } from "@/shell/main-menu";
import { ResizeHandle } from "@/shell/resize-handle";
import { SaveState } from "@/shell/save-state";

/**
 * The left island: the Delight menu, the project name and save state on
 * one line, then Layers, Library and Assets. The pages list below the tabs
 * is where the current page is shown and changed.
 */
export function LeftIsland({
  layout,
}: {
  layout: Exclude<ShellLayout, "phone">;
}) {
  const { data, actions } = useEditor();
  // The narrow layouts name the project in their top bar instead.
  const Title = layout === "full" ? "h1" : "h2";
  const width = useEditorState((s) => s.leftWidth);
  const open = useEditorState((s) =>
    layout === "pane"
      ? s.drawer === "left" &&
        !s.panelsHidden &&
        !s.presenting &&
        s.mode !== "preview"
      : !s.panelsHidden && !s.presenting && s.mode !== "preview",
  );

  return (
    <Island
      side="left"
      label="Layers"
      layout={layout}
      open={open}
      width={width}
    >
      <header
        className={cn(
          "flex h-11 shrink-0 items-center gap-1.5 pl-2",
          layout === "pane" ? "pr-2" : "pr-3",
        )}
      >
        <MainMenu />
        <Title className="min-w-0 flex-1 truncate font-medium text-sm">
          {data.project.name}
        </Title>
        <SaveState />
        {layout === "pane" ? (
          <IconButton
            label="Close layers"
            icon={X}
            onClick={actions.closeDrawer}
          />
        ) : null}
      </header>
      <LeftPanel place="island" />
      {layout === "full" ? (
        <ResizeHandle
          label="Resize layers panel"
          edge="right"
          value={width}
          min={LEFT_WIDTH.min}
          max={LEFT_WIDTH.max}
          onChange={actions.setLeftWidth}
        />
      ) : null}
    </Island>
  );
}
