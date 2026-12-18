// The start screen: recent files, the other files in the projects folder,
// New, Open, Locate for a missing file, and rename, duplicate, export a copy,
// close and forget. A file saved by a newer version shows why it can't be
// opened, and nothing is sent that would write to it.

import type { ProjectSummary } from "@delight/protocol";
import { AnimatePresence, motion } from "motion/react";
import {
  type FormEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useState,
} from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import { arrive, glide, installFrameProbe, useReducedMotion } from "@/motion";
import {
  canOpen,
  locateCandidates,
  nextProjectName,
  relativeTime,
  type StartRow,
  startRows,
  statusMessage,
} from "./model";
import {
  StartError,
  type StartFile,
  type StartOverview,
  type StartScreenProps,
} from "./types";

type DialogState =
  | { kind: "new" }
  | { kind: "rename"; row: StartRow }
  | { kind: "locate"; row: StartRow }
  | null;

function followLink(project: ProjectSummary) {
  window.location.assign(project.link);
}

function followDownload(url: string) {
  window.location.assign(url);
}

function message(error: unknown): string {
  if (error instanceof StartError) {
    const next = error.error.nextAction;
    return next ? `${error.message} ${next}` : error.message;
  }
  return error instanceof Error ? error.message : String(error);
}

export function StartScreen({
  api,
  onOpenProject = followLink,
  onDownload = followDownload,
}: StartScreenProps) {
  const [overview, setOverview] = useState<StartOverview | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState>(null);
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    installFrameProbe();
  }, []);

  const refresh = useCallback(async () => {
    try {
      setOverview(await api.overview());
      setNow(new Date());
      setLoadError(null);
    } catch (error) {
      setLoadError(message(error));
    }
  }, [api]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  /** Runs one action at a time, shows its error, then refreshes the list. */
  const run = useCallback(
    async (key: string, action: () => Promise<void>) => {
      setBusy(key);
      setNotice(null);
      try {
        await action();
      } catch (error) {
        setNotice(message(error));
      } finally {
        setBusy(null);
        await refresh();
      }
    },
    [refresh],
  );

  const open = (row: StartRow) => {
    if (!canOpen(row.status)) {
      setNotice(statusMessage(row) ?? "This file can't be opened.");
      return;
    }
    void run(`open:${row.key}`, async () => {
      onOpenProject(await api.open(row.fileName));
    });
  };

  const ref = (row: StartRow) => ({
    projectId: row.projectId ?? "",
    fileName: row.fileName,
  });

  const rows = overview ? startRows(overview) : null;

  return (
    <main
      className="flex min-h-dvh flex-col items-center bg-background px-4 py-12 text-foreground"
      aria-busy={overview === null && loadError === null}
    >
      <div className="flex w-full max-w-2xl flex-col gap-6">
        <header className="flex items-start justify-between gap-4">
          <div className="flex flex-col gap-1">
            <h1 className="font-semibold text-xl">Delight</h1>
            {overview ? (
              <p className="text-muted-foreground text-sm">
                Projects in{" "}
                <span className="font-mono text-xs">
                  {overview.projectsDir}
                </span>
              </p>
            ) : null}
          </div>
          <Button
            variant="default"
            size="md"
            onClick={() => setDialog({ kind: "new" })}
            disabled={overview === null || busy !== null}
          >
            New project
          </Button>
        </header>

        {loadError !== null ? (
          <div
            role="alert"
            className="flex items-center justify-between gap-3 rounded-lg bg-destructive/10 p-3 text-sm"
          >
            <span>Delight couldn't list your projects. {loadError}</span>
            <Button variant="secondary" onClick={() => void refresh()}>
              Try again
            </Button>
          </div>
        ) : null}

        {notice !== null ? (
          <div
            role="status"
            className="flex items-start justify-between gap-3 rounded-lg bg-secondary p-3 text-sm ring-1 ring-border"
          >
            <span>{notice}</span>
            <Button variant="ghost" size="xs" onClick={() => setNotice(null)}>
              Dismiss
            </Button>
          </div>
        ) : null}

        {rows === null && loadError === null ? (
          <p className="text-muted-foreground text-sm">Loading projects…</p>
        ) : null}

        {rows !== null ? (
          <>
            <RowList
              title="Recent"
              empty="Files you open show up here."
              rows={rows.recents}
              now={now}
              busy={busy}
              onOpen={open}
              actions={(row) => (
                <>
                  {row.status === "missing" ? (
                    <Button
                      variant="secondary"
                      size="xs"
                      onClick={() => {
                        setDialog({ kind: "locate", row });
                        // Scan the folder again, so a file moved back in
                        // since the list loaded shows up as a choice.
                        void refresh();
                      }}
                    >
                      Locate
                    </Button>
                  ) : null}
                  <ProjectActions
                    row={row}
                    busy={busy}
                    onRename={() => setDialog({ kind: "rename", row })}
                    onDuplicate={() =>
                      void run(`duplicate:${row.key}`, async () => {
                        await api.duplicate(row.fileName);
                      })
                    }
                    onExport={() =>
                      void run(`export:${row.key}`, async () => {
                        const copy = await api.exportCopy(ref(row));
                        onDownload(copy.download);
                      })
                    }
                    onClose={() =>
                      void run(`close:${row.key}`, async () => {
                        await api.close(row.projectId ?? "");
                      })
                    }
                  />
                  <Button
                    variant="ghost"
                    size="xs"
                    disabled={busy !== null}
                    onClick={() =>
                      void run(`forget:${row.key}`, () =>
                        api.forget(row.fileName),
                      )
                    }
                  >
                    Remove from recent
                  </Button>
                </>
              )}
            />
            <RowList
              title="In the projects folder"
              empty="No other project files. Press New project, or copy a .delight file into the folder."
              rows={rows.others}
              now={now}
              busy={busy}
              onOpen={open}
              actions={(row) => (
                <ProjectActions
                  row={row}
                  busy={busy}
                  onRename={() => setDialog({ kind: "rename", row })}
                  onDuplicate={() =>
                    void run(`duplicate:${row.key}`, async () => {
                      await api.duplicate(row.fileName);
                    })
                  }
                  onExport={() =>
                    void run(`export:${row.key}`, async () => {
                      const copy = await api.exportCopy(ref(row));
                      onDownload(copy.download);
                    })
                  }
                  onClose={() =>
                    void run(`close:${row.key}`, async () => {
                      await api.close(row.projectId ?? "");
                    })
                  }
                />
              )}
            />
          </>
        ) : null}

        {overview ? (
          <footer className="flex flex-col gap-1 border-t pt-4 text-muted-foreground text-xs">
            <span>
              Agents connect at{" "}
              <span className="font-mono">{overview.mcpUrl}</span>
            </span>
            <span>Delight {overview.version}</span>
          </footer>
        ) : null}
      </div>

      <NewProjectDialog
        open={dialog?.kind === "new"}
        suggested={nextProjectName(overview)}
        busy={busy !== null}
        onCancel={() => setDialog(null)}
        onCreate={(name, starter) => {
          setDialog(null);
          void run("new", async () => {
            onOpenProject(await api.create(name, starter));
          });
        }}
      />
      <RenameDialog
        row={dialog?.kind === "rename" ? dialog.row : null}
        busy={busy !== null}
        onCancel={() => setDialog(null)}
        onRename={(row, name) => {
          setDialog(null);
          void run(`rename:${row.key}`, async () => {
            await api.rename(ref(row), name);
          });
        }}
      />
      <LocateDialog
        row={dialog?.kind === "locate" ? dialog.row : null}
        candidates={
          dialog?.kind === "locate" && overview
            ? locateCandidates(overview, dialog.row)
            : []
        }
        onCancel={() => setDialog(null)}
        onLocate={(row, file) => {
          setDialog(null);
          void run(`locate:${row.key}`, () =>
            api.locate(row.fileName, file.fileName),
          );
        }}
      />
    </main>
  );
}

function RowList({
  title,
  empty,
  rows,
  now,
  busy,
  onOpen,
  actions,
}: {
  title: string;
  empty: string;
  rows: StartRow[];
  now: Date;
  busy: string | null;
  onOpen: (row: StartRow) => void;
  actions: (row: StartRow) => ReactNode;
}) {
  const reduced = useReducedMotion();
  const preset = arrive({ reduced });
  const headingId = useId();
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-2">
      <h2 id={headingId} className="font-medium text-muted-foreground text-xs">
        {title}
      </h2>
      {rows.length === 0 ? (
        <p className="text-muted-foreground text-sm">{empty}</p>
      ) : (
        <ul className="flex flex-col gap-1">
          <AnimatePresence initial={false}>
            {rows.map((row) => {
              const why = statusMessage(row);
              const when =
                row.openedAt !== undefined
                  ? relativeTime(row.openedAt, now)
                  : relativeTime(row.updatedAt, now);
              return (
                <motion.li
                  key={row.key}
                  layout="position"
                  initial={preset.initial}
                  animate={preset.animate}
                  exit={preset.exit}
                  transition={glide({ reduced })}
                  data-file={row.fileName}
                  data-status={row.status}
                  className="flex flex-col gap-1 rounded-lg p-2 ring-1 ring-border"
                >
                  <div className="flex items-center gap-3">
                    <button
                      type="button"
                      onClick={() => onOpen(row)}
                      disabled={busy !== null}
                      aria-disabled={!canOpen(row.status)}
                      className="flex min-w-0 flex-1 flex-col items-start rounded-md px-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring aria-disabled:opacity-60"
                    >
                      <span className="truncate font-medium text-sm">
                        {row.name}
                      </span>
                      <span className="truncate text-muted-foreground text-xs">
                        {row.fileName}
                        {when ? ` · ${when}` : ""}
                        {row.open ? " · open" : ""}
                      </span>
                    </button>
                    <div className="flex shrink-0 items-center gap-1">
                      {actions(row)}
                    </div>
                  </div>
                  {why !== undefined ? (
                    <p className="px-1 text-muted-foreground text-xs">{why}</p>
                  ) : null}
                </motion.li>
              );
            })}
          </AnimatePresence>
        </ul>
      )}
    </section>
  );
}

function ProjectActions({
  row,
  busy,
  onRename,
  onDuplicate,
  onExport,
  onClose,
}: {
  row: StartRow;
  busy: string | null;
  onRename: () => void;
  onDuplicate: () => void;
  onExport: () => void;
  onClose: () => void;
}) {
  if (!canOpen(row.status) || row.projectId === undefined) return null;
  const disabled = busy !== null;
  return (
    <>
      <Button variant="ghost" size="xs" disabled={disabled} onClick={onRename}>
        Rename
      </Button>
      <Button
        variant="ghost"
        size="xs"
        disabled={disabled}
        onClick={onDuplicate}
      >
        Duplicate
      </Button>
      <Button variant="ghost" size="xs" disabled={disabled} onClick={onExport}>
        Export copy
      </Button>
      {row.open ? (
        <Button variant="ghost" size="xs" disabled={disabled} onClick={onClose}>
          Close
        </Button>
      ) : null}
    </>
  );
}

function NewProjectDialog({
  open,
  suggested,
  busy,
  onCancel,
  onCreate,
}: {
  open: boolean;
  suggested: string;
  busy: boolean;
  onCancel: () => void;
  onCreate: (name: string, starter: boolean) => void;
}) {
  const [name, setName] = useState(suggested);
  const [starter, setStarter] = useState(true);
  useEffect(() => {
    if (open) {
      setName(suggested);
      setStarter(true);
    }
  }, [open, suggested]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (trimmed.length > 0) onCreate(trimmed, starter);
  };
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? null : onCancel())}>
      <DialogContent className="max-w-sm">
        <form onSubmit={submit} className="flex flex-col gap-3 p-5">
          <DialogTitle>New project</DialogTitle>
          <DialogDescription>
            A new .delight file in the projects folder.
          </DialogDescription>
          <Field
            label="Project name"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <label className="flex items-center gap-2 text-sm">
            <input
              type="checkbox"
              checked={starter}
              onChange={(event) => setStarter(event.target.checked)}
            />
            Start with the component library and tokens
          </label>
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="default"
              disabled={busy || name.trim().length === 0}
            >
              Create
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function RenameDialog({
  row,
  busy,
  onCancel,
  onRename,
}: {
  row: StartRow | null;
  busy: boolean;
  onCancel: () => void;
  onRename: (row: StartRow, name: string) => void;
}) {
  const [name, setName] = useState("");
  useEffect(() => {
    if (row) setName(row.name);
  }, [row]);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const trimmed = name.trim();
    if (row && trimmed.length > 0) onRename(row, trimmed);
  };
  return (
    <Dialog
      open={row !== null}
      onOpenChange={(next) => (next ? null : onCancel())}
    >
      <DialogContent className="max-w-sm">
        <form onSubmit={submit} className="flex flex-col gap-3 p-5">
          <DialogTitle>Rename project</DialogTitle>
          <DialogDescription>
            The file keeps its name; the project's name changes for everyone.
          </DialogDescription>
          <Field
            label="Project name"
            value={name}
            onChange={(event) => setName(event.target.value)}
          />
          <div className="flex justify-end gap-2">
            <Button variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
            <Button
              type="submit"
              variant="default"
              disabled={busy || name.trim().length === 0}
            >
              Rename
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function LocateDialog({
  row,
  candidates,
  onCancel,
  onLocate,
}: {
  row: StartRow | null;
  candidates: StartFile[];
  onCancel: () => void;
  onLocate: (row: StartRow, file: StartFile) => void;
}) {
  return (
    <Dialog
      open={row !== null}
      onOpenChange={(next) => (next ? null : onCancel())}
    >
      <DialogContent className="max-w-md">
        <div className="flex flex-col gap-3 p-5">
          <DialogTitle>Locate “{row?.name ?? ""}”</DialogTitle>
          <DialogDescription>
            {row?.fileName} is no longer in the projects folder. Choose the file
            that holds this project now.
          </DialogDescription>
          {candidates.length === 0 ? (
            <p className="text-sm">
              No file in the projects folder holds this project. Move the file
              back into the folder, then try again.
            </p>
          ) : (
            <ul className="flex flex-col gap-1">
              {candidates.map((file) => (
                <li key={file.fileName}>
                  <Button
                    variant="secondary"
                    className="w-full justify-start"
                    onClick={() => row && onLocate(row, file)}
                  >
                    {file.fileName}
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <div className="flex justify-end">
            <Button variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
