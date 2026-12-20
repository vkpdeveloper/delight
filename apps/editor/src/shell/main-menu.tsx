import {
  ChevronDown,
  Command,
  History,
  Keyboard,
  LayoutGrid,
  Link as LinkIcon,
  Moon,
  PanelLeft,
  Presentation,
  Sparkles,
  Sun,
} from "lucide-react";
import { Icon } from "@/components/ui/icon";
import {
  Menu,
  MenuCheckboxItem,
  MenuContent,
  MenuItem,
  MenuLabel,
  MenuLinkItem,
  MenuRadioGroup,
  MenuRadioItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { Tip } from "@/components/ui/tooltip";
import { HOME_PATH } from "@/routes/match";
import { SHORTCUTS } from "@/shell/commands";
import { useEditor, useEditorState } from "@/shell/context";
import type { Theme } from "@/shell/editor-store";
import { DelightMark } from "@/shell/glyphs";
import { formatShortcut } from "@/shell/shortcuts";

/**
 * The Delight mark opens the editor menu: the way back to all projects,
 * commands, theme and help.
 */
export function MainMenu() {
  const { actions } = useEditor();
  const theme = useEditorState((s) => s.theme);
  const agentMotion = useEditorState((s) => s.agentMotion);
  const panelsHidden = useEditorState((s) => s.panelsHidden);
  const selected = useEditorState((s) => s.selection.length > 0);

  return (
    <Menu>
      <Tip label="Menu">
        <MenuTrigger
          aria-label="Delight menu"
          className="flex h-7 shrink-0 items-center gap-0.5 rounded-md pr-0.5 pl-1 text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:focus-ring data-popup-open:bg-accent"
        >
          <DelightMark />
          <Icon icon={ChevronDown} className="size-3" />
        </MenuTrigger>
      </Tip>
      <MenuContent className="min-w-60">
        <MenuLinkItem href={HOME_PATH}>
          <Icon icon={LayoutGrid} />
          All projects
        </MenuLinkItem>
        <MenuSeparator />
        <MenuItem
          onClick={() => actions.setCommandOpen(true)}
          shortcut={formatShortcut(SHORTCUTS.commandMenu)}
        >
          <Icon icon={Command} />
          Command menu
        </MenuItem>
        <MenuItem
          onClick={() => actions.setShortcutsOpen(true)}
          shortcut={formatShortcut(SHORTCUTS.shortcuts)}
        >
          <Icon icon={Keyboard} />
          Keyboard shortcuts
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          disabled={!selected}
          onClick={() => void actions.copySelectionReference()}
          shortcut={formatShortcut(SHORTCUTS.copyReference)}
        >
          <Icon icon={LinkIcon} />
          Copy selection reference
        </MenuItem>
        <MenuItem onClick={() => actions.setHistoryOpen(true)}>
          <Icon icon={History} />
          Version history
        </MenuItem>
        <MenuSeparator />
        <MenuRadioGroup
          value={theme}
          onValueChange={(value: Theme) => actions.setTheme(value)}
        >
          <MenuLabel>Editor theme</MenuLabel>
          <MenuRadioItem value="light">
            <Icon icon={Sun} />
            Light
          </MenuRadioItem>
          <MenuRadioItem value="dark">
            <Icon icon={Moon} />
            Dark
          </MenuRadioItem>
        </MenuRadioGroup>
        <MenuSeparator />
        <MenuCheckboxItem
          checked={agentMotion}
          onCheckedChange={(checked) => actions.setAgentMotion(checked)}
        >
          <Icon icon={Sparkles} />
          Agent animation
        </MenuCheckboxItem>
        <MenuSeparator />
        <MenuItem
          onClick={actions.togglePanels}
          shortcut={formatShortcut(SHORTCUTS.focusMode)}
        >
          <Icon icon={PanelLeft} />
          {panelsHidden ? "Show panels" : "Hide panels"}
        </MenuItem>
        <MenuItem
          onClick={() => actions.setPresenting(true)}
          shortcut={formatShortcut(SHORTCUTS.present)}
        >
          <Icon icon={Presentation} />
          Present
        </MenuItem>
      </MenuContent>
    </Menu>
  );
}

/** The current page as a small dropdown under the project name. */
export function PageMenu() {
  const { data, actions } = useEditor();
  const pageId = useEditorState((s) => s.pageId);
  const page = data.pages.find((p) => p.id === pageId);

  return (
    <Menu>
      <MenuTrigger
        aria-label={`Page: ${page?.name ?? "none"}`}
        className="-ml-1 flex h-5 max-w-full items-center gap-0.5 rounded-sm px-1 text-muted-foreground text-xs outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:focus-ring data-popup-open:bg-accent"
      >
        <span className="truncate">{page?.name}</span>
        <Icon icon={ChevronDown} className="size-3 shrink-0" />
      </MenuTrigger>
      <MenuContent>
        <MenuRadioGroup
          value={pageId}
          onValueChange={(value: string) => actions.setPage(value)}
        >
          <MenuLabel>Pages</MenuLabel>
          {data.pages.map((p) => (
            <MenuRadioItem key={p.id} value={p.id}>
              {p.name}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuContent>
    </Menu>
  );
}
