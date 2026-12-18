// The pages list: add, find, reorder, rename, duplicate and delete pages.
// Deleting a page with artboards or people on it asks first and lists them.

import { newPageId, type Op, type Page } from "@delight/protocol";
import { Check, Plus } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import {
  type DragEvent,
  type KeyboardEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  FloatingPortal,
  pointBox,
  useCloseWithHost,
  useFloatingPosition,
} from "@/components/ui/floating";
import { Icon } from "@/components/ui/icon";
import { IconButton } from "@/components/ui/icon-button";
import { popupSurface } from "@/components/ui/motion";
import { PanelSearch, PanelSectionHeader } from "@/components/ui/panel-section";
import { cn } from "@/lib/utils";
import { DeletePageDialog } from "./DeletePageDialog";
import {
  createPageOp,
  deletePageOp,
  duplicatePageOp,
  filterPages,
  movePageOp,
  needsConfirmation,
  nextPageName,
  pageAfterDelete,
  pageImpact,
  placePageOp,
  renamePageOp,
  sortPages,
} from "./model";
import { durations, easings, seconds } from "./motion";
import type { PagesPanelProps } from "./types";

interface MenuState {
  pageId: string;
  x: number;
  y: number;
}

interface MenuItem {
  id: string;
  label: string;
  shortcut: string;
  disabled?: boolean;
  destructive?: boolean;
  run: () => void;
}

function isMac(): boolean {
  return (
    typeof navigator !== "undefined" &&
    /Mac|iP(hone|ad)/.test(navigator.userAgent)
  );
}

function PageMenu({
  items,
  x,
  y,
  onClose,
}: {
  items: readonly MenuItem[];
  x: number;
  y: number;
  onClose: () => void;
}) {
  // Rendered into <body>, so the Pages island can't clip it or become the
  // box its fixed position is measured from, and kept inside the window.
  const ref = useRef<HTMLDivElement>(null);
  const position = useFloatingPosition(ref, true, () => pointBox(x, y), {
    offset: 0,
  });
  const reduced = useReducedMotion() ?? false;
  // Hiding the panels closes the menu rather than leaving it on screen.
  useCloseWithHost(onClose);

  useEffect(() => {
    ref.current
      ?.querySelector<HTMLButtonElement>("button:not(:disabled)")
      ?.focus();
  }, []);

  useEffect(() => {
    const close = (event: PointerEvent) => {
      if (
        !(event.target instanceof Node) ||
        !ref.current?.contains(event.target)
      ) {
        onClose();
      }
    };
    document.addEventListener("pointerdown", close);
    return () => document.removeEventListener("pointerdown", close);
  }, [onClose]);

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const buttons = Array.from(
      ref.current?.querySelectorAll<HTMLButtonElement>(
        "button:not(:disabled)",
      ) ?? [],
    );
    const index = buttons.indexOf(event.currentTarget);
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      const step = event.key === "ArrowDown" ? 1 : -1;
      buttons[(index + step + buttons.length) % buttons.length]?.focus();
    } else if (event.key === "Escape" || event.key === "Tab") {
      event.preventDefault();
      onClose();
    }
  };

  return (
    <FloatingPortal>
      <motion.div
        ref={ref}
        aria-label="Page actions"
        className={cn(
          popupSurface,
          "z-50 max-h-[calc(100dvh-16px)] min-w-44 overflow-y-auto p-1 text-sm",
        )}
        style={position.style}
        initial={reduced ? false : { opacity: 0, y: 4 }}
        animate={{ opacity: 1, y: 0 }}
        transition={{
          duration: seconds(durations.fast),
          ease: easings.standard,
        }}
      >
        {items.map((item) => (
          <button
            key={item.id}
            type="button"
            disabled={item.disabled}
            onKeyDown={onKeyDown}
            onClick={() => {
              item.run();
              onClose();
            }}
            className={`flex h-[30px] w-full items-center gap-6 rounded-md px-2 text-left outline-none hover:bg-accent focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50 ${
              item.destructive ? "text-destructive" : ""
            }`}
          >
            <span className="flex-1">{item.label}</span>
            <kbd className="font-sans text-xs text-muted-foreground">
              {item.shortcut}
            </kbd>
          </button>
        ))}
      </motion.div>
    </FloatingPortal>
  );
}

function RenameField({
  initial,
  onCommit,
  onCancel,
}: {
  initial: string;
  onCommit: (name: string) => void;
  onCancel: () => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const done = useRef(false);

  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);

  const finish = (commit: boolean) => {
    if (done.current) {
      return;
    }
    done.current = true;
    const value = ref.current?.value.trim() ?? "";
    if (commit && value !== "" && value !== initial) {
      onCommit(value);
    } else {
      onCancel();
    }
  };

  return (
    <input
      ref={ref}
      aria-label="Page name"
      defaultValue={initial}
      className="h-7.5 w-full rounded-md bg-field pr-2 pl-5 text-sm outline-none ring-2 ring-ring"
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          finish(true);
        } else if (event.key === "Escape") {
          event.preventDefault();
          finish(false);
        }
      }}
      onBlur={() => finish(true)}
    />
  );
}

export function PagesPanel({
  pages,
  artboards,
  presence,
  currentPageId,
  onOpenPage,
  onWrite,
  renderActor,
  createId = newPageId,
}: PagesPanelProps) {
  const reduced = useReducedMotion() ?? false;
  const mac = useMemo(isMac, []);
  const sorted = useMemo(() => sortPages(pages), [pages]);
  const [query, setQuery] = useState("");
  const shown = useMemo(() => filterPages(sorted, query), [sorted, query]);
  const filtering = query.trim() !== "";
  // The list folds away under its title, which then names the current page.
  const [open, setOpen] = useState(true);
  const listId = useId();

  const [renamingId, setRenamingId] = useState<string>();
  const [pendingDeleteId, setPendingDeleteId] = useState<string>();
  const [menu, setMenu] = useState<MenuState>();
  const [dragId, setDragId] = useState<string>();
  const [dropMark, setDropMark] = useState<{
    pageId: string;
    placement: "before" | "after";
  }>();
  const listRef = useRef<HTMLUListElement>(null);
  const focusAfterRef = useRef<string | undefined>(undefined);

  const focusPage = useCallback((pageId: string) => {
    listRef.current
      ?.querySelector<HTMLButtonElement>(`[data-page-id="${pageId}"]`)
      ?.focus();
  }, []);

  // Return focus to a page's row after renaming, or after a dialog or menu.
  useEffect(() => {
    if (renamingId !== undefined || pendingDeleteId !== undefined) {
      return;
    }
    if (menu !== undefined) {
      return;
    }
    const pageId = focusAfterRef.current;
    if (pageId !== undefined) {
      focusAfterRef.current = undefined;
      focusPage(pageId);
    }
  }, [renamingId, pendingDeleteId, menu, focusPage]);

  const write = (op: Op | undefined, label: string) => {
    if (op !== undefined) {
      onWrite([op], label);
    }
  };

  const addPage = () => {
    setOpen(true);
    const id = createId();
    write(
      createPageOp(id, nextPageName(sorted), currentPageId),
      "Adding a page",
    );
    setQuery("");
    setRenamingId(id);
  };

  const duplicate = (page: Page) => {
    write(duplicatePageOp(page, createId()), "Duplicating a page");
  };

  const move = (pageId: string, delta: -1 | 1) => {
    if (!filtering) {
      write(movePageOp(sorted, pageId, delta), "Moving a page");
    }
  };

  const commitDelete = (pageId: string) => {
    focusAfterRef.current = pageAfterDelete(sorted, pageId);
    write(deletePageOp(pageId), "Deleting a page");
    if (pageId === currentPageId) {
      const next = pageAfterDelete(sorted, pageId);
      if (next !== undefined) {
        onOpenPage(next);
      }
    }
  };

  const requestDelete = (pageId: string) => {
    if (sorted.length <= 1) {
      return;
    }
    if (needsConfirmation(pageImpact(pageId, artboards, presence))) {
      focusAfterRef.current = pageId;
      setPendingDeleteId(pageId);
    } else {
      commitDelete(pageId);
    }
  };

  const startRename = (pageId: string) => {
    focusAfterRef.current = pageId;
    setRenamingId(pageId);
  };

  const openMenuFor = (pageId: string, x: number, y: number) => {
    focusAfterRef.current = pageId;
    setMenu({ pageId, x, y });
  };

  const onRowKey = (page: Page, event: KeyboardEvent<HTMLButtonElement>) => {
    const mod = event.metaKey || event.ctrlKey;
    const index = shown.findIndex((item) => item.id === page.id);
    let handled = true;
    if (event.altKey && event.key === "ArrowUp") {
      move(page.id, -1);
    } else if (event.altKey && event.key === "ArrowDown") {
      move(page.id, 1);
    } else if (mod && event.code === "KeyD") {
      duplicate(page);
    } else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      const next = shown[index + (event.key === "ArrowUp" ? -1 : 1)];
      if (next !== undefined) {
        focusPage(next.id);
      }
    } else if (event.key === "F2") {
      startRename(page.id);
    } else if (event.key === "Delete" || event.key === "Backspace") {
      requestDelete(page.id);
    } else if (
      event.key === "ContextMenu" ||
      (event.key === "F10" && event.shiftKey)
    ) {
      const box = event.currentTarget.getBoundingClientRect();
      openMenuFor(page.id, box.left + 24, box.bottom + 4);
    } else {
      handled = false;
    }
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const placementFor = (event: DragEvent<HTMLElement>) => {
    const box = event.currentTarget.getBoundingClientRect();
    return event.clientY < box.top + box.height / 2 ? "before" : "after";
  };

  const menuPage = sorted.find((page) => page.id === menu?.pageId);
  const menuItems = (page: Page): MenuItem[] => [
    {
      id: "rename",
      label: "Rename",
      shortcut: "F2",
      run: () => startRename(page.id),
    },
    {
      id: "duplicate",
      label: "Duplicate",
      shortcut: mac ? "⌘D" : "Ctrl+D",
      run: () => duplicate(page),
    },
    {
      id: "up",
      label: "Move up",
      shortcut: mac ? "⌥↑" : "Alt+↑",
      disabled: filtering || movePageOp(sorted, page.id, -1) === undefined,
      run: () => move(page.id, -1),
    },
    {
      id: "down",
      label: "Move down",
      shortcut: mac ? "⌥↓" : "Alt+↓",
      disabled: filtering || movePageOp(sorted, page.id, 1) === undefined,
      run: () => move(page.id, 1),
    },
    {
      id: "delete",
      label: "Delete",
      shortcut: mac ? "⌫" : "Delete",
      destructive: true,
      disabled: sorted.length <= 1,
      run: () => requestDelete(page.id),
    },
  ];

  const pendingPage = sorted.find((page) => page.id === pendingDeleteId);
  const transition = reduced
    ? { duration: 0 }
    : { duration: seconds(durations.base), ease: easings.standard };

  const currentPage = sorted.find((page) => page.id === currentPageId);

  return (
    <section
      aria-label="Pages"
      className={cn("flex min-h-0 flex-col", open ? "pb-2" : "pb-1")}
    >
      <PanelSectionHeader
        title="Pages"
        open={open}
        onOpenChange={setOpen}
        controls={listId}
        detail={open ? undefined : currentPage?.name}
        actions={
          <IconButton
            label="Add page"
            icon={Plus}
            className="size-6"
            onClick={addPage}
          />
        }
      />
      <div
        id={listId}
        hidden={!open}
        className="flex min-h-0 flex-col overflow-y-auto"
      >
        {sorted.length > 6 || filtering ? (
          <div className="px-2 pb-1">
            <PanelSearch
              label="Find pages"
              value={query}
              onValueChange={setQuery}
              onKeyDown={(event) => {
                if (event.key === "ArrowDown" && shown.length > 0) {
                  event.preventDefault();
                  focusPage(shown[0].id);
                } else if (event.key === "Escape" && query !== "") {
                  event.preventDefault();
                  setQuery("");
                }
              }}
            />
          </div>
        ) : null}
        <ul ref={listRef} aria-label="Page list" className="flex flex-col px-2">
          <AnimatePresence initial={false}>
            {shown.map((page) => {
              const current = page.id === currentPageId;
              const mark =
                dropMark?.pageId === page.id ? dropMark.placement : undefined;
              return (
                <motion.li
                  key={page.id}
                  layout={reduced ? false : "position"}
                  initial={reduced ? false : { opacity: 0, y: -4 }}
                  animate={{ opacity: dragId === page.id ? 0.5 : 1, y: 0 }}
                  exit={reduced ? { opacity: 0 } : { opacity: 0, y: -4 }}
                  transition={transition}
                  className="group relative"
                >
                  {mark !== undefined ? (
                    <span
                      aria-hidden="true"
                      className={cn(
                        "pointer-events-none absolute right-1 left-5 h-0.5 rounded-full bg-primary",
                        mark === "before" ? "top-0" : "bottom-0",
                      )}
                    />
                  ) : null}
                  {renamingId === page.id ? (
                    <RenameField
                      initial={page.name}
                      onCommit={(name) => {
                        write(renamePageOp(page.id, name), "Renaming a page");
                        setRenamingId(undefined);
                      }}
                      onCancel={() => setRenamingId(undefined)}
                    />
                  ) : (
                    <button
                      type="button"
                      data-page-id={page.id}
                      aria-current={current ? "page" : undefined}
                      draggable={!filtering}
                      onClick={() => onOpenPage(page.id)}
                      onDoubleClick={() => startRename(page.id)}
                      onKeyDown={(event) => onRowKey(page, event)}
                      onContextMenu={(event) => {
                        event.preventDefault();
                        openMenuFor(page.id, event.clientX, event.clientY);
                      }}
                      onDragStart={(event) => {
                        event.dataTransfer.effectAllowed = "move";
                        event.dataTransfer.setData("text/plain", page.id);
                        setDragId(page.id);
                      }}
                      onDragOver={(event) => {
                        if (dragId === undefined || dragId === page.id) {
                          return;
                        }
                        event.preventDefault();
                        setDropMark({
                          pageId: page.id,
                          placement: placementFor(event),
                        });
                      }}
                      onDrop={(event) => {
                        event.preventDefault();
                        if (dragId !== undefined) {
                          write(
                            placePageOp(dragId, page.id, placementFor(event)),
                            "Moving a page",
                          );
                        }
                        setDragId(undefined);
                        setDropMark(undefined);
                      }}
                      onDragEnd={() => {
                        setDragId(undefined);
                        setDropMark(undefined);
                      }}
                      className={cn(
                        "flex h-7.5 w-full items-center rounded-md pr-7 pl-1 text-left text-sm outline-none transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset",
                        current && "font-medium",
                      )}
                    >
                      {/* The current page carries a check in the gutter, the
                        way a menu marks its chosen item, so the list reads
                        as "where you are" and never as a selection. */}
                      <span className="flex size-4 shrink-0 items-center justify-center">
                        {current ? (
                          <Icon icon={Check} className="size-3.5" />
                        ) : null}
                      </span>
                      <span
                        data-page-name=""
                        className="min-w-0 flex-1 truncate"
                      >
                        {page.name}
                      </span>
                    </button>
                  )}
                  {renamingId === page.id ? null : (
                    <button
                      type="button"
                      tabIndex={-1}
                      aria-label={`More actions for ${page.name}`}
                      onClick={(event) => {
                        const box = event.currentTarget.getBoundingClientRect();
                        openMenuFor(page.id, box.left, box.bottom + 4);
                      }}
                      className="absolute inset-y-0 right-0 my-auto flex size-6 items-center justify-center rounded-md text-muted-foreground opacity-0 group-focus-within:opacity-100 group-hover:opacity-100 hover:text-foreground"
                    >
                      <svg
                        aria-hidden="true"
                        width="16"
                        height="16"
                        viewBox="0 0 16 16"
                        fill="currentColor"
                      >
                        <circle cx="3.5" cy="8" r="1" />
                        <circle cx="8" cy="8" r="1" />
                        <circle cx="12.5" cy="8" r="1" />
                      </svg>
                    </button>
                  )}
                </motion.li>
              );
            })}
          </AnimatePresence>
        </ul>
        {filtering && shown.length === 0 ? (
          <p className="py-1 pr-3 pl-7 text-sm text-muted-foreground">
            No pages match
          </p>
        ) : null}
      </div>
      {menu !== undefined && menuPage !== undefined ? (
        <PageMenu
          items={menuItems(menuPage)}
          x={menu.x}
          y={menu.y}
          onClose={() => setMenu(undefined)}
        />
      ) : null}
      {pendingPage !== undefined ? (
        <DeletePageDialog
          page={pendingPage}
          impact={pageImpact(pendingPage.id, artboards, presence)}
          renderActor={renderActor}
          onCancel={() => setPendingDeleteId(undefined)}
          onConfirm={() => {
            setPendingDeleteId(undefined);
            commitDelete(pendingPage.id);
          }}
        />
      ) : null}
    </section>
  );
}
