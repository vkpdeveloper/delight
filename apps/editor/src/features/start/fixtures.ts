import type { ProjectSummary } from "@delight/protocol";
import type { StartApi, StartOverview } from "./types";

export const NOW = new Date("2026-12-18T12:00:00Z");

export function overviewFixture(): StartOverview {
  return {
    version: "0.1.0",
    projectsDir: "/home/kuru/Delight",
    editorUrl: "http://127.0.0.1:7410/",
    mcpUrl: "http://127.0.0.1:7410/mcp",
    remote: false,
    recents: [
      {
        fileName: "atom.delight",
        projectId: "prj_atom0000001",
        name: "Atom",
        openedAt: "2026-12-18T11:55:00Z",
        status: "ready",
        open: true,
      },
      {
        fileName: "moved.delight",
        projectId: "prj_moved000001",
        name: "Moved",
        openedAt: "2026-12-17T09:00:00Z",
        status: "missing",
        message:
          "This file is no longer in the projects folder. Locate it, or move it back.",
        open: false,
      },
    ],
    files: [
      {
        fileName: "atom.delight",
        status: "ready",
        projectId: "prj_atom0000001",
        name: "Atom",
        updatedAt: "2026-12-18T11:55:00Z",
        nodes: 120,
        bytes: 90_112,
        open: true,
      },
      {
        fileName: "moved-here.delight",
        status: "ready",
        projectId: "prj_moved000001",
        name: "Moved",
        updatedAt: "2026-12-17T09:00:00Z",
        nodes: 40,
        bytes: 40_960,
        open: false,
      },
      {
        fileName: "future.delight",
        status: "newerFormat",
        bytes: 8192,
        message:
          "This file was saved by a newer version of Delight. Update Delight to open it; this version won't change it.",
        open: false,
      },
    ],
  };
}

export function summary(id: string, name: string, fileName: string) {
  return {
    project: {
      id,
      name,
      formatVersion: 1,
      generation: 1,
      documentRevision: 1,
      libraryRevision: 1,
      createdAt: "2026-12-18T12:00:00Z",
      updatedAt: "2026-12-18T12:00:00Z",
    },
    fileName,
    link: `/p/${id}`,
    missing: false,
  } as unknown as ProjectSummary;
}

/** A start API whose every method records its calls. */
export function fakeApi(overview: StartOverview = overviewFixture()) {
  const calls: { method: string; args: unknown[] }[] = [];
  const record =
    <T>(method: string, answer: (...args: never[]) => T) =>
    async (...args: unknown[]) => {
      calls.push({ method, args });
      return answer(...(args as never[]));
    };
  const api: StartApi = {
    overview: record("overview", () => overview),
    create: record("create", (name: string) =>
      summary("prj_new00000001", name, `${name}.delight`),
    ),
    open: record("open", (fileName: string) =>
      summary("prj_atom0000001", "Atom", fileName),
    ),
    rename: record("rename", () =>
      summary("prj_atom0000001", "Renamed", "atom.delight"),
    ),
    duplicate: record("duplicate", () =>
      summary("prj_copy0000001", "Atom copy", "atom-copy.delight"),
    ),
    exportCopy: record("exportCopy", () => ({
      project: summary("prj_atom0000001", "Atom", "exports/atom.delight"),
      download: "/api/start/exports/atom.delight",
    })),
    close: record("close", () =>
      summary("prj_atom0000001", "Atom", "atom.delight"),
    ),
    locate: record("locate", () => undefined),
    forget: record("forget", () => undefined),
  };
  return { api, calls };
}
