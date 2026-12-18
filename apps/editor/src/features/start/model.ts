// Pure helpers for the start screen: which rows to show, in what order, and
// what each one can do.

import type { Actor } from "@delight/protocol";
import { readableError } from "@/lib/readable-error";
import type {
  CoverSummary,
  FileStatus,
  LastEdit,
  StartFile,
  StartOverview,
  StartRecent,
} from "./types";

export interface StartRow {
  /** Unique per row: recents and folder files can share a file name. */
  key: string;
  fileName: string;
  name: string;
  projectId?: string;
  status: FileStatus;
  message?: string;
  open: boolean;
  /** When this person last opened it, for recents. */
  openedAt?: string;
  updatedAt?: string;
  /** A recent file, which Forget and Locate apply to. */
  recent: boolean;
  /** What the projects home shows, from the file in the folder. */
  revision?: string;
  pages?: number;
  artboards?: number;
  cover?: CoverSummary;
  lastEdit?: LastEdit;
}

export function canOpen(status: FileStatus): boolean {
  return status === "ready";
}

/**
 * The sentence shown under a row that can't be opened. The server's own
 * sentence wins unless it carries details such as a database error, which
 * only a developer could act on.
 */
export function statusMessage(row: Pick<StartRow, "status" | "message">) {
  if (row.message !== undefined && row.message.length > 0) {
    const message = readableError(row.message, "");
    if (message !== "" && !message.includes(": ")) return message;
  }
  switch (row.status) {
    case "ready":
      return undefined;
    case "newerFormat":
      return "This file was saved by a newer version of Delight. Update Delight to open it; this version won't change it.";
    case "missing":
      return "This file is no longer in the projects folder. Locate it, or move it back.";
    case "unsupported":
      return "This isn't a Delight project file.";
    case "unreadable":
      return "Delight couldn't read this file.";
  }
}

/** The summary fields of a file, without the ones that are missing. */
function summaryOf(file: StartFile | undefined): Partial<StartRow> {
  if (file === undefined) return {};
  return {
    ...(file.updatedAt !== undefined ? { updatedAt: file.updatedAt } : {}),
    ...(file.revision !== undefined ? { revision: file.revision } : {}),
    ...(file.pages !== undefined ? { pages: file.pages } : {}),
    ...(file.artboards !== undefined ? { artboards: file.artboards } : {}),
    ...(file.cover !== undefined ? { cover: file.cover } : {}),
    ...(file.lastEdit !== undefined ? { lastEdit: file.lastEdit } : {}),
  };
}

/** The folder file that holds a recent's project now, if it is still there. */
function fileOfRecent(
  overview: StartOverview,
  recent: StartRecent,
): StartFile | undefined {
  if (recent.status !== "ready") return undefined;
  return overview.files.find(
    (file) =>
      file.fileName === recent.fileName && file.projectId === recent.projectId,
  );
}

function fromRecent(recent: StartRecent, file?: StartFile): StartRow {
  return {
    key: `recent:${recent.fileName}`,
    fileName: recent.fileName,
    name: recent.name,
    projectId: recent.projectId,
    status: recent.status,
    ...(recent.message !== undefined ? { message: recent.message } : {}),
    open: recent.open,
    openedAt: recent.openedAt,
    recent: true,
    ...summaryOf(file),
  };
}

function fromFile(file: StartFile): StartRow {
  return {
    key: `file:${file.fileName}`,
    fileName: file.fileName,
    name: file.name ?? stem(file.fileName),
    ...(file.projectId !== undefined ? { projectId: file.projectId } : {}),
    status: file.status,
    ...(file.message !== undefined ? { message: file.message } : {}),
    open: file.open,
    recent: false,
    ...summaryOf(file),
  };
}

export function stem(fileName: string): string {
  return fileName.replace(/\.delight$/i, "");
}

/**
 * Recent files first, newest first as the server sends them, then the other
 * files in the projects folder by name. A folder file that is also recent
 * shows once, as the recent. When the file now holds another project, the
 * recent shows as missing and the folder file still shows, so the project
 * that is there now can be opened.
 */
export function startRows(overview: StartOverview): {
  recents: StartRow[];
  others: StartRow[];
} {
  const recents = overview.recents.map((recent) =>
    fromRecent(recent, fileOfRecent(overview, recent)),
  );
  const seen = new Map(recents.map((row) => [row.fileName, row.projectId]));
  const sameAsRecent = (file: StartFile) =>
    seen.has(file.fileName) &&
    (file.projectId === undefined ||
      file.projectId === seen.get(file.fileName));
  const others = overview.files
    .filter((file) => !sameAsRecent(file))
    .map(fromFile)
    .sort((a, b) => a.name.localeCompare(b.name));
  return { recents, others };
}

/** Files in the folder that hold the same project as a missing recent. */
export function locateCandidates(
  overview: StartOverview,
  row: StartRow,
): StartFile[] {
  return overview.files.filter(
    (file) =>
      file.fileName !== row.fileName &&
      file.status === "ready" &&
      row.projectId !== undefined &&
      file.projectId === row.projectId,
  );
}

/** "Untitled", then "Untitled 2", "Untitled 3", skipping names in use. */
export function nextProjectName(
  overview: StartOverview | null,
  base = "Untitled",
): string {
  const used = new Set<string>();
  for (const file of overview?.files ?? []) {
    used.add((file.name ?? stem(file.fileName)).toLowerCase());
  }
  if (!used.has(base.toLowerCase())) return base;
  for (let n = 2; ; n += 1) {
    const name = `${base} ${n}`;
    if (!used.has(name.toLowerCase())) return name;
  }
}

/** "just now", "5 min ago", "3 h ago", "2 days ago" or a date. */
export function relativeTime(iso: string | undefined, now: Date): string {
  if (iso === undefined) return "";
  const then = new Date(iso);
  const ms = now.getTime() - then.getTime();
  if (Number.isNaN(ms)) return "";
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return days === 1 ? "yesterday" : `${days} days ago`;
  return then.toLocaleDateString(undefined, {
    year: "numeric",
    month: "short",
    day: "numeric",
  });
}

// ---- the projects home ----

/** The two lists the projects home shows. */
export type HomeView = "recent" | "all";

/** How a list is ordered. */
export type HomeSort = "opened" | "edited" | "name";

export const SORT_LABELS: Record<HomeSort, string> = {
  opened: "Last opened",
  edited: "Last edited",
  name: "Name",
};

/**
 * Recent: the files this person opened, newest first, each with what the
 * folder file shows of it. All projects: every file in the projects folder,
 * with when this person last opened it where they did.
 */
export function homeRows(
  overview: StartOverview,
): Record<HomeView, StartRow[]> {
  const recent = overview.recents.map((entry) =>
    fromRecent(entry, fileOfRecent(overview, entry)),
  );
  const all = overview.files.map((file) => {
    const row = fromFile(file);
    const opened = overview.recents.find(
      (entry) =>
        entry.fileName === file.fileName && entry.projectId === file.projectId,
    );
    return opened === undefined ? row : { ...row, openedAt: opened.openedAt };
  });
  return { recent, all };
}

/** When the project last changed: its last edit, else the file's own time. */
export function editedAt(row: StartRow): string | undefined {
  return row.lastEdit?.at ?? row.updatedAt;
}

function time(iso: string | undefined): number {
  if (iso === undefined) return Number.NEGATIVE_INFINITY;
  const value = Date.parse(iso);
  return Number.isNaN(value) ? Number.NEGATIVE_INFINITY : value;
}

const byName = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});

/** Newest first, rows without a time last, then by name. Never mutates. */
export function sortRows(
  rows: readonly StartRow[],
  sort: HomeSort,
): StartRow[] {
  const named = (a: StartRow, b: StartRow) =>
    byName.compare(a.name, b.name) || byName.compare(a.fileName, b.fileName);
  const newest = (a: number, b: number) => (a === b ? 0 : a > b ? -1 : 1);
  return [...rows].sort((a, b) => {
    switch (sort) {
      case "name":
        return named(a, b);
      case "opened":
        return (
          newest(time(a.openedAt), time(b.openedAt)) ||
          newest(time(editedAt(a)), time(editedAt(b))) ||
          named(a, b)
        );
      default:
        return newest(time(editedAt(a)), time(editedAt(b))) || named(a, b);
    }
  });
}

/**
 * Rows whose name, file name or last editor holds every word of the query,
 * ignoring case. An empty query keeps every row.
 */
export function filterRows(
  rows: readonly StartRow[],
  query: string,
): StartRow[] {
  const words = query.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return [...rows];
  return rows.filter((row) => {
    const text = [row.name, row.fileName, row.lastEdit?.actor.displayName ?? ""]
      .join(" ")
      .toLocaleLowerCase();
    return words.every((word) => text.includes(word));
  });
}

/** "3 artboards", "1 artboard", or nothing when unknown. */
export function artboardCount(row: StartRow): string | undefined {
  if (row.artboards === undefined) return undefined;
  return row.artboards === 1 ? "1 artboard" : `${row.artboards} artboards`;
}

/**
 * Who changed a project last and when, for its card: "edited 5 min ago"
 * beside the person or agent, else when the file changed, else when this
 * person last opened it.
 */
export function editLine(
  row: StartRow,
  now: Date,
): { actor?: Actor; text: string } {
  if (row.lastEdit !== undefined) {
    const when = relativeTime(row.lastEdit.at, now);
    return { actor: row.lastEdit.actor, text: when ? `edited ${when}` : "" };
  }
  const edited = relativeTime(row.updatedAt, now);
  if (edited) return { text: `Edited ${edited}` };
  const opened = relativeTime(row.openedAt, now);
  return { text: opened ? `Opened ${opened}` : "" };
}

/** The keys that move between cards. */
export type MoveKey =
  "ArrowLeft" | "ArrowRight" | "ArrowUp" | "ArrowDown" | "Home" | "End";

export function isMoveKey(key: string): key is MoveKey {
  return (
    key === "ArrowLeft" ||
    key === "ArrowRight" ||
    key === "ArrowUp" ||
    key === "ArrowDown" ||
    key === "Home" ||
    key === "End"
  );
}

/**
 * The card a key moves to in a grid of `count` cards laid out `columns`
 * wide (one for a list). Down from a row above a shorter last row lands on
 * the last card; moves past either end stay put.
 */
export function moveIndex(
  index: number,
  key: MoveKey,
  count: number,
  columns: number,
): number {
  if (count <= 0) return -1;
  const last = count - 1;
  const at = Math.min(Math.max(index, 0), last);
  const width = Math.max(1, columns);
  switch (key) {
    case "Home":
      return 0;
    case "End":
      return last;
    case "ArrowLeft":
      return Math.max(0, at - 1);
    case "ArrowRight":
      return Math.min(last, at + 1);
    case "ArrowUp":
      return at - width >= 0 ? at - width : at;
    case "ArrowDown": {
      if (at + width <= last) return at + width;
      const row = Math.floor(at / width);
      const lastRow = Math.floor(last / width);
      return row < lastRow ? last : at;
    }
  }
}

/** How many cards share the first card's row, from where they are drawn. */
export function columnsOf(tops: readonly number[]): number {
  if (tops.length === 0) return 1;
  const first = tops[0] ?? 0;
  let columns = 0;
  for (const top of tops) {
    if (Math.abs(top - first) > 2) break;
    columns += 1;
  }
  return Math.max(1, columns);
}
