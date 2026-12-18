// The start API over fetch. Errors come back as `{ error: ProtocolError }`.

import type { ProjectSummary, ProtocolError } from "@delight/protocol";
import {
  type CoverData,
  type ExportedCopy,
  type PairedAgent,
  type ProjectRef,
  type StartApi,
  StartError,
  type StartOverview,
} from "./types";

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

async function read<T>(response: Response): Promise<T> {
  const text = await response.text();
  let body: unknown = null;
  if (text.length > 0) {
    try {
      body = JSON.parse(text);
    } catch {
      body = null;
    }
  }
  if (!response.ok) {
    const error =
      body !== null && typeof body === "object" && "error" in body
        ? (body as { error: ProtocolError }).error
        : undefined;
    throw new StartError(
      error ?? {
        code: "internal",
        message: `The server answered ${response.status}.`,
      },
    );
  }
  return body as T;
}

/** A start API that talks to the server this page came from. */
export function createStartApi(
  fetchImpl: Fetch = (input, init) => fetch(input, init),
  base = "",
): StartApi {
  const get = <T>(path: string) =>
    fetchImpl(`${base}${path}`, {
      credentials: "same-origin",
      headers: { accept: "application/json" },
    }).then((response) => read<T>(response));
  const post = <T>(path: string, body: unknown) =>
    fetchImpl(`${base}${path}`, {
      method: "POST",
      credentials: "same-origin",
      headers: {
        accept: "application/json",
        "content-type": "application/json",
      },
      body: JSON.stringify(body),
    }).then((response) => read<T>(response));
  const project = (path: string, body: unknown) =>
    post<{ project: ProjectSummary }>(path, body).then((out) => out.project);
  const ref = (target: ProjectRef) => ({
    projectId: target.projectId,
    ...(target.fileName !== undefined ? { fileName: target.fileName } : {}),
  });

  return {
    overview: () => get<StartOverview>("/api/start"),
    create: (name, starter) =>
      project("/api/start/projects", { name, starter }),
    open: (fileName) => project("/api/start/open", { fileName }),
    rename: (target, name) =>
      project("/api/start/rename", { ...ref(target), name }),
    duplicate: (fileName, name) =>
      project("/api/start/duplicate", {
        fileName,
        ...(name !== undefined ? { name } : {}),
      }),
    exportCopy: (target, name) =>
      post<ExportedCopy>("/api/start/export", {
        ...ref(target),
        ...(name !== undefined ? { name } : {}),
      }),
    close: (projectId) => project("/api/start/close", { projectId }),
    locate: (fileName, to) =>
      post<unknown>("/api/start/locate", { fileName, to }).then(() => {}),
    forget: (fileName) =>
      post<unknown>("/api/start/forget", { fileName }).then(() => {}),
    pairAgent: (name) => post<PairedAgent>("/api/agents", { name }),
    // The server tags each cover with its revision, so the browser asks
    // again cheaply and gets the same cover back until the project changes.
    cover: (fileName) =>
      get<CoverData>(`/api/start/cover/${encodeURIComponent(fileName)}`),
    contentUrl: (fileName, sha256) =>
      `${base}/api/start/content/${encodeURIComponent(fileName)}/${encodeURIComponent(sha256)}`,
  };
}
