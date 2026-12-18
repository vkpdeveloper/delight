// A small MCP agent for seeding and for the token change: pairs with a
// running server, declares itself, and sends writes that keep their
// expected revisions current, retrying a lost race or a rate limit.

import { randomBytes } from "node:crypto";
import type { Json } from "../dataset";

const PROTOCOL = "2025-06-18";
const MAX_TRIES = 20;

export function newId(prefix: string): string {
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  for (const byte of randomBytes(16)) out += alphabet[byte % alphabet.length];
  return `${prefix}_${out}`;
}

function parseBody(text: string, contentType: string | null): Json {
  if (contentType?.includes("text/event-stream")) {
    const data = text
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .filter(Boolean)
      .at(-1);
    return data ? (JSON.parse(data) as Json) : {};
  }
  return text ? (JSON.parse(text) as Json) : {};
}

/** A tool's refusal, with the protocol error it carried. */
export class ToolRefused extends Error {
  constructor(
    readonly tool: string,
    readonly error: Json,
  ) {
    super(`${tool} was refused: ${JSON.stringify(error).slice(0, 2_000)}`);
  }
}

export interface Revisions {
  generation: number;
  document: number;
  library: number;
  artboards: Map<string, number>;
}

export interface WriteOutcome {
  generation: number;
  documentRevision: number;
  libraryRevision: number;
  artboards: Record<string, number>;
  actorId?: string;
  operationId?: string;
}

export interface PageSummary {
  page: { id: string; name: string };
  artboards: { id: string; name: string; revision: number }[];
}

export class PerfAgent {
  private session: string | null = null;
  private protocol = PROTOCOL;
  private nextId = 1;
  readonly revisions: Revisions = {
    generation: 0,
    document: 0,
    library: 0,
    artboards: new Map(),
  };

  private constructor(
    readonly baseUrl: string,
    private readonly token: string,
    readonly projectId: string,
  ) {}

  /** Pairs as a new agent, starts an MCP session and declares itself. */
  static async join(
    baseUrl: string,
    projectId: string,
    displayName: string,
  ): Promise<PerfAgent> {
    const reply = await fetch(`${baseUrl}/api/agents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "delight-perf-browser" }),
    });
    if (reply.status !== 201) {
      throw new Error(`Pairing failed: ${reply.status} ${await reply.text()}`);
    }
    const { token } = (await reply.json()) as { token: string };
    const agent = new PerfAgent(baseUrl, token, projectId);
    await agent.connect();
    await agent.declare(displayName);
    return agent;
  }

  private post(body: Json): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    };
    if (this.session) {
      headers["Mcp-Session-Id"] = this.session;
      headers["MCP-Protocol-Version"] = this.protocol;
    }
    return fetch(`${this.baseUrl}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  }

  private async connect(): Promise<void> {
    const reply = await this.post({
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: {
        protocolVersion: PROTOCOL,
        capabilities: {},
        clientInfo: { name: "delight-perf-browser", version: "1.0.0" },
      },
    });
    const text = await reply.text();
    if (!reply.ok) throw new Error(`initialize: ${reply.status} ${text}`);
    this.session = reply.headers.get("mcp-session-id");
    const body = parseBody(text, reply.headers.get("content-type"));
    const result = body.result as { protocolVersion?: string } | undefined;
    this.protocol = result?.protocolVersion ?? PROTOCOL;
    await this.post({ jsonrpc: "2.0", method: "notifications/initialized" });
  }

  async call(tool: string, args: Json): Promise<Json> {
    const reply = await this.post({
      jsonrpc: "2.0",
      id: this.nextId++,
      method: "tools/call",
      params: { name: tool, arguments: args },
    });
    const text = await reply.text();
    if (!reply.ok) throw new Error(`${tool}: HTTP ${reply.status} ${text}`);
    const body = parseBody(text, reply.headers.get("content-type"));
    if (body.error) throw new Error(`${tool}: ${JSON.stringify(body.error)}`);
    const result = body.result as {
      isError?: boolean;
      structuredContent?: Json;
      content?: { text?: string }[];
    };
    const content = result.content?.[0]?.text ?? "{}";
    if (result.isError) {
      let error: Json;
      try {
        error = JSON.parse(content) as Json;
      } catch {
        error = { message: content };
      }
      throw new ToolRefused(tool, error);
    }
    return result.structuredContent ?? (JSON.parse(content) as Json);
  }

  private async declare(displayName: string): Promise<void> {
    await this.refresh(displayName);
  }

  /**
   * Reads the project's revisions and every page with its artboards,
   * following the context's pages of results.
   */
  async refresh(displayName = "Perf Seeder"): Promise<PageSummary[]> {
    const pages = new Map<string, PageSummary>();
    let cursor: string | undefined;
    for (let round = 0; round < 100; round += 1) {
      const args: Json = {
        projectId: this.projectId,
        agent: { model: "perf-seed", reasoningEffort: "low", displayName },
      };
      if (cursor) args.cursor = cursor;
      const out = (await this.call("context", args)) as {
        project: {
          generation: number;
          documentRevision: number;
          libraryRevision: number;
        };
        pages: PageSummary[];
        nextCursor?: string;
      };
      this.revisions.generation = out.project.generation;
      this.revisions.document = out.project.documentRevision;
      this.revisions.library = out.project.libraryRevision;
      for (const summary of out.pages) {
        const known = pages.get(summary.page.id);
        if (known) {
          const seen = new Set(known.artboards.map((a) => a.id));
          for (const artboard of summary.artboards) {
            if (!seen.has(artboard.id)) known.artboards.push(artboard);
          }
        } else {
          pages.set(summary.page.id, {
            page: summary.page,
            artboards: [...summary.artboards],
          });
        }
        for (const artboard of summary.artboards) {
          this.revisions.artboards.set(artboard.id, artboard.revision);
        }
      }
      if (!out.nextCursor) break;
      cursor = out.nextCursor;
    }
    return [...pages.values()];
  }

  private absorb(current: Json | undefined): void {
    if (!current) return;
    const value = current as {
      generation?: number;
      documentRevision?: number;
      libraryRevision?: number;
      artboards?: Record<string, number>;
    };
    if (typeof value.generation === "number") {
      this.revisions.generation = value.generation;
    }
    if (typeof value.documentRevision === "number") {
      this.revisions.document = value.documentRevision;
    }
    if (typeof value.libraryRevision === "number") {
      this.revisions.library = value.libraryRevision;
    }
    for (const [id, revision] of Object.entries(value.artboards ?? {})) {
      this.revisions.artboards.set(id, revision);
    }
  }

  /**
   * Sends one batch. `scope` says which revisions it expects: the
   * document, the library, and the artboards its node ops touch.
   */
  async write(
    ops: Json[],
    label: string,
    scope: { document?: boolean; library?: boolean; artboards?: string[] },
  ): Promise<WriteOutcome> {
    const operationId = newId("op");
    for (let attempt = 0; attempt < MAX_TRIES; attempt += 1) {
      const expect: Json = { generation: this.revisions.generation };
      if (scope.document) expect.document = this.revisions.document;
      if (scope.library) expect.library = this.revisions.library;
      if (scope.artboards?.length) {
        const artboards: Record<string, number> = {};
        for (const id of scope.artboards) {
          artboards[id] = this.revisions.artboards.get(id) ?? 0;
        }
        expect.artboards = artboards;
      }
      try {
        const out = (await this.call("write", {
          projectId: this.projectId,
          operationId,
          expect,
          ops,
          label,
        })) as unknown as WriteOutcome;
        this.absorb(out as unknown as Json);
        return { ...out, operationId };
      } catch (error) {
        if (!(error instanceof ToolRefused)) throw error;
        const code = String(error.error.code ?? "");
        if (code === "stale_revision" || code === "stale_generation") {
          this.absorb(error.error.current as Json | undefined);
          if (!error.error.current) await this.refresh();
          continue;
        }
        if (code === "rate_limited" || code === "queue_full") {
          const wait = Number(error.error.retryAfterMs ?? 500);
          await new Promise((done) => setTimeout(done, wait));
          continue;
        }
        throw error;
      }
    }
    throw new Error(
      `"${label}" kept losing the race after ${MAX_TRIES} tries.`,
    );
  }

  /** The newest history entry, for counting stored writes. */
  async latestHistory(): Promise<Json | undefined> {
    const out = (await this.call("history", {
      action: "list",
      projectId: this.projectId,
      limit: 1,
    })) as { entries?: Json[] };
    return out.entries?.[0];
  }
}
