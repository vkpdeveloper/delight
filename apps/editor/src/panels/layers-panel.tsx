import { Collapsible } from "@base-ui/react/collapsible";
import { ChevronRight, EyeOff, File, Lock, Search, X } from "lucide-react";
import { type KeyboardEvent, useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import { LayerIcon } from "@/panels/layer-icon";
import { type LayerRow, visibleLayerRows } from "@/panels/layer-rows";
import { useEditor, useEditorState } from "@/shell/context";

/**
 * Pages and the layer tree. This is the shell's own simple tree over
 * stand-in data; the layers and search work replaces the tree with the
 * virtualized one once the document model is wired up.
 */
export function LayersPanel({ idPrefix }: { idPrefix: string }) {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageList />
      <LayerSearch idPrefix={idPrefix} />
      <LayerTree />
    </div>
  );
}

function PageList() {
  const { data, actions } = useEditor();
  const pageId = useEditorState((s) => s.pageId);

  return (
    <Collapsible.Root defaultOpen className="shrink-0 border-b px-2 pb-2">
      <Collapsible.Trigger className="group/pages flex h-7 w-full items-center gap-1 rounded-md px-1 text-left text-2xs text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring">
        <Icon
          icon={ChevronRight}
          className="size-3.5 transition-transform duration-150 ease-delight group-data-panel-open/pages:rotate-90"
        />
        Pages
        <span className="ml-auto tabular-nums">{data.pages.length}</span>
      </Collapsible.Trigger>
      <Collapsible.Panel className="h-(--collapsible-panel-height) overflow-hidden transition-[height,opacity] duration-200 ease-delight data-ending-style:h-0 data-ending-style:opacity-0 data-starting-style:h-0 data-starting-style:opacity-0">
        <ul aria-label="Pages" className="flex flex-col gap-px">
          {data.pages.map((page) => {
            const current = page.id === pageId;
            return (
              <li key={page.id}>
                <button
                  type="button"
                  aria-current={current ? "page" : undefined}
                  onClick={() => actions.setPage(page.id)}
                  className={cn(
                    "flex h-7 w-full items-center gap-2 rounded-md px-2 text-left text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring",
                    current && "bg-iris-soft text-iris hover:bg-iris-soft",
                  )}
                >
                  <Icon
                    icon={File}
                    className={current ? "text-iris" : "text-muted-foreground"}
                  />
                  <span className="truncate">{page.name}</span>
                </button>
              </li>
            );
          })}
        </ul>
      </Collapsible.Panel>
    </Collapsible.Root>
  );
}

function LayerSearch({ idPrefix }: { idPrefix: string }) {
  const { actions } = useEditor();
  const query = useEditorState((s) => s.layerQuery);

  return (
    <div className="shrink-0 px-2 pt-2 pb-1">
      <Field
        id={`${idPrefix}-layer-search`}
        data-layer-search=""
        type="search"
        label="Find a layer"
        placeholder="Find a layer"
        autoComplete="off"
        spellCheck={false}
        prefix={<Icon icon={Search} className="size-3.5" />}
        value={query}
        onChange={(event) => actions.setLayerQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape" && query) {
            event.preventDefault();
            actions.setLayerQuery("");
          }
        }}
        suffix={
          query ? (
            <Button
              variant="ghost"
              size="icon"
              aria-label="Clear search"
              className="size-5 text-muted-foreground"
              onClick={() => actions.setLayerQuery("")}
            >
              <Icon icon={X} className="size-3.5" />
            </Button>
          ) : null
        }
        className="[&_input::-webkit-search-cancel-button]:hidden"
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
      <p className="px-4 py-6 text-center text-muted-foreground text-xs">
        {query ? `No layers match “${query}”.` : "This page is empty."}
      </p>
    );
  }

  return (
    <div
      role="tree"
      aria-label="Layers"
      aria-multiselectable="true"
      className="scrollbar-quiet min-h-0 flex-1 overflow-y-auto px-2 pt-1 pb-2"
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
            style={{ paddingLeft: 4 + row.depth * 12 }}
            className={cn(
              "group/row flex h-7.5 cursor-default select-none items-center gap-1.5 rounded-md pr-2 text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
              isSelected && "bg-iris-soft text-iris hover:bg-iris-soft",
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
                "min-w-0 flex-1 truncate",
                node.kind === "artboard" && "font-medium",
              )}
            >
              {node.name}
            </span>
            {node.locked ? (
              <Icon icon={Lock} className="size-3.5 text-muted-foreground" />
            ) : null}
            {node.hidden ? (
              <Icon icon={EyeOff} className="size-3.5 text-muted-foreground" />
            ) : null}
          </div>
        );
      })}
    </div>
  );
}
