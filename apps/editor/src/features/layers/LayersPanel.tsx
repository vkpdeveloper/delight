// The layers panel: a virtualized tree of the current page's artboards and
// layers. It reads the flat document model, emits every edit as ops, and
// mounts only the rows in view, so a 100,000-node page stays quick.

import type { Op } from "@delight/protocol";
import { Search } from "lucide-react";
import { useReducedMotion } from "motion/react";
import {
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { IconButton } from "@/components/ui/icon-button";
import { PanelSearch, PanelSectionHeader } from "@/components/ui/panel-section";
import { ScrollArea } from "@/components/ui/scroll-area";
import { LayerMenu, type LayerMenuItem } from "./LayerMenu";
import { LayerRow, type RowHandlers, type Tint } from "./LayerRow";
import { AGENT_TINT_MS } from "./motion";
import {
  deleteOp,
  dropOp,
  duplicateOp,
  indentOp,
  nodeIdsOnly,
  outdentOp,
  renameOp,
  reorderOp,
  setLockedOps,
  setVisibleOps,
  wrapOp,
} from "./ops";
import {
  ancestorsOf,
  buildTree,
  childrenOf,
  type DropPlacement,
  dropPlacement,
  filterTree,
  flattenTree,
  parentsWithChildren,
  ROW_HEIGHT,
  siblingsOf,
} from "./tree";
import type { LayersPanelProps } from "./types";
import { DEFAULT_VIEWPORT, scrollToReveal, visibleRange } from "./virtual";

const NO_IDS: ReadonlySet<string> = new Set();
const DRAG_THRESHOLD = 4;
const EDGE_SCROLL = 24;

function isMac(): boolean {
  return (
    typeof navigator !== "undefined" &&
    /Mac|iP(hone|ad)/.test(navigator.userAgent)
  );
}

/**
 * Shortcut text for menus: `⌘D` on a Mac, `Ctrl+D` elsewhere, with a Mac's
 * modifiers in the order every other menu writes them (`⇧⌘H`, `⌥⌘G`).
 */
function shortcut(keys: string, mac: boolean): string {
  if (mac) {
    const parts = keys.split("+");
    const key = parts.pop() ?? "";
    const has = (modifier: string) => parts.includes(modifier);
    return `${has("Alt") ? "⌥" : ""}${has("Shift") ? "⇧" : ""}${has("Mod") ? "⌘" : ""}${key}`;
  }
  return keys.replace("Mod+", "Ctrl+");
}

interface DragState {
  id: string;
  ids: string[];
  x: number;
  y: number;
  active: boolean;
}

interface DropState {
  targetId: string;
  placement: DropPlacement;
}

interface MenuState {
  id: string;
  x: number;
  y: number;
}

interface Internal extends RowHandlers {
  dragMove: (event: globalThis.PointerEvent) => void;
  dragEnd: () => void;
}

export function LayersPanel({
  artboards,
  nodes,
  actors,
  selection,
  onSelectionChange,
  onWrite,
  onCopy,
  renderActor,
  defaultExpandAll = false,
  viewportHeight,
}: LayersPanelProps) {
  const reduced = useReducedMotion() ?? false;
  const baseId = useId();
  const mac = useMemo(isMac, []);

  const tree = useMemo(() => buildTree(artboards, nodes), [artboards, nodes]);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() =>
    defaultExpandAll ? parentsWithChildren(tree) : new Set(tree.roots),
  );
  const [revealIds, setRevealIds] = useState<ReadonlySet<string>>(NO_IDS);
  const [query, setQuery] = useState("");
  // The search field opens in place of the section title, from the glass
  // or Find a layer (⌘F), and folds back once it's empty and left.
  const [searching, setSearching] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const searchButtonRef = useRef<HTMLButtonElement>(null);
  const deferredQuery = useDeferredValue(query);
  const filter = useMemo(
    () =>
      deferredQuery.trim() === "" ? undefined : filterTree(tree, deferredQuery),
    [tree, deferredQuery],
  );
  const rows = useMemo(
    () => flattenTree(tree, expanded, filter?.visible),
    [tree, expanded, filter],
  );
  const indexById = useMemo(() => {
    const map = new Map<string, number>();
    for (let i = 0; i < rows.length; i++) {
      map.set(rows[i].id, i);
    }
    return map;
  }, [rows]);
  const selected = useMemo(() => new Set(selection), [selection]);

  const [focusedId, setFocusedId] = useState<string | undefined>(selection[0]);
  const [takeFocus, setTakeFocus] = useState(false);
  const [domFocusId, setDomFocusId] = useState<string>();
  const [hoverId, setHoverId] = useState<string>();
  const [renamingId, setRenamingId] = useState<string>();
  const [menu, setMenu] = useState<MenuState>();
  const [drop, setDrop] = useState<DropState>();
  const [tints, setTints] = useState<ReadonlyMap<string, Tint>>(
    () => new Map(),
  );
  const anchorRef = useRef<string | undefined>(selection[0]);
  const revealFocusRef = useRef(false);
  const dragRef = useRef<DragState | undefined>(undefined);
  const justDraggedRef = useRef(false);

  // Scrolling and windowing.
  const scrollRef = useRef<HTMLDivElement>(null);
  const treeRef = useRef<HTMLDivElement>(null);
  const scrollTopRef = useRef(0);
  const [scrollTop, setScrollTop] = useState(0);
  const [measured, setMeasured] = useState(0);

  useLayoutEffect(() => {
    const element = scrollRef.current;
    if (element === null) {
      return;
    }
    const update = () => setMeasured(element.clientHeight);
    update();
    if (typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(update);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const viewport =
    measured > 0 ? measured : (viewportHeight ?? DEFAULT_VIEWPORT);
  const { start, end } = visibleRange(scrollTop, viewport, rows.length);

  const scrollTo = useCallback((top: number) => {
    scrollTopRef.current = top;
    setScrollTop(top);
    const element = scrollRef.current;
    if (element !== null && element.scrollTop !== top) {
      element.scrollTop = top;
    }
  }, []);

  const reveal = useCallback(
    (index: number) => {
      const next = scrollToReveal(index, scrollTopRef.current, viewport);
      if (next !== scrollTopRef.current) {
        scrollTo(next);
      }
    },
    [viewport, scrollTo],
  );

  // Selection made elsewhere (the canvas, a link) opens the branches that
  // hold it, and nothing else.
  useEffect(() => {
    setExpanded((previous) => {
      let next: Set<string> | undefined;
      for (const id of selection) {
        for (const ancestor of ancestorsOf(tree, id)) {
          if (!previous.has(ancestor)) {
            next ??= new Set(previous);
            next.add(ancestor);
          }
        }
      }
      return next ?? previous;
    });
  }, [selection, tree]);

  // Bring a new selection into view once its branch is open.
  const revealedSelectionRef = useRef<readonly string[] | undefined>(undefined);
  useEffect(() => {
    if (revealedSelectionRef.current === selection) {
      return;
    }
    const first = selection[0];
    if (first === undefined) {
      revealedSelectionRef.current = selection;
      return;
    }
    const index = indexById.get(first);
    if (index === undefined) {
      return;
    }
    revealedSelectionRef.current = selection;
    reveal(index);
    setFocusedId((current) =>
      current !== undefined && selection.includes(current) ? current : first,
    );
  }, [selection, indexById, reveal]);

  // Keep the focused row in view after keyboard moves.
  useEffect(() => {
    if (!revealFocusRef.current || focusedId === undefined) {
      return;
    }
    const index = indexById.get(focusedId);
    if (index !== undefined) {
      revealFocusRef.current = false;
      reveal(index);
    }
  }, [focusedId, indexById, reveal]);

  // Rows just revealed by opening a branch fade in once.
  useEffect(() => {
    if (revealIds.size > 0) {
      setRevealIds(NO_IDS);
    }
  }, [revealIds]);

  // A row an agent just changed carries a brief tint in the agent's color.
  const seenRef = useRef<Map<string, number> | undefined>(undefined);
  const timersRef = useRef(new Set<number>());
  useEffect(() => {
    const seen = seenRef.current;
    const next = new Map<string, number>();
    const fresh: Array<[string, string]> = [];
    for (const node of nodes) {
      next.set(node.id, node.lastEditedRevision);
      if (
        seen !== undefined &&
        seen.get(node.id) !== node.lastEditedRevision &&
        node.lastEditedBy !== undefined
      ) {
        const actor = actors.get(node.lastEditedBy);
        if (actor?.kind === "agent") {
          fresh.push([node.id, actor.color]);
        }
      }
    }
    seenRef.current = next;
    if (fresh.length === 0) {
      return;
    }
    const stamp = Date.now();
    setTints((previous) => {
      const updated = new Map(previous);
      for (const [id, color] of fresh) {
        updated.set(id, { color, stamp });
      }
      return updated;
    });
    const timers = timersRef.current;
    const timer = window.setTimeout(() => {
      timers.delete(timer);
      setTints((previous) => {
        const updated = new Map(previous);
        for (const [id] of fresh) {
          if (updated.get(id)?.stamp === stamp) {
            updated.delete(id);
          }
        }
        return updated;
      });
    }, AGENT_TINT_MS);
    timers.add(timer);
  }, [nodes, actors]);

  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers) {
        window.clearTimeout(timer);
      }
    };
  }, []);

  // Actions.
  const write = (op: Op | undefined, label: string) => {
    if (op !== undefined) {
      onWrite([op], label);
    }
  };

  /** The selection when `id` is part of it, otherwise `id` alone. */
  const targetsFor = (id: string): string[] =>
    nodeIdsOnly(tree, selected.has(id) ? selection : [id]);

  const focusRow = (id: string, select: boolean) => {
    setFocusedId(id);
    setTakeFocus(true);
    revealFocusRef.current = true;
    if (select) {
      anchorRef.current = id;
      onSelectionChange([id]);
    }
  };

  const selectRange = (fromId: string, toId: string) => {
    const from = indexById.get(fromId);
    const to = indexById.get(toId);
    if (from === undefined || to === undefined) {
      onSelectionChange([toId]);
      return;
    }
    const low = Math.min(from, to);
    const high = Math.max(from, to);
    onSelectionChange(rows.slice(low, high + 1).map((row) => row.id));
  };

  const moveFocus = (index: number, extend: boolean) => {
    const row = rows[Math.min(Math.max(index, 0), rows.length - 1)];
    if (row === undefined) {
      return;
    }
    if (extend) {
      const anchor = anchorRef.current ?? focusedId ?? row.id;
      focusRow(row.id, false);
      selectRange(anchor, row.id);
    } else {
      focusRow(row.id, true);
    }
  };

  const setOpen = (id: string, open: boolean) => {
    setExpanded((previous) => {
      if (previous.has(id) === open) {
        return previous;
      }
      const next = new Set(previous);
      if (open) {
        next.add(id);
      } else {
        next.delete(id);
      }
      return next;
    });
    if (open) {
      setRevealIds(new Set(childrenOf(tree, id)));
    }
  };

  const toggleVisible = (id: string) => {
    const ids = targetsFor(id);
    const anyVisible = ids.some((nodeId) => {
      const item = tree.items.get(nodeId);
      return item?.kind === "node" && item.node.visible;
    });
    if (ids.length > 0) {
      onWrite(
        setVisibleOps(ids, !anyVisible),
        anyVisible ? "Hiding layers" : "Showing layers",
      );
    }
  };

  const toggleLocked = (id: string) => {
    const ids = targetsFor(id);
    const anyUnlocked = ids.some((nodeId) => {
      const item = tree.items.get(nodeId);
      return item?.kind === "node" && !item.node.locked;
    });
    if (ids.length > 0) {
      onWrite(
        setLockedOps(ids, anyUnlocked),
        anyUnlocked ? "Locking layers" : "Unlocking layers",
      );
    }
  };

  const startRename = (id: string) => {
    if (tree.items.get(id)?.kind === "node") {
      setFocusedId(id);
      setRenamingId(id);
    }
  };

  const copy = (id: string) => {
    const ids = targetsFor(id);
    if (ids.length > 0 && onCopy !== undefined) {
      onCopy(ids);
    }
  };

  const openMenu = (id: string, x: number, y: number) => {
    if (tree.items.get(id)?.kind !== "node") {
      return;
    }
    if (!selected.has(id)) {
      anchorRef.current = id;
      onSelectionChange([id]);
    }
    setFocusedId(id);
    setMenu({ id, x, y });
  };

  const menuForRow = (id: string) => {
    const element = treeRef.current?.querySelector(`[data-layer-id="${id}"]`);
    const box = element?.getBoundingClientRect();
    openMenu(id, (box?.left ?? 0) + 24, (box?.bottom ?? 0) + 4);
  };

  const visibleChildren = (id: string) =>
    childrenOf(tree, id).filter(
      (child) => filter === undefined || filter.visible.has(child),
    );

  const handleKey = (id: string, event: KeyboardEvent<HTMLElement>) => {
    const index = indexById.get(id);
    if (index === undefined) {
      return;
    }
    const row = rows[index];
    const mod = event.metaKey || event.ctrlKey;
    let handled = true;

    if (event.altKey && !mod && event.key.startsWith("Arrow")) {
      const ids = targetsFor(id);
      if (event.key === "ArrowUp") {
        write(reorderOp(tree, ids, -1), "Moving layers");
      } else if (event.key === "ArrowDown") {
        write(reorderOp(tree, ids, 1), "Moving layers");
      } else if (event.key === "ArrowRight") {
        write(indentOp(tree, ids), "Nesting layers");
      } else {
        write(outdentOp(tree, ids), "Moving layers out");
      }
    } else if (mod && event.code === "KeyG") {
      const frame = event.altKey;
      write(
        wrapOp(tree, targetsFor(id), frame ? "frame" : "group"),
        frame ? "Wrapping in a frame" : "Grouping layers",
      );
    } else if (mod && !event.shiftKey && event.code === "KeyD") {
      const ids = targetsFor(id);
      if (ids.length > 0) {
        write(duplicateOp(tree, ids), "Duplicating layers");
      }
    } else if (mod && !event.shiftKey && event.code === "KeyC") {
      copy(id);
    } else if (mod && event.shiftKey && event.code === "KeyH") {
      toggleVisible(id);
    } else if (mod && event.shiftKey && event.code === "KeyL") {
      toggleLocked(id);
    } else if (mod) {
      handled = false;
    } else {
      switch (event.key) {
        case "ArrowDown":
          moveFocus(index + 1, event.shiftKey);
          break;
        case "ArrowUp":
          moveFocus(index - 1, event.shiftKey);
          break;
        case "Home":
          moveFocus(0, event.shiftKey);
          break;
        case "End":
          moveFocus(rows.length - 1, event.shiftKey);
          break;
        case "PageDown":
          moveFocus(index + Math.floor(viewport / ROW_HEIGHT), event.shiftKey);
          break;
        case "PageUp":
          moveFocus(index - Math.floor(viewport / ROW_HEIGHT), event.shiftKey);
          break;
        case "ArrowRight":
          if (row.hasChildren && !row.expanded) {
            setOpen(id, true);
          } else if (row.expanded) {
            moveFocus(index + 1, false);
          }
          break;
        case "ArrowLeft": {
          const parentId = tree.parent.get(id);
          if (row.expanded && filter === undefined) {
            setOpen(id, false);
          } else if (parentId !== undefined) {
            focusRow(parentId, true);
          }
          break;
        }
        case "Enter": {
          if (event.shiftKey) {
            const parentId = tree.parent.get(id);
            if (parentId !== undefined) {
              focusRow(parentId, true);
            }
          } else {
            const firstChild = visibleChildren(id)[0];
            if (firstChild !== undefined) {
              setOpen(id, true);
              focusRow(firstChild, true);
            }
          }
          break;
        }
        case "Tab": {
          const siblings = siblingsOf(tree, id).filter(
            (sibling) => filter === undefined || filter.visible.has(sibling),
          );
          const next =
            siblings[siblings.indexOf(id) + (event.shiftKey ? -1 : 1)];
          if (next === undefined) {
            handled = false;
          } else {
            focusRow(next, true);
          }
          break;
        }
        case "F2":
          startRename(id);
          break;
        case " ":
          anchorRef.current = id;
          onSelectionChange([id]);
          break;
        case "Delete":
        case "Backspace": {
          const ids = targetsFor(id);
          if (ids.length > 0) {
            write(deleteOp(tree, ids), "Deleting layers");
          }
          break;
        }
        case "Escape":
          if (selection.length > 0) {
            onSelectionChange([]);
          } else {
            handled = false;
          }
          break;
        case "ContextMenu":
          menuForRow(id);
          break;
        case "F10":
          if (event.shiftKey) {
            menuForRow(id);
          } else {
            handled = false;
          }
          break;
        default:
          handled = false;
      }
    }
    if (handled) {
      event.preventDefault();
      event.stopPropagation();
    }
  };

  const handlePress = (id: string, event: MouseEvent) => {
    if (justDraggedRef.current) {
      justDraggedRef.current = false;
      return;
    }
    setFocusedId(id);
    if (event.shiftKey && anchorRef.current !== undefined) {
      selectRange(anchorRef.current, id);
    } else if (event.metaKey || event.ctrlKey) {
      anchorRef.current = id;
      onSelectionChange(
        selected.has(id)
          ? selection.filter((other) => other !== id)
          : [...selection, id],
      );
    } else {
      anchorRef.current = id;
      onSelectionChange([id]);
    }
  };

  const handleDragStart = (id: string, event: PointerEvent<HTMLElement>) => {
    if (
      event.button !== 0 ||
      renamingId !== undefined ||
      tree.items.get(id)?.kind !== "node"
    ) {
      return;
    }
    dragRef.current = {
      id,
      ids: targetsFor(id),
      x: event.clientX,
      y: event.clientY,
      active: false,
    };
    const move = (moveEvent: globalThis.PointerEvent) =>
      internal.current.dragMove(moveEvent);
    const up = () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      internal.current.dragEnd();
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
  };

  const handleDragMove = (event: globalThis.PointerEvent) => {
    const drag = dragRef.current;
    const treeElement = treeRef.current;
    if (drag === undefined || treeElement === null) {
      return;
    }
    if (
      !drag.active &&
      Math.hypot(event.clientX - drag.x, event.clientY - drag.y) <
        DRAG_THRESHOLD
    ) {
      return;
    }
    drag.active = true;
    const scroller = scrollRef.current;
    if (scroller !== null) {
      const box = scroller.getBoundingClientRect();
      if (event.clientY < box.top + EDGE_SCROLL) {
        scrollTo(Math.max(0, scrollTopRef.current - ROW_HEIGHT));
      } else if (event.clientY > box.bottom - EDGE_SCROLL) {
        scrollTo(
          Math.min(
            scrollTopRef.current + ROW_HEIGHT,
            Math.max(0, rows.length * ROW_HEIGHT - viewport),
          ),
        );
      }
    }
    const offset = event.clientY - treeElement.getBoundingClientRect().top;
    const index = Math.floor(offset / ROW_HEIGHT);
    const row = rows[index];
    const item = row === undefined ? undefined : tree.items.get(row.id);
    if (row === undefined || item === undefined) {
      setDrop(undefined);
      return;
    }
    const placement = dropPlacement(item, offset / ROW_HEIGHT - index);
    const valid = dropOp(tree, drag.ids, row.id, placement) !== undefined;
    setDrop(valid ? { targetId: row.id, placement } : undefined);
  };

  const handleDragEnd = () => {
    const drag = dragRef.current;
    dragRef.current = undefined;
    if (drag === undefined || !drag.active) {
      return;
    }
    justDraggedRef.current = true;
    window.setTimeout(() => {
      justDraggedRef.current = false;
    }, 0);
    if (drop !== undefined) {
      write(
        dropOp(tree, drag.ids, drop.targetId, drop.placement),
        "Moving layers",
      );
    }
    setDrop(undefined);
  };

  const latest: Internal = {
    press: handlePress,
    key: handleKey,
    toggle: (id) => setOpen(id, !expanded.has(id)),
    focus: (id) => {
      setDomFocusId(id);
      setFocusedId(id);
      setTakeFocus(false);
    },
    blur: (id) =>
      setDomFocusId((current) => (current === id ? undefined : current)),
    hover: setHoverId,
    startRename,
    commitRename: (id, name) => {
      write(renameOp(id, name), "Renaming layer");
      setRenamingId(undefined);
      setTakeFocus(true);
    },
    cancelRename: () => {
      setRenamingId(undefined);
      setTakeFocus(true);
    },
    toggleVisible,
    toggleLocked,
    menu: openMenu,
    dragStart: handleDragStart,
    dragMove: handleDragMove,
    dragEnd: handleDragEnd,
  };
  const internal = useRef<Internal>(latest);
  internal.current = latest;

  const handlers = useMemo<RowHandlers>(
    () => ({
      press: (id, event) => internal.current.press(id, event),
      key: (id, event) => internal.current.key(id, event),
      toggle: (id) => internal.current.toggle(id),
      focus: (id) => internal.current.focus(id),
      blur: (id) => internal.current.blur(id),
      hover: (id) => internal.current.hover(id),
      startRename: (id) => internal.current.startRename(id),
      commitRename: (id, name) => internal.current.commitRename(id, name),
      cancelRename: (id) => internal.current.cancelRename(id),
      toggleVisible: (id) => internal.current.toggleVisible(id),
      toggleLocked: (id) => internal.current.toggleLocked(id),
      menu: (id, x, y) => internal.current.menu(id, x, y),
      dragStart: (id, event) => internal.current.dragStart(id, event),
    }),
    [],
  );

  const findShortcut = mac ? "⌘F" : "Ctrl+F";

  // Opening the search puts the cursor in it.
  useEffect(() => {
    if (searching) {
      searchRef.current?.focus();
      searchRef.current?.select();
    }
  }, [searching]);

  /** Clears and folds the search, handing focus back to its glass. */
  const closeSearch = (refocus: boolean) => {
    setQuery("");
    setSearching(false);
    if (refocus) {
      window.requestAnimationFrame(() => searchButtonRef.current?.focus());
    }
  };

  const closeMenu = useCallback(() => {
    setMenu(undefined);
    setTakeFocus(true);
  }, []);

  const menuItems = (id: string): LayerMenuItem[] => {
    const item = tree.items.get(id);
    const node = item?.kind === "node" ? item.node : undefined;
    const ids = targetsFor(id);
    return [
      {
        id: "rename",
        label: "Rename",
        shortcut: "F2",
        run: () => startRename(id),
      },
      {
        id: "duplicate",
        label: "Duplicate",
        shortcut: shortcut("Mod+D", mac),
        run: () => write(duplicateOp(tree, ids), "Duplicating layers"),
      },
      {
        id: "copy",
        label: "Copy",
        shortcut: shortcut("Mod+C", mac),
        disabled: onCopy === undefined,
        run: () => copy(id),
      },
      {
        id: "group",
        label: "Group",
        shortcut: shortcut("Mod+G", mac),
        run: () => write(wrapOp(tree, ids, "group"), "Grouping layers"),
      },
      {
        id: "wrap",
        label: "Wrap in frame",
        shortcut: shortcut("Mod+Alt+G", mac),
        run: () => write(wrapOp(tree, ids, "frame"), "Wrapping in a frame"),
      },
      {
        id: "visible",
        label: node?.visible === false ? "Show" : "Hide",
        shortcut: shortcut("Mod+Shift+H", mac),
        run: () => toggleVisible(id),
      },
      {
        id: "locked",
        label: node?.locked ? "Unlock" : "Lock",
        shortcut: shortcut("Mod+Shift+L", mac),
        run: () => toggleLocked(id),
      },
      {
        id: "up",
        label: "Move up",
        shortcut: shortcut("Alt+↑", mac),
        disabled: reorderOp(tree, ids, -1) === undefined,
        run: () => write(reorderOp(tree, ids, -1), "Moving layers"),
      },
      {
        id: "down",
        label: "Move down",
        shortcut: shortcut("Alt+↓", mac),
        disabled: reorderOp(tree, ids, 1) === undefined,
        run: () => write(reorderOp(tree, ids, 1), "Moving layers"),
      },
      {
        id: "delete",
        label: "Delete",
        shortcut: mac ? "⌫" : "Delete",
        destructive: true,
        run: () => write(deleteOp(tree, ids), "Deleting layers"),
      },
    ];
  };

  const tabStopId =
    focusedId !== undefined && indexById.has(focusedId)
      ? focusedId
      : rows[0]?.id;

  const mounted: ReactNode[] = [];
  for (let index = start; index < end; index++) {
    const row = rows[index];
    const item = tree.items.get(row.id);
    if (item === undefined) {
      continue;
    }
    const showActor = hoverId === row.id || domFocusId === row.id;
    let editorId: string | undefined;
    if (showActor) {
      editorId =
        item.kind === "node"
          ? item.node.lastEditedBy
          : item.artboard.lastEditedBy;
    }
    mounted.push(
      <LayerRow
        key={row.id}
        row={row}
        index={index}
        item={item}
        selected={selected.has(row.id)}
        tabStop={row.id === tabStopId}
        takeFocus={takeFocus && row.id === focusedId}
        renaming={renamingId === row.id}
        showActor={showActor}
        actor={editorId === undefined ? undefined : actors.get(editorId)}
        renderActor={renderActor}
        tint={tints.get(row.id)}
        reveal={revealIds.has(row.id)}
        reduced={reduced}
        dropMark={drop?.targetId === row.id ? drop.placement : undefined}
        domId={`${baseId}-${row.id}`}
        handlers={handlers}
      />,
    );
  }

  return (
    <section aria-label="Layers" className="flex h-full min-h-0 flex-col">
      {searching ? (
        <div className="flex h-8 shrink-0 items-center px-2">
          <PanelSearch
            data-layer-search=""
            inputRef={searchRef}
            label="Find layers"
            value={query}
            onValueChange={setQuery}
            onClose={() => closeSearch(true)}
            onBlur={() => {
              // An empty search folds once focus moves elsewhere in the
              // editor, but stays open while the window is in the background.
              if (query === "" && document.hasFocus()) {
                setSearching(false);
              }
            }}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" && rows.length > 0) {
                event.preventDefault();
                focusRow(rows[0].id, true);
              } else if (event.key === "Escape") {
                event.preventDefault();
                if (query === "") {
                  closeSearch(true);
                } else {
                  setQuery("");
                }
              }
            }}
            className="flex-1"
          />
        </div>
      ) : (
        <PanelSectionHeader
          title="Layers"
          actions={
            <IconButton
              ref={searchButtonRef}
              data-layer-search=""
              label="Find layers"
              shortcut={findShortcut}
              icon={Search}
              className="size-6"
              onClick={() => setSearching(true)}
            />
          }
        />
      )}
      <ScrollArea
        viewportRef={scrollRef}
        className="min-h-0 flex-1"
        contentClassName="px-2 pb-2"
        onViewportScroll={(event) => {
          const top = event.currentTarget.scrollTop;
          scrollTopRef.current = top;
          setScrollTop(top);
        }}
      >
        {rows.length === 0 ? (
          <p className="py-1.5 pr-3 pl-5 text-sm text-muted-foreground">
            {filter === undefined ? "No layers yet" : "No layers match"}
          </p>
        ) : null}
        <div
          ref={treeRef}
          role="tree"
          aria-label="Layer tree"
          aria-multiselectable="true"
          tabIndex={-1}
          className="relative outline-none"
          style={{ height: rows.length * ROW_HEIGHT }}
        >
          {mounted}
        </div>
      </ScrollArea>
      <p aria-live="polite" className="sr-only">
        {filter === undefined
          ? ""
          : `${filter.matches.size} ${filter.matches.size === 1 ? "layer matches" : "layers match"}`}
      </p>
      {menu !== undefined ? (
        <LayerMenu
          items={menuItems(menu.id)}
          x={menu.x}
          y={menu.y}
          onClose={closeMenu}
        />
      ) : null}
    </section>
  );
}
