import { Toggle } from "@base-ui/react/toggle";
import { ToggleGroup } from "@base-ui/react/toggle-group";
import {
  AppWindow,
  ChevronDown,
  Circle,
  Frame,
  Hand,
  type LucideIcon,
  Minus,
  MousePointer2,
  Square,
  Type,
} from "lucide-react";
import { motion } from "motion/react";
import { Fragment } from "react";
import { Icon } from "@/components/ui/icon";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { Tip } from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { springTransition } from "@/motion";
import type { EditorTool } from "@/shell/canvas-contract";
import { SHORTCUTS, TOOLS } from "@/shell/commands";
import { useEditor, useEditorState } from "@/shell/context";
import { formatShortcut } from "@/shell/shortcuts";

const TOOL_ICON: Record<EditorTool, LucideIcon> = {
  select: MousePointer2,
  pan: Hand,
  artboard: AppWindow,
  frame: Frame,
  text: Type,
  rectangle: Square,
  ellipse: Circle,
  line: Minus,
};

/*
 * A 36px round tool. The active tool sits on a solid iris disc that glides
 * from the last tool to the new one; tools press in while held.
 */
const toolClass =
  "relative isolate flex size-9 items-center justify-center rounded-full text-muted-foreground outline-none transition-[color,background-color,scale] duration-120 ease-delight not-data-pressed:hover:bg-accent not-data-pressed:hover:text-foreground focus-visible:focus-ring active:scale-92 data-disabled:opacity-40 data-pressed:text-primary-foreground data-pressed:[--focus-ring:var(--primary-foreground)]";

/** The active tool's disc, shared by every tool so it can glide between them. */
function ActiveDisc() {
  return (
    <motion.span
      aria-hidden="true"
      layoutId="dock-active-tool"
      transition={springTransition("layout")}
      className="absolute inset-0 -z-10 rounded-full bg-iris shadow-raised"
    />
  );
}

/**
 * The tool dock: a pill at the bottom centre with select and pan, a
 * divider, the creation tools and the zoom level. One tool is active at a
 * time; arrow keys move between tools and V, H, A, F, T, R, O and L pick
 * them from anywhere.
 */
export function ToolDock({
  className,
  compact = false,
}: {
  className?: string;
  /** On a phone: only Select and Pan, since review comes first there. */
  compact?: boolean;
}) {
  const { actions } = useEditor();
  const tool = useEditorState((s) => s.tool);
  const preview = useEditorState((s) => s.mode === "preview");

  return (
    <div
      className={cn(
        "flex h-11 items-center gap-0.5 rounded-full bg-island p-1 shadow-island inset-ring inset-ring-border",
        className,
      )}
    >
      <ToggleGroup
        aria-label="Tools"
        value={[tool]}
        onValueChange={(value) => {
          const next = value[0] as EditorTool | undefined;
          if (next) actions.setTool(next);
        }}
        loopFocus
        className="flex items-center gap-0.5"
      >
        {(compact ? TOOLS.slice(0, 2) : TOOLS).map(
          ({ tool: id, label, shortcut }, index) => (
            <Fragment key={id}>
              {index === 2 ? (
                <span aria-hidden="true" className="mx-1 h-6 w-px bg-border" />
              ) : null}
              <Tip label={label} shortcut={formatShortcut(shortcut)} side="top">
                <Toggle
                  value={id}
                  aria-label={label}
                  disabled={preview && id !== "select" && id !== "pan"}
                  className={toolClass}
                >
                  {tool === id ? <ActiveDisc /> : null}
                  <Icon icon={TOOL_ICON[id]} />
                </Toggle>
              </Tip>
            </Fragment>
          ),
        )}
      </ToggleGroup>
      <span aria-hidden="true" className="mx-1 h-6 w-px bg-border" />
      <ZoomMenu />
    </div>
  );
}

function ZoomMenu() {
  const { actions } = useEditor();
  const zoom = useEditorState((s) => s.zoom);
  const hasSelection = useEditorState((s) => s.selection.length > 0);
  const percent = `${Math.round(zoom * 100)}%`;

  return (
    <Menu>
      <Tip label="Zoom" side="top">
        <MenuTrigger
          aria-label={`Zoom, ${percent}`}
          className="group/zoom flex h-9 min-w-16 items-center justify-center gap-0.5 rounded-full px-2.5 font-medium text-sm text-muted-foreground tabular-nums outline-none transition-[color,background-color,scale] duration-120 ease-delight hover:bg-accent hover:text-foreground focus-visible:focus-ring active:scale-95 data-popup-open:bg-accent data-popup-open:text-foreground"
        >
          {percent}
          <Icon
            icon={ChevronDown}
            className="size-3.5 transition-transform duration-150 ease-delight group-data-popup-open/zoom:rotate-180"
          />
        </MenuTrigger>
      </Tip>
      <MenuContent side="top" align="end">
        <MenuItem
          onClick={actions.zoomIn}
          shortcut={formatShortcut(SHORTCUTS.zoomIn)}
        >
          Zoom in
        </MenuItem>
        <MenuItem
          onClick={actions.zoomOut}
          shortcut={formatShortcut(SHORTCUTS.zoomOut)}
        >
          Zoom out
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          onClick={actions.fitPage}
          shortcut={formatShortcut(SHORTCUTS.fitPage)}
        >
          Zoom to fit
        </MenuItem>
        <MenuItem
          onClick={actions.fitSelection}
          disabled={!hasSelection}
          shortcut={formatShortcut(SHORTCUTS.fitSelection)}
        >
          Zoom to selection
        </MenuItem>
        <MenuSeparator />
        {[0.5, 1, 2].map((level) => (
          <MenuItem
            key={level}
            onClick={() => actions.zoomTo(level)}
            shortcut={
              level === 1 ? formatShortcut(SHORTCUTS.zoom100) : undefined
            }
          >
            Zoom to {level * 100}%
          </MenuItem>
        ))}
      </MenuContent>
    </Menu>
  );
}
