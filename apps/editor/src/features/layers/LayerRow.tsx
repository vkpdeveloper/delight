// One row of the virtualized layer tree. Rows sit absolutely at their index
// and glide with a transform when rows above them open, close or reorder.

import type { Actor } from "@delight/protocol";
import { motion } from "motion/react";
import {
  type KeyboardEvent,
  type MouseEvent,
  memo,
  type PointerEvent,
  useEffect,
  useRef,
} from "react";
import { ChevronIcon, EyeIcon, KindIcon, LockIcon, MoreIcon } from "./icons";
import { AGENT_TINT_MS, durations, easings, seconds } from "./motion";
import {
  type DropPlacement,
  labelOf,
  ROW_HEIGHT,
  type Row,
  type TreeItem,
} from "./tree";
import type { RenderActor } from "./types";

/** A brief wash in an agent's color on a row the agent just changed. */
export interface Tint {
  color: string;
  stamp: number;
}

/** Row callbacks. The panel passes one stable object to every row. */
export interface RowHandlers {
  press: (id: string, event: MouseEvent) => void;
  key: (id: string, event: KeyboardEvent<HTMLElement>) => void;
  toggle: (id: string) => void;
  focus: (id: string) => void;
  blur: (id: string) => void;
  hover: (id: string | undefined) => void;
  startRename: (id: string) => void;
  commitRename: (id: string, name: string) => void;
  cancelRename: (id: string) => void;
  toggleVisible: (id: string) => void;
  toggleLocked: (id: string) => void;
  menu: (id: string, x: number, y: number) => void;
  dragStart: (id: string, event: PointerEvent<HTMLElement>) => void;
}

export interface LayerRowProps {
  row: Row;
  index: number;
  item: TreeItem;
  selected: boolean;
  /** The one row in the tab order. */
  tabStop: boolean;
  /** Moves DOM focus to this row once it mounts. */
  takeFocus: boolean;
  renaming: boolean;
  showActor: boolean;
  actor: Actor | undefined;
  renderActor: RenderActor;
  tint: Tint | undefined;
  /** Fades the row in: it was just revealed by opening its parent. */
  reveal: boolean;
  reduced: boolean;
  dropMark: DropPlacement | undefined;
  domId: string;
  handlers: RowHandlers;
}

/** One gutter per level, so a child's chevron sits under its parent's icon. */
const INDENT = 16;

function RenameInput({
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
      aria-label="Layer name"
      defaultValue={initial}
      className="ml-0.5 h-6 min-w-0 flex-1 rounded-sm bg-field px-1 text-sm outline-none inset-ring-2 inset-ring-ring"
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => event.stopPropagation()}
      onDoubleClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => {
        event.stopPropagation();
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

function LayerRowView({
  row,
  index,
  item,
  selected,
  tabStop,
  takeFocus,
  renaming,
  showActor,
  actor,
  renderActor,
  tint,
  reveal,
  reduced,
  dropMark,
  domId,
  handlers,
}: LayerRowProps) {
  const ref = useRef<HTMLDivElement>(null);
  const y = index * ROW_HEIGHT;
  const label = labelOf(item);
  const node = item.kind === "node" ? item.node : undefined;
  const hidden = node !== undefined && !node.visible;
  const locked =
    node !== undefined
      ? node.locked
      : item.kind === "artboard" && item.artboard.locked;

  useEffect(() => {
    if (takeFocus && !renaming) {
      ref.current?.focus({ preventScroll: true });
    }
  }, [takeFocus, renaming]);

  const stop = (event: MouseEvent | PointerEvent) => event.stopPropagation();

  return (
    <motion.div
      ref={ref}
      id={domId}
      role="treeitem"
      aria-level={row.depth + 1}
      aria-expanded={row.hasChildren ? row.expanded : undefined}
      aria-selected={selected}
      aria-label={label}
      tabIndex={tabStop ? 0 : -1}
      data-layer-id={row.id}
      data-agent-tint={tint?.color}
      data-drop={dropMark}
      className={`group absolute top-0 right-0 left-0 flex items-center rounded-md text-sm outline-none select-none focus-visible:focus-ring ${
        selected ? "bg-iris-soft text-foreground" : "hover:bg-accent"
      } ${dropMark === "inside" ? "inset-ring-2 inset-ring-ring" : ""}`}
      style={{ height: ROW_HEIGHT }}
      initial={reveal && !reduced ? { opacity: 0, y: y - 6 } : false}
      animate={{ opacity: 1, y }}
      transition={
        reduced
          ? { duration: 0 }
          : { duration: seconds(durations.base), ease: easings.standard }
      }
      onClick={(event) => handlers.press(row.id, event)}
      onDoubleClick={() => handlers.startRename(row.id)}
      onKeyDown={(event) => handlers.key(row.id, event)}
      onFocus={(event) => {
        if (event.target === event.currentTarget) {
          handlers.focus(row.id);
        }
      }}
      onBlur={(event) => {
        if (event.target === event.currentTarget) {
          handlers.blur(row.id);
        }
      }}
      onPointerEnter={() => handlers.hover(row.id)}
      onPointerLeave={() => handlers.hover(undefined)}
      onPointerDown={(event) => handlers.dragStart(row.id, event)}
      onContextMenu={(event) => {
        event.preventDefault();
        handlers.menu(row.id, event.clientX, event.clientY);
      }}
    >
      {tint !== undefined ? (
        <motion.span
          key={tint.stamp}
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 rounded-md"
          style={{ backgroundColor: tint.color }}
          initial={{ opacity: reduced ? 0.16 : 0.28 }}
          animate={{ opacity: reduced ? 0.16 : 0 }}
          transition={{ duration: seconds(AGENT_TINT_MS), ease: easings.exit }}
        />
      ) : null}
      {dropMark === "before" || dropMark === "after" ? (
        <span
          aria-hidden="true"
          className={`pointer-events-none absolute right-1 h-0.5 rounded-full bg-primary ${
            dropMark === "before" ? "top-0" : "bottom-0"
          }`}
          style={{ left: 20 + row.depth * INDENT }}
        />
      ) : null}
      <span className="shrink-0" style={{ width: 4 + row.depth * INDENT }} />
      {row.hasChildren ? (
        <button
          type="button"
          tabIndex={-1}
          aria-label={row.expanded ? `Collapse ${label}` : `Expand ${label}`}
          className="flex size-4 shrink-0 items-center justify-center rounded-sm text-muted-foreground hover:text-foreground"
          onPointerDown={stop}
          onDoubleClick={stop}
          onClick={(event) => {
            event.stopPropagation();
            handlers.toggle(row.id);
          }}
        >
          <ChevronIcon open={row.expanded} />
        </button>
      ) : (
        <span className="size-4 shrink-0" />
      )}
      <span
        className={`flex shrink-0 ${selected ? "text-primary" : "text-muted-foreground"}`}
      >
        <KindIcon kind={node === undefined ? "artboard" : node.kind} />
      </span>
      {renaming ? (
        <RenameInput
          initial={label}
          onCommit={(name) => handlers.commitRename(row.id, name)}
          onCancel={() => handlers.cancelRename(row.id)}
        />
      ) : (
        <span
          className={`ml-1.5 min-w-0 flex-1 truncate pr-1 ${
            hidden ? "text-muted-foreground" : ""
          } ${item.kind === "artboard" ? "font-medium" : ""}`}
          data-layer-name=""
        >
          {label}
        </span>
      )}
      {showActor && actor !== undefined && !renaming ? (
        // A row has no room for the badge's name and client mark beside the
        // layer's own name, so it shows the agent's colored initials only.
        // The name and mark stay for screen readers, and hovering or
        // focusing the badge shows the name, tool and model.
        <span className="ml-1 flex shrink-0 items-center text-xs text-muted-foreground [&_[data-actor-name]]:sr-only [&_[data-client-kind]]:sr-only">
          <span className="sr-only">Last edited by </span>
          {renderActor(actor)}
        </span>
      ) : null}
      {/* Actions take no room until the row is hovered or focused, so a
          name uses the whole row; a pinned lock or hidden eye stays. */}
      {node !== undefined && !renaming ? (
        <span className="ml-1 flex shrink-0 items-center">
          <button
            type="button"
            tabIndex={-1}
            aria-label={`More actions for ${label}`}
            className="hidden size-6 items-center justify-center rounded-md text-muted-foreground hover:text-foreground group-hover:flex group-focus-visible:flex"
            onPointerDown={stop}
            onDoubleClick={stop}
            onClick={(event) => {
              event.stopPropagation();
              const box = event.currentTarget.getBoundingClientRect();
              handlers.menu(row.id, box.left, box.bottom + 4);
            }}
          >
            <MoreIcon />
          </button>
          <button
            type="button"
            tabIndex={-1}
            aria-label={locked ? `Unlock ${label}` : `Lock ${label}`}
            aria-pressed={locked}
            className={`size-6 items-center justify-center rounded-md text-muted-foreground hover:text-foreground ${
              locked
                ? "flex"
                : "hidden group-hover:flex group-focus-visible:flex"
            }`}
            onPointerDown={stop}
            onDoubleClick={stop}
            onClick={(event) => {
              event.stopPropagation();
              handlers.toggleLocked(row.id);
            }}
          >
            <LockIcon locked={locked} />
          </button>
          <button
            type="button"
            tabIndex={-1}
            aria-label={hidden ? `Show ${label}` : `Hide ${label}`}
            aria-pressed={hidden}
            className={`size-6 items-center justify-center rounded-md text-muted-foreground hover:text-foreground ${
              hidden
                ? "flex"
                : "hidden group-hover:flex group-focus-visible:flex"
            }`}
            onPointerDown={stop}
            onDoubleClick={stop}
            onClick={(event) => {
              event.stopPropagation();
              handlers.toggleVisible(row.id);
            }}
          >
            <EyeIcon hidden={hidden} />
          </button>
        </span>
      ) : null}
    </motion.div>
  );
}

export const LayerRow = memo(LayerRowView);
