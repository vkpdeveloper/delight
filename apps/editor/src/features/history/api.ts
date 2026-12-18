// The editor's client for version history. It sends the same checkpoint
// requests an agent sends to the MCP `checkpoint` tool, so people and agents
// save, compare, restore and recover by one set of rules, and it reads a
// checkpoint's saved content for the read-only historical view.

import {
  type ArtboardId,
  ArtboardSnapshotSchema,
  type Checkpoint,
  type CheckpointId,
  type CheckpointInput,
  type CheckpointOutput,
  CheckpointOutputSchema,
  CheckpointSchema,
  type Comparison,
  type Expectations,
  type Generation,
  LibrarySchema,
  newOperationId,
  type OperationId,
  type PageId,
  PageSchema,
  type ProjectId,
  ProjectSchema,
  type ProtocolError,
  ProtocolErrorSchema,
  type RecoverMode,
  type RestorePlan,
  type VersionRef,
  type WriteResult,
} from "@delight/protocol";
import type { CheckpointContent } from "./types";

/** A failed history request, carrying the runtime's error. */
export class HistoryError extends Error {
  readonly error: ProtocolError;

  constructor(error: ProtocolError) {
    super(error.message);
    this.name = "HistoryError";
    this.error = error;
  }

  get code(): ProtocolError["code"] {
    return this.error.code;
  }
}

/** Whether `error` is the runtime saying the project moved to a new generation. */
export function isStaleGeneration(error: unknown): boolean {
  return error instanceof HistoryError && error.code === "stale_generation";
}

export interface SaveRequest {
  name: string;
  note?: string;
  operationId?: OperationId;
}

export interface RecoverRequest {
  checkpointId: CheckpointId;
  artboardId: ArtboardId;
  pageId: PageId;
  mode: RecoverMode;
  expect: Expectations;
  operationId?: OperationId;
}

export interface HistoryApi {
  /** Every checkpoint, newest first. */
  list(projectId: ProjectId): Promise<Checkpoint[]>;
  save(
    projectId: ProjectId,
    request: SaveRequest,
  ): Promise<{ checkpoint: Checkpoint; link?: string }>;
  compare(
    projectId: ProjectId,
    from: VersionRef,
    to: VersionRef,
  ): Promise<Comparison>;
  planRestore(
    projectId: ProjectId,
    checkpointId: CheckpointId,
  ): Promise<RestorePlan>;
  restore(
    projectId: ProjectId,
    checkpointId: CheckpointId,
    expectedGeneration: Generation,
  ): Promise<WriteResult>;
  recover(projectId: ProjectId, request: RecoverRequest): Promise<WriteResult>;
  /** Deletes a checkpoint; answers the bytes it freed. */
  remove(projectId: ProjectId, checkpointId: CheckpointId): Promise<number>;
  content(
    projectId: ProjectId,
    checkpointId: CheckpointId,
  ): Promise<CheckpointContent>;
}

export interface HistoryApiOptions {
  /** Where the server is; the page's own origin by default. */
  baseUrl?: string;
  fetch?: typeof fetch;
}

function failure(message: string): HistoryError {
  return new HistoryError({ code: "internal", message });
}

async function errorFrom(response: Response): Promise<HistoryError> {
  try {
    const body: unknown = await response.json();
    const error =
      body !== null && typeof body === "object" && "error" in body
        ? ProtocolErrorSchema.safeParse(body.error)
        : undefined;
    if (error?.success) return new HistoryError(error.data);
  } catch {
    // Not JSON; fall through to a plain message.
  }
  return failure(
    response.status === 401 || response.status === 403
      ? "Sign in again to see version history."
      : "Something went wrong. Try again.",
  );
}

/** Talks to the server's history routes. */
export function createHistoryApi(options: HistoryApiOptions = {}): HistoryApi {
  const base = (options.baseUrl ?? "").replace(/\/$/, "");
  const send: typeof fetch =
    options.fetch ?? ((input, init) => fetch(input, init));

  async function request(path: string, init?: RequestInit): Promise<unknown> {
    let response: Response;
    try {
      response = await send(`${base}${path}`, {
        credentials: "same-origin",
        ...init,
        headers: { accept: "application/json", ...init?.headers },
      });
    } catch {
      throw failure(
        "Can't reach Delight. Check that it's running and try again.",
      );
    }
    if (!response.ok) throw await errorFrom(response);
    return response.json();
  }

  async function checkpoint(input: CheckpointInput): Promise<CheckpointOutput> {
    const body = await request("/api/checkpoint", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(input),
    });
    const parsed = CheckpointOutputSchema.safeParse(body);
    if (!parsed.success)
      throw failure(
        "Delight couldn't confirm the version. Reload the page to check it.",
      );
    return parsed.data;
  }

  function required<T>(value: T | undefined, what: string): T {
    if (value === undefined)
      throw failure(`The ${what} didn't load. Reload the page and try again.`);
    return value;
  }

  return {
    async list(projectId) {
      const output = await checkpoint({ action: "list", projectId });
      return output.checkpoints;
    },

    async save(projectId, { name, note, operationId }) {
      const output = await checkpoint({
        action: "create",
        projectId,
        name,
        note: note ?? "",
        operationId: operationId ?? newOperationId(),
      });
      return {
        checkpoint: required(output.checkpoints[0], "new version"),
        link: output.link,
      };
    },

    async compare(projectId, from, to) {
      const output = await checkpoint({
        action: "compare",
        projectId,
        from,
        to,
      });
      return required(output.comparison, "comparison");
    },

    async planRestore(projectId, checkpointId) {
      const output = await checkpoint({
        action: "planRestore",
        projectId,
        checkpointId,
      });
      return required(output.restorePlan, "restore plan");
    },

    async restore(projectId, checkpointId, expectedGeneration) {
      const output = await checkpoint({
        action: "restore",
        projectId,
        checkpointId,
        expectedGeneration,
      });
      return required(output.result, "restore result");
    },

    async recover(projectId, request) {
      const output = await checkpoint({
        action: "recover",
        projectId,
        checkpointId: request.checkpointId,
        artboardId: request.artboardId,
        pageId: request.pageId,
        recoverMode: request.mode,
        expect: request.expect,
        operationId: request.operationId ?? newOperationId(),
      });
      return required(output.result, "recovered artboard");
    },

    async remove(projectId, checkpointId) {
      const output = await checkpoint({
        action: "delete",
        projectId,
        checkpointId,
      });
      return output.reclaimedBytes ?? 0;
    },

    async content(projectId, checkpointId) {
      const body = await request(
        `/api/projects/${encodeURIComponent(projectId)}/checkpoints/${encodeURIComponent(checkpointId)}`,
      );
      return parseContent(body);
    },
  };
}

/** Reads a checkpoint's content as the server sends it. */
export function parseContent(body: unknown): CheckpointContent {
  const raw = (body ?? {}) as Record<string, unknown>;
  const checkpoint = CheckpointSchema.safeParse(raw.checkpoint);
  const project = ProjectSchema.safeParse(raw.project);
  const pages = PageSchema.array().safeParse(raw.pages);
  const artboards = ArtboardSnapshotSchema.array().safeParse(raw.artboards);
  const library = LibrarySchema.safeParse(raw.library);
  if (
    !checkpoint.success ||
    !project.success ||
    !pages.success ||
    !artboards.success ||
    !library.success
  ) {
    throw failure(
      "This version couldn't be opened. Reload the page and try again.",
    );
  }
  return {
    checkpoint: checkpoint.data,
    project: project.data,
    pages: pages.data,
    artboards: artboards.data,
    library: library.data,
  };
}
