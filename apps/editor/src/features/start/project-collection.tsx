// The projects on the home page, as a grid of cards or a list of rows. Each
// shows its cover, name and who changed it last; the whole card opens the
// project and its menu holds the rest. Arrow keys move between cards, Home
// and End jump to the ends, and Shift+F10 opens a card's menu.

import {
  ArrowUpRight,
  ClockFading,
  Copy,
  Download,
  Ellipsis,
  FolderOpen,
  LocateFixed,
  Pencil,
  X,
} from "lucide-react";
import { motion } from "motion/react";
import {
  type KeyboardEvent,
  type MouseEvent,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { Icon } from "@/components/ui/icon";
import {
  Menu,
  MenuContent,
  MenuItem,
  MenuSeparator,
  MenuTrigger,
} from "@/components/ui/menu";
import { ActorAvatar, actorToolLabel } from "@/features/presence";
import { cn } from "@/lib/utils";
import { arrive, glide, useReducedMotion } from "@/motion";
import type { HomeLayout } from "./home-preferences";
import {
  artboardCount,
  canOpen,
  columnsOf,
  editLine,
  isMoveKey,
  moveIndex,
  relativeTime,
  type StartRow,
  statusMessage,
} from "./model";
import { ProjectCover } from "./project-cover";

/** The first cards rise in this far apart, up to the twelfth. */
const STAGGER_MS = 30;
const STAGGER_MAX = 12;

export interface CardActions {
  open(row: StartRow): void;
  rename(row: StartRow): void;
  duplicate(row: StartRow): void;
  exportCopy(row: StartRow): void;
  close(row: StartRow): void;
  locate(row: StartRow): void;
  forget(row: StartRow): void;
  copyPath(row: StartRow): void;
}

export interface ProjectCollectionProps {
  rows: StartRow[];
  layout: HomeLayout;
  now: Date;
  busy: boolean;
  /** Names the list for screen readers, such as "Recent projects". */
  label: string;
  actions: CardActions;
}

export function ProjectCollection({
  rows,
  layout,
  now,
  busy,
  label,
  actions,
}: ProjectCollectionProps) {
  const reduced = useReducedMotion();
  const preset = arrive({ reduced });
  const listRef = useRef<HTMLUListElement>(null);
  const openers = useRef(new Map<string, HTMLButtonElement>());
  // Cards on the first drawing rise in one after another, quickly, from
  // the CSS rise-in animation (none with reduced motion); cards that come
  // later fade in with the arrive preset. The first set is remembered so a
  // re-render never restarts their animation.
  const [settled, setSettled] = useState(false);
  useEffect(() => setSettled(true), []);
  const [firstKeys] = useState(() => new Set(rows.map((row) => row.key)));
  const [active, setActive] = useState<string | null>(null);
  const activeKey = rows.some((row) => row.key === active)
    ? active
    : (rows[0]?.key ?? null);

  const register = useCallback(
    (key: string) => (element: HTMLButtonElement | null) => {
      if (element === null) openers.current.delete(key);
      else openers.current.set(key, element);
    },
    [],
  );

  const onKeyDown = (event: KeyboardEvent<HTMLUListElement>) => {
    if (!isMoveKey(event.key) || event.altKey || event.metaKey) return;
    const target = event.target as HTMLElement;
    const key = target.closest("[data-row-key]")?.getAttribute("data-row-key");
    if (key == null || !target.hasAttribute("data-opener")) return;
    const index = rows.findIndex((row) => row.key === key);
    if (index < 0) return;
    const items = Array.from(
      listRef.current?.querySelectorAll<HTMLElement>("[data-row-key]") ?? [],
    );
    const columns =
      layout === "list" ? 1 : columnsOf(items.map((item) => item.offsetTop));
    const next = rows[moveIndex(index, event.key, rows.length, columns)];
    event.preventDefault();
    if (next === undefined || next.key === key) return;
    setActive(next.key);
    openers.current.get(next.key)?.focus();
  };

  return (
    <ul
      ref={listRef}
      aria-label={label}
      onKeyDown={onKeyDown}
      data-layout={layout}
      className={cn(
        layout === "grid"
          ? "grid grid-cols-[repeat(auto-fill,minmax(min(100%,15rem),1fr))] gap-4"
          : "flex flex-col gap-0.5",
      )}
    >
      {/* A card that leaves goes at once, so a list never holds a card that
          is on its way out: it would still take focus and be read out. */}
      {rows.map((row, index) => (
        <motion.li
          key={row.key}
          layout={reduced ? false : "position"}
          initial={settled ? preset.initial : false}
          animate={preset.animate}
          transition={glide({ reduced })}
          data-row-key={row.key}
          data-file={row.fileName}
          data-status={row.status}
          style={
            firstKeys.has(row.key)
              ? {
                  animationDelay: `${Math.min(index, STAGGER_MAX) * STAGGER_MS}ms`,
                }
              : undefined
          }
          className={cn(
            "group relative",
            firstKeys.has(row.key) && "animate-rise-in",
            layout === "grid"
              ? cn(
                  "flex flex-col rounded-2xl bg-island p-1.5 inset-ring inset-ring-border transition-[box-shadow,translate] duration-200 ease-delight hover:shadow-island hover:inset-ring-foreground/12 has-data-popup-open:shadow-island",
                  // No lift with reduced motion, from the system or the
                  // editor's own setting.
                  !reduced && "hover:-translate-y-0.5",
                )
              : "flex items-center gap-3 rounded-lg px-2 py-1.5 transition-colors duration-100 hover:bg-accent",
          )}
        >
          <ProjectItem
            row={row}
            layout={layout}
            reduced={reduced}
            now={now}
            busy={busy}
            tabbable={row.key === activeKey}
            opener={register(row.key)}
            onFocus={() => setActive(row.key)}
            actions={actions}
          />
        </motion.li>
      ))}
    </ul>
  );
}

function ProjectItem({
  row,
  layout,
  reduced,
  now,
  busy,
  tabbable,
  opener,
  onFocus,
  actions,
}: {
  row: StartRow;
  layout: HomeLayout;
  /** Reduced motion, from the system or the editor's own setting. */
  reduced: boolean;
  now: Date;
  busy: boolean;
  tabbable: boolean;
  opener: (element: HTMLButtonElement | null) => void;
  onFocus: () => void;
  actions: CardActions;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const metaId = useId();
  const whyId = useId();
  const usable = canOpen(row.status);
  const why = statusMessage(row);
  const line = editLine(row, now);
  const tool = line.actor ? actorToolLabel(line.actor) : undefined;
  // The list's Opened column, left empty when the line under the name
  // already says when it was opened.
  const opened =
    row.openedAt !== undefined
      ? `Opened ${relativeTime(row.openedAt, now)}`
      : "";

  const openMenu = (event: KeyboardEvent<HTMLButtonElement>) => {
    if (
      event.key === "ContextMenu" ||
      (event.shiftKey && event.key === "F10")
    ) {
      event.preventDefault();
      setMenuOpen(true);
    }
  };
  const contextMenu = (event: MouseEvent) => {
    event.preventDefault();
    setMenuOpen(true);
  };

  const meta = (
    <p
      id={metaId}
      className="flex min-w-0 items-center gap-1.5 text-muted-foreground text-xs"
    >
      {line.actor ? (
        <>
          <ActorAvatar actor={line.actor} />
          <span className="min-w-0 truncate">
            <span className="text-foreground">{line.actor.displayName}</span>
            {tool !== undefined ? (
              <span className="sr-only">, {tool}</span>
            ) : null}{" "}
            {line.text}
          </span>
        </>
      ) : (
        <span className="min-w-0 truncate">{line.text}</span>
      )}
      {row.open ? <span className="sr-only">, open now</span> : null}
    </p>
  );

  const openButton = (
    <button
      ref={opener}
      type="button"
      data-opener=""
      tabIndex={tabbable ? 0 : -1}
      onFocus={onFocus}
      onClick={() => {
        if (!busy) actions.open(row);
      }}
      onKeyDown={openMenu}
      // The button covers the whole card, so a right-click anywhere on it
      // lands here.
      onContextMenu={contextMenu}
      aria-disabled={usable ? undefined : true}
      aria-describedby={why !== undefined ? `${metaId} ${whyId}` : metaId}
      className={cn(
        "block max-w-full truncate rounded-sm text-left outline-none",
        // The button's hit area and focus ring cover the whole card.
        "after:absolute after:inset-0 after:content-[''] focus-visible:after:focus-ring",
        layout === "grid" ? "after:rounded-2xl" : "after:rounded-lg",
      )}
    >
      {row.name}
    </button>
  );

  const menu = (
    <ProjectMenu
      row={row}
      open={menuOpen}
      onOpenChange={setMenuOpen}
      busy={busy}
      tabbable={tabbable}
      onFocus={onFocus}
      actions={actions}
    />
  );

  if (layout === "list") {
    return (
      <>
        {/* Too small for the placeholder's words; its icon says enough. */}
        <div className="relative h-10 w-16 shrink-0 overflow-hidden rounded-md bg-canvas hairline-over [&_[data-cover-placeholder]>span]:hidden">
          <ProjectCover row={row} />
        </div>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <h2 className="flex min-w-0 items-center gap-2 font-medium text-sm">
            {openButton}
            {row.open ? <OpenBadge /> : null}
          </h2>
          {meta}
          {why !== undefined ? (
            <p id={whyId} className="text-muted-foreground text-xs">
              {why}
            </p>
          ) : null}
        </div>
        <span className="hidden w-24 shrink-0 text-muted-foreground text-xs tabular-nums md:block">
          {artboardCount(row)}
        </span>
        <span className="hidden w-32 shrink-0 whitespace-nowrap text-muted-foreground text-xs lg:block">
          {opened === line.text ? "" : opened}
        </span>
        {menu}
      </>
    );
  }

  return (
    <>
      {/* The cover sits in a tinted well inside the card, and leans in a
          little when the card is hovered. */}
      <div className="relative aspect-[16/10] overflow-hidden rounded-lg bg-canvas hairline-over">
        <div
          className={cn(
            "absolute inset-0 transition-[scale] duration-400 ease-delight",
            !reduced && "group-hover:scale-103",
          )}
        >
          <ProjectCover row={row} />
        </div>
        {row.open ? (
          <span className="absolute top-2 left-2">
            <OpenBadge />
          </span>
        ) : null}
      </div>
      <div className="flex items-start gap-1 pt-2.5 pr-0.5 pb-1 pl-1.5">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <h2 className="min-w-0 font-medium text-sm">{openButton}</h2>
          {meta}
          {why !== undefined ? (
            <p id={whyId} className="text-muted-foreground text-xs">
              {why}
            </p>
          ) : null}
        </div>
        {/* Level with the name's line rather than hanging below it. */}
        <div className="-mt-1.5 shrink-0">{menu}</div>
      </div>
    </>
  );
}

/** Marks a project that is open in Delight right now. */
function OpenBadge() {
  return (
    <span
      aria-hidden="true"
      className="inline-flex h-5 shrink-0 items-center gap-1 rounded-full bg-island px-2 font-medium text-2xs text-foreground shadow-raised inset-ring inset-ring-border"
    >
      <span className="size-1.5 rounded-full bg-iris" />
      Open
    </span>
  );
}

function ProjectMenu({
  row,
  open,
  onOpenChange,
  busy,
  tabbable,
  onFocus,
  actions,
}: {
  row: StartRow;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  busy: boolean;
  tabbable: boolean;
  onFocus: () => void;
  actions: CardActions;
}) {
  const usable = canOpen(row.status) && row.projectId !== undefined;
  const missing = row.status === "missing";
  return (
    <Menu open={open} onOpenChange={(next) => onOpenChange(next)}>
      <MenuTrigger
        aria-label={`More actions for ${row.name}`}
        tabIndex={tabbable ? 0 : -1}
        onFocus={onFocus}
        className="relative z-10 inline-flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:bg-accent hover:text-foreground focus-visible:focus-ring data-popup-open:bg-accent data-popup-open:text-foreground"
      >
        <Icon icon={Ellipsis} />
      </MenuTrigger>
      <MenuContent align="end">
        {usable ? (
          <>
            <MenuItem disabled={busy} onClick={() => actions.open(row)}>
              <Icon icon={ArrowUpRight} />
              Open
            </MenuItem>
            <MenuSeparator />
            <MenuItem disabled={busy} onClick={() => actions.rename(row)}>
              <Icon icon={Pencil} />
              Rename…
            </MenuItem>
            <MenuItem disabled={busy} onClick={() => actions.duplicate(row)}>
              <Icon icon={Copy} />
              Duplicate
            </MenuItem>
            <MenuItem disabled={busy} onClick={() => actions.exportCopy(row)}>
              <Icon icon={Download} />
              Export copy
            </MenuItem>
          </>
        ) : null}
        {missing ? (
          row.recent ? (
            <MenuItem disabled={busy} onClick={() => actions.locate(row)}>
              <Icon icon={LocateFixed} />
              Locate…
            </MenuItem>
          ) : null
        ) : (
          <MenuItem onClick={() => actions.copyPath(row)}>
            <Icon icon={FolderOpen} />
            Copy file path
          </MenuItem>
        )}
        {usable && row.open ? (
          <MenuItem disabled={busy} onClick={() => actions.close(row)}>
            <Icon icon={X} />
            Close
          </MenuItem>
        ) : null}
        {row.recent ? (
          <>
            <MenuSeparator />
            <MenuItem
              destructive
              disabled={busy}
              onClick={() => actions.forget(row)}
            >
              <Icon icon={ClockFading} />
              Remove from recent
            </MenuItem>
          </>
        ) : null}
      </MenuContent>
    </Menu>
  );
}
