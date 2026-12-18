import { Autocomplete } from "@base-ui/react/autocomplete";
import { Search } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { Dialog, DialogContent, DialogTitle } from "@/components/ui/dialog";
import { Icon } from "@/components/ui/icon";
import { Kbd } from "@/components/ui/kbd";
import type { ShellData } from "@/data/model";
import { walkLayers } from "@/data/stand-in";
import {
  agentCommands,
  availableCommands,
  type Command,
} from "@/shell/commands";
import { useEditor, useEditorState } from "@/shell/context";
import type { EditorState } from "@/shell/editor-store";
import { formatShortcut } from "@/shell/shortcuts";

export interface MenuEntry {
  id: string;
  label: string;
  /** Where it is, for layers: the artboard and page. */
  detail?: string;
  shortcut?: string;
  run(): void;
}

export interface MenuGroup {
  value: string;
  items: MenuEntry[];
}

const MAX_LAYERS = 8;

function matches(text: string, words: readonly string[]): boolean {
  const haystack = text.toLowerCase();
  return words.every((word) => haystack.includes(word));
}

/**
 * The command menu's results for a query: every command that applies
 * now, then, once something is typed, layers anywhere in the project.
 * Labels that start with the query come first.
 */
export function commandMenuGroups(
  query: string,
  commands: readonly Command[],
  state: EditorState,
  data: ShellData,
  focusNode: (id: string) => void,
): MenuGroup[] {
  const trimmed = query.trim().toLowerCase();
  const words = trimmed.split(/\s+/).filter(Boolean);
  const groups = new Map<string, MenuEntry[]>();

  const ranked = availableCommands(commands, state)
    .filter((command) =>
      matches(
        `${command.label} ${command.keywords ?? ""} ${command.group}`,
        words,
      ),
    )
    .map((command, index) => ({
      command,
      rank: trimmed && command.label.toLowerCase().startsWith(trimmed) ? 0 : 1,
      index,
    }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index);

  for (const { command } of ranked) {
    const list = groups.get(command.group) ?? [];
    list.push({
      id: command.id,
      label: command.label,
      shortcut: command.shortcut ? formatShortcut(command.shortcut) : undefined,
      run: command.run,
    });
    groups.set(command.group, list);
  }

  const result: MenuGroup[] = [...groups].map(([value, items]) => ({
    value,
    items,
  }));

  if (words.length > 0) {
    const layers: MenuEntry[] = [];
    for (const page of data.pages) {
      for (const artboard of page.artboards) {
        walkLayers([artboard], (node) => {
          if (layers.length >= MAX_LAYERS || !matches(node.name, words)) return;
          layers.push({
            id: `layer.${node.id}`,
            label: node.name,
            detail:
              node.id === artboard.id
                ? page.name
                : `${artboard.name} · ${page.name}`,
            run: () => focusNode(node.id),
          });
        });
      }
    }
    if (layers.length > 0) result.push({ value: "Layers", items: layers });
  }

  return result;
}

const nextFrame = (run: () => void) =>
  typeof requestAnimationFrame === "function"
    ? requestAnimationFrame(run)
    : setTimeout(run, 0);

/**
 * ⌘K: one search over every action in the editor and every layer in the
 * project. Arrow keys move, Enter runs, Esc closes.
 */
export function CommandMenu() {
  const { actions } = useEditor();
  const open = useEditorState((s) => s.commandOpen);
  // A fresh search each time the menu opens, while the closing one keeps
  // its results on screen as it fades out.
  const session = useRef(0);
  const wasOpen = useRef(false);
  if (open && !wasOpen.current) session.current += 1;
  wasOpen.current = open;

  return (
    <Dialog open={open} onOpenChange={(next) => actions.setCommandOpen(next)}>
      <CommandMenuContent key={session.current} />
    </Dialog>
  );
}

function CommandMenuContent() {
  const { actions, commands, data, store } = useEditor();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  // What applies is read once when the menu opens.
  const [state] = useState(() => store.get());

  // Agents come and go, so their Follow commands are read at open too.
  const [all] = useState(() => [...commands, ...agentCommands(actions, data)]);
  const groups = useMemo(
    () => commandMenuGroups(query, all, state, data, actions.focusNode),
    [query, all, state, data, actions],
  );

  const run = (entry: MenuEntry) => {
    actions.setCommandOpen(false);
    // Let the menu close and hand focus back before the command moves it.
    nextFrame(() => entry.run());
  };

  return (
    <DialogContent
      initialFocus={inputRef}
      className="w-[min(560px,calc(100vw-24px))]"
    >
      <DialogTitle className="sr-only">Command menu</DialogTitle>
      <Autocomplete.Root
        items={groups}
        filter={null}
        value={query}
        onValueChange={setQuery}
        itemToStringValue={(entry: MenuEntry) => entry.label}
        inline
        open
        autoHighlight="always"
        keepHighlight
      >
        <div className="flex h-13 shrink-0 items-center gap-2.5 border-b px-4">
          <Icon icon={Search} className="size-4.5 text-muted-foreground" />
          <Autocomplete.Input
            ref={inputRef}
            aria-label="Search commands and layers"
            placeholder="Search commands and layers"
            className="h-full min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground"
          />
        </div>
        <Autocomplete.Empty className="px-4 py-10 text-center text-muted-foreground text-sm empty:hidden">
          No commands or layers match “{query.trim()}”.
        </Autocomplete.Empty>
        <Autocomplete.List className="scrollbar-quiet max-h-[min(420px,56vh)] scroll-py-2 overflow-y-auto overscroll-contain p-2 empty:hidden">
          {(group: MenuGroup) => (
            <Autocomplete.Group
              key={group.value}
              items={group.items}
              className="pb-1"
            >
              <Autocomplete.GroupLabel className="px-2.5 pt-2 pb-1 font-medium text-2xs text-muted-foreground">
                {group.value}
              </Autocomplete.GroupLabel>
              <Autocomplete.Collection>
                {(entry: MenuEntry) => (
                  <Autocomplete.Item
                    key={entry.id}
                    value={entry}
                    onClick={() => run(entry)}
                    className="flex h-9 cursor-default select-none items-center gap-2 rounded-lg px-2.5 text-sm outline-none transition-colors duration-75 data-highlighted:bg-accent"
                  >
                    <span className="truncate">{entry.label}</span>
                    {entry.detail ? (
                      <span className="truncate text-muted-foreground text-xs">
                        {entry.detail}
                      </span>
                    ) : null}
                    {entry.shortcut ? (
                      <Kbd className="ml-auto">{entry.shortcut}</Kbd>
                    ) : null}
                  </Autocomplete.Item>
                )}
              </Autocomplete.Collection>
            </Autocomplete.Group>
          )}
        </Autocomplete.List>
      </Autocomplete.Root>
      <div className="flex h-9 shrink-0 items-center gap-4 border-t bg-canvas/60 px-4 text-2xs text-muted-foreground">
        <span className="flex items-center gap-1">
          <Kbd>↑</Kbd>
          <Kbd>↓</Kbd>
          to move
        </span>
        <span className="flex items-center gap-1">
          <Kbd>↵</Kbd>
          to run
        </span>
        <span className="ml-auto flex items-center gap-1">
          <Kbd>Esc</Kbd>
          to close
        </span>
      </div>
    </DialogContent>
  );
}
