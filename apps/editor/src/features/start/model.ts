// Pure helpers for the start screen: which rows to show, in what order, and
// what each one can do.

import type {
  FileStatus,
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
}

export function canOpen(status: FileStatus): boolean {
  return status === "ready";
}

/** The sentence shown under a row that can't be opened. */
export function statusMessage(row: Pick<StartRow, "status" | "message">) {
  if (row.message !== undefined && row.message.length > 0) return row.message;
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

function fromRecent(recent: StartRecent): StartRow {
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
    ...(file.updatedAt !== undefined ? { updatedAt: file.updatedAt } : {}),
    recent: false,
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
  const recents = overview.recents.map(fromRecent);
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
