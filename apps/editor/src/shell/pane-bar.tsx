import { CircleAlert, PanelLeft, PanelRight, Play } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { Tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { SHORTCUTS } from "@/shell/commands";
import { useEditor, useEditorState } from "@/shell/context";
import type { ShellLayout } from "@/shell/layout";
import { MainMenu, PageMenu } from "@/shell/main-menu";
import { HeaderActions } from "@/shell/right-island";
import { SaveState } from "@/shell/save-state";
import { formatShortcut } from "@/shell/shortcuts";
import { PresenceSlot } from "@/shell/slot-content";

const pill =
  "pointer-events-auto flex h-10 min-w-0 items-center gap-1 rounded-xl bg-island px-1.5 shadow-island inset-ring inset-ring-border";

/**
 * The top bar of the narrow layouts. In the agent pane it opens the two
 * drawers; on a phone it carries the menu, and the bottom sheet holds the
 * panels. Issues, Follow (from an agent's card) and Preview all work from
 * here, with no second window.
 */
export function PaneBar({ layout }: { layout: Exclude<ShellLayout, "full"> }) {
  const { data, actions } = useEditor();
  const drawer = useEditorState((s) => s.drawer);
  const hidden = useEditorState((s) => s.presenting || s.mode === "preview");
  const preview = useEditorState((s) => s.mode === "preview");
  const issueCount = data.issues.length;

  return (
    <div
      inert={hidden}
      data-pane-bar={layout}
      className={cn(
        "pointer-events-none absolute inset-x-2 top-2 z-20 flex items-start justify-between gap-2 transition-[opacity,translate] duration-220 ease-delight",
        hidden && "-translate-y-2 opacity-0",
      )}
    >
      <div className={pill}>
        {layout === "pane" ? (
          <IconButton
            label="Layers"
            icon={PanelLeft}
            shortcut={formatShortcut(SHORTCUTS.layers)}
            aria-expanded={drawer === "left"}
            data-drawer-trigger="left"
            onClick={() => actions.toggleDrawer("left")}
          />
        ) : (
          <MainMenu />
        )}
        <div className="flex min-w-0 flex-col pr-1 pl-0.5">
          <h1 className="truncate font-medium text-sm leading-4">
            {data.project.name}
          </h1>
          <PageMenu />
        </div>
        <SaveState className="hidden min-[420px]:flex" />
      </div>

      <div className={cn(pill, "shrink-0")}>
        <PresenceSlot className="mr-1" />
        {issueCount > 0 ? (
          <Tip label="Issues" shortcut={formatShortcut(SHORTCUTS.issues)}>
            <Button
              variant="ghost"
              size="sm"
              aria-label={`Issues, ${issueCount}`}
              className="gap-1 px-1.5 text-muted-foreground hover:text-foreground"
              onClick={() => actions.showRight("issues")}
            >
              <Icon icon={CircleAlert} />
              <span className="tabular-nums">{issueCount}</span>
            </Button>
          </Tip>
        ) : null}
        {layout === "pane" ? (
          <>
            <HeaderActions compact />
            <IconButton
              label="Inspector"
              icon={PanelRight}
              shortcut={formatShortcut(SHORTCUTS.design)}
              aria-expanded={drawer === "right"}
              data-drawer-trigger="right"
              onClick={() => actions.toggleDrawer("right")}
            />
          </>
        ) : (
          <IconButton
            label="Preview"
            icon={Play}
            shortcut={formatShortcut(SHORTCUTS.preview)}
            aria-pressed={preview}
            onClick={actions.togglePreview}
          />
        )}
      </div>
    </div>
  );
}
