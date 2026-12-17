import { X } from "lucide-react";
import { IconButton } from "@/components/ui/icon-button";
import { LeftPanel } from "@/panels/left-panel";
import { useEditor, useEditorState } from "@/shell/context";
import { LEFT_WIDTH } from "@/shell/editor-store";
import { Island } from "@/shell/island";
import type { ShellLayout } from "@/shell/layout";
import { MainMenu, PageMenu } from "@/shell/main-menu";
import { ResizeHandle } from "@/shell/resize-handle";
import { SaveState } from "@/shell/save-state";

/**
 * The left island: the Delight menu, project and page, save state, then
 * Layers, Library and Assets, with the component and token counts below.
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
      ? s.drawer === "left" && !s.panelsHidden && !s.presenting
      : !s.panelsHidden && !s.presenting,
  );

  return (
    <Island
      side="left"
      label="Layers"
      layout={layout}
      open={open}
      width={width}
    >
      <header className="flex h-11 shrink-0 items-center gap-1.5 pr-2 pl-1.5">
        <MainMenu />
        <div className="flex min-w-0 flex-1 flex-col">
          <Title className="truncate font-medium text-sm leading-4">
            {data.project.name}
          </Title>
          <PageMenu />
        </div>
        <SaveState />
        {layout === "pane" ? (
          <IconButton
            label="Close layers"
            icon={X}
            onClick={actions.closeDrawer}
          />
        ) : null}
      </header>
      <LeftPanel idPrefix="island" />
      <footer className="flex h-8 shrink-0 items-center gap-3 border-t px-3 text-2xs text-muted-foreground tabular-nums">
        <span>{data.project.componentCount} components</span>
        <span>{data.project.tokenCount} tokens</span>
      </footer>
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
