// The start screen's dialogs: a new project, renaming one, and choosing the
// file that holds a project whose file moved.

import { type FormEvent, useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field } from "@/components/ui/field";
import type { StartRow } from "./model";
import type { StartFile } from "./types";

export function NewProjectDialog({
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
            Give it a name. You can rename it any time.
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

export function RenameDialog({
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
            The new name shows for everyone who works on this project.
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

export function LocateDialog({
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
            This project's file was moved or renamed. Choose the file that holds
            it now.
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
                    className="w-full min-w-0 justify-start"
                    title={file.fileName}
                    onClick={() => row && onLocate(row, file)}
                  >
                    <span className="truncate">{file.fileName}</span>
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
