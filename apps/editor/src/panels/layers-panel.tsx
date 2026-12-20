import { Check, ChevronRight, EyeOff, Lock, Search } from "lucide-react";
import {
  type KeyboardEvent,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { PanelSearch, PanelSectionHeader } from "@/components/ui/panel-section";
import { ScrollArea } from "@/components/ui/scroll-area";
import { cn } from "@/lib/utils";
import { LayerIcon } from "@/panels/layer-icon";
import { type LayerRow, visibleLayerRows } from "@/panels/layer-rows";
import { SHORTCUTS } from "@/shell/commands";
import { useEditor, useEditorState } from "@/shell/context";
import { formatShortcut } from "@/shell/shortcuts";

/**
 * Pages and the layer tree. This is the shell's own simple tree over
 * stand-in data; the layers and search work replaces the tree with the
 * virtualized one once the document model is wired up. It keeps the same
 * grid as the real panels (see components/ui/panel-section).
 */
export function LayersPanel({ idPrefix }: { idPrefix: string }) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageList />
      <div className="flex min-h-0 flex-1 flex-col border-t pt-1">
        <LayerSearch idPrefix={idPrefix} />
        <LayerTree />
      </div>
    </div>
  );
}

function PageList() {
  const { data, actions } = useEditor();
  const pageId = useEditorState((s) => s.pageId);
  const [open, setOpen] = useState(true);
  const listId = useId();
  const current = data.pages.find((page) => page.id === pageId);

  return (
    <section
      aria-label="Pages"
      className={cn(
        "flex max-h-[40%] shrink-0 flex-col",
        open ? "pb-2" : "pb-1",
      )}
    >
      <PanelSectionHeader
        title="Pages"
        open={open}
        onOpenChange={setOpen}
        controls={listId}
        detail={open ? undefined : current?.name}
      />
      <ScrollArea id={listId} hidden={!open} className="min-h-0">
        <ul aria-label="Page list" className="flex flex-col px-2">
          {data.pages.map((page) => {
            const isCurrent = page.id === pageId;
            return (
              <li key={page.id}>
                <button
                  type="button"
                  aria-current={isCurrent ? "page" : undefined}
                  onClick={() => actions.setPage(page.id)}
                  className={cn(
                    "flex h-7.5 w-full items-center rounded-md pr-2 pl-1 text-left text-sm outline-none transition-colors hover:bg-accent focus-visible:focus-ring",
                    isCurrent && "font-medium",
                  )}
                >
                  <span className="flex size-4 shrink-0 items-center justify-center">
                    {isCurrent ? (
                      <Icon icon={Check} className="size-3.5" />
                    ) : null}
                  </span>
                  <span className="truncate">{page.name}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </ScrollArea>
    </section>
  );
}

function LayerSearch({ idPrefix }: { idPrefix: string }) {
  const { actions } = useEditor();
  const query = useEditorState((s) => s.layerQuery);
  const [searching, setSearching] = useState(query !== "");
  const inputRef = useRef<HTMLInputElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  // Only opening the search takes focus; a field that mounts open because a
  // query is already set (switching tabs back, the other layout) leaves it.
  const focusOnOpen = useRef(false);

  useEffect(() => {
    if (searching && focusOnOpen.current) {
      focusOnOpen.current = false;
      inputRef.current?.focus();
    }
  }, [searching]);

  const close = () => {
    actions.setLayerQuery("");
    setSearching(false);
    requestAnimationFrame(() => buttonRef.current?.focus());
  };

  if (!searching && query === "") {
    return (
      <PanelSectionHeader
        title="Layers"
        actions={
          <IconButton
            ref={buttonRef}
            data-layer-search=""
            label="Find layers"
            shortcut={formatShortcut(SHORTCUTS.findLayer)}
            icon={Search}
            className="size-6"
            onClick={() => {
              focusOnOpen.current = true;
              setSearching(true);
            }}
          />
        }
      />
    );
  }

  return (
    <div className="flex h-8 shrink-0 items-center px-2">
      <PanelSearch
        id={`${idPrefix}-layer-search`}
        data-layer-search=""
        inputRef={inputRef}
        label="Find layers"
        value={query}
        onValueChange={actions.setLayerQuery}
        onClose={close}
        onBlur={() => {
          if (query === "" && document.hasFocus()) setSearching(false);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Escape") return;
          event.preventDefault();
          if (query) {
            // Clearing keeps the field open, so focus stays in it.
            actions.setLayerQuery("");
            setSearching(true);
          } else {
            close();
          }
        }}
        className="flex-1"
      />
    </div>
  );
}

function LayerTree() {
  const { data, actions } = useEditor();
  const pageId = useEditorState((s) => s.pageId);
  const query = useEditorState((s) => s.layerQuery);
  const selection = useEditorState((s) => s.selection);
  const page = data.pages.find((p) => p.id === pageId) ?? data.pages[0];

  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set(page?.artboards.map((a) => a.id) ?? []),
  );
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const rowRefs = useRef(new Map<string, HTMLDivElement>());

  const rows = useMemo(
    () => visibleLayerRows(page?.artboards ?? [], expanded, query),
    [page, expanded, query],
  );
  const selected = useMemo(() => new Set(selection), [selection]);

  // Keep one row tabbable: the focused one, else the selection, else the first.
  const tabbableId =
    rows.find((r) => r.node.id === focusedId)?.node.id ??
    rows.find((r) => selected.has(r.node.id))?.node.id ??
    rows[0]?.node.id;

  const toggle = (id: string, open?: boolean) => {
    setExpanded((current) => {
      const next = new Set(current);
      const shouldOpen = open ?? !next.has(id);
      if (shouldOpen) next.add(id);
      else next.delete(id);
      return next;
    });
  };

  const focusRow = (id: string | undefined) => {
    if (!id) return;
    setFocusedId(id);
    rowRefs.current.get(id)?.focus();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>, row: LayerRow) => {
    const index = rows.indexOf(row);
    switch (event.key) {
      case "ArrowDown":
        focusRow(rows[index + 1]?.node.id);
        break;
      case "ArrowUp":
        focusRow(rows[index - 1]?.node.id);
        break;
      case "Home":
        focusRow(rows[0]?.node.id);
        break;
      case "End":
        focusRow(rows.at(-1)?.node.id);
        break;
      case "ArrowRight":
        if (row.hasChildren && !row.expanded) toggle(row.node.id, true);
        else if (row.expanded) focusRow(rows[index + 1]?.node.id);
        break;
      case "ArrowLeft":
        if (row.expanded && !query) toggle(row.node.id, false);
        else focusRow(row.parentId ?? undefined);
        break;
      case "Enter":
      case " ":
        actions.select([row.node.id]);
        break;
      default:
        return;
    }
    event.preventDefault();
  };

  if (rows.length === 0) {
    return (
      <p className="py-1.5 pr-3 pl-7 text-muted-foreground text-sm">
        {query ? `No layers match “${query}”.` : "This page is empty."}
      </p>
    );
  }

  return (
    <ScrollArea className="min-h-0 flex-1">
      <div
        role="tree"
        aria-label="Layers"
        aria-multiselectable="true"
        className="px-2 pb-2"
      >
        {rows.map((row) => {
          const { node } = row;
          const isSelected = selected.has(node.id);
          return (
            <div
              key={node.id}
              ref={(element) => {
                if (element) rowRefs.current.set(node.id, element);
                else rowRefs.current.delete(node.id);
              }}
              role="treeitem"
              aria-level={row.depth + 1}
              aria-posinset={row.posInSet}
              aria-setsize={row.setSize}
              aria-selected={isSelected}
              aria-expanded={row.hasChildren ? row.expanded : undefined}
              tabIndex={node.id === tabbableId ? 0 : -1}
              onFocus={() => setFocusedId(node.id)}
              onKeyDown={(event) => onKeyDown(event, row)}
              onClick={(event) => {
                const target = event.target as HTMLElement;
                if (row.hasChildren && target.closest("[data-chevron]")) {
                  toggle(node.id);
                  return;
                }
                if (event.metaKey || event.ctrlKey || event.shiftKey) {
                  actions.select(
                    isSelected
                      ? selection.filter((id) => id !== node.id)
                      : [...selection, node.id],
                  );
                } else {
                  actions.select([node.id]);
                }
              }}
              style={{ paddingLeft: 4 + row.depth * 16 }}
              className={cn(
                "group/row flex h-7.5 cursor-default select-none items-center rounded-md pr-2 text-sm outline-none transition-colors hover:bg-accent focus-visible:focus-ring",
                isSelected && "bg-iris-soft hover:bg-iris-soft",
                node.hidden && "text-muted-foreground",
              )}
            >
              <span
                data-chevron=""
                className={cn(
                  "flex size-4 shrink-0 items-center justify-center text-muted-foreground",
                  !row.hasChildren && "invisible",
                )}
              >
                <Icon
                  icon={ChevronRight}
                  className={cn(
                    "size-3.5 transition-transform duration-150 ease-delight",
                    row.expanded && "rotate-90",
                  )}
                />
              </span>
              <LayerIcon
                kind={node.kind}
                className={isSelected ? "text-iris" : "text-muted-foreground"}
              />
              <span
                className={cn(
                  "ml-1.5 min-w-0 flex-1 truncate",
                  node.kind === "artboard" && "font-medium",
                )}
              >
                {node.name}
              </span>
              {node.locked ? (
                <Icon
                  icon={Lock}
                  className="ml-1 size-3.5 text-muted-foreground"
                />
              ) : null}
              {node.hidden ? (
                <Icon
                  icon={EyeOff}
                  className="ml-1 size-3.5 text-muted-foreground"
                />
              ) : null}
            </div>
          );
        })}
      </div>
    </ScrollArea>
  );
}
