// The live feed source: the runtime's attribution API, which answers from
// the same activity log as the MCP `history` tool.

import {
  CheckpointSchema,
  HistoryEntrySchema,
  type ProjectId,
} from "@delight/protocol";
import type { AttributionSource, FeedPage, FeedQuery } from "./types";

const EntriesSchema = HistoryEntrySchema.array();
const CheckpointsSchema = CheckpointSchema.array();

/** Checks a feed page from the runtime against the shared contracts. */
export function parseFeedPage(body: unknown): FeedPage {
  if (typeof body !== "object" || body === null) {
    throw new AttributionRequestError("The activity log answer was empty.", 0);
  }
  const record = body as Record<string, unknown>;
  const page: FeedPage = {
    entries: EntriesSchema.parse(record.entries ?? []),
    checkpoints: CheckpointsSchema.parse(record.checkpoints ?? []),
  };
  if (typeof record.nextCursor === "string") {
    page.nextCursor = record.nextCursor;
  }
  return page;
}

/** The API path for one project's attribution feed. */
export function attributionPath(projectId: ProjectId): string {
  return `/api/projects/${encodeURIComponent(projectId)}/attribution`;
}

/** The query string for a feed request, leaving out what is not set. */
export function feedSearch(query: FeedQuery): string {
  const params = new URLSearchParams();
  if (query.actorId) params.set("actorId", query.actorId);
  if (query.clientKind) params.set("clientKind", query.clientKind);
  if (query.artboardId) params.set("artboardId", query.artboardId);
  if (query.cursor) params.set("cursor", query.cursor);
  if (query.limit !== undefined) params.set("limit", String(query.limit));
  const text = params.toString();
  return text === "" ? "" : `?${text}`;
}

/** The runtime's message from an error body: `{ error: { message } }`. */
function errorMessage(body: unknown): string | undefined {
  if (typeof body !== "object" || body === null) return undefined;
  const record = body as Record<string, unknown>;
  const error = record.error;
  if (typeof error === "object" && error !== null) {
    const message = (error as Record<string, unknown>).message;
    if (typeof message === "string") return message;
  }
  return typeof record.message === "string" ? record.message : undefined;
}

export class AttributionRequestError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

/** Reads the feed over HTTP from the runtime that serves the editor. */
export function createHttpAttributionSource(
  projectId: ProjectId,
  options: { baseUrl?: string; fetch?: typeof fetch } = {},
): AttributionSource {
  const base = options.baseUrl ?? "";
  const doFetch = options.fetch ?? globalThis.fetch.bind(globalThis);
  return {
    async list(query: FeedQuery, signal?: AbortSignal): Promise<FeedPage> {
      const reply = await doFetch(
        `${base}${attributionPath(projectId)}${feedSearch(query)}`,
        {
          credentials: "same-origin",
          headers: { Accept: "application/json" },
          signal,
        },
      );
      const body: unknown = await reply.json().catch(() => undefined);
      if (!reply.ok) {
        const message =
          errorMessage(body) ??
          `The activity log couldn't be read (HTTP ${reply.status}).`;
        throw new AttributionRequestError(message, reply.status);
      }
      return parseFeedPage(body);
    },
  };
}
