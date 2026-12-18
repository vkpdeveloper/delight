// A small MCP client over Streamable HTTP, like a coding agent.

const PROTOCOL_VERSION = "2025-06-18";

export type Identity = {
  clientName: string;
  clientVersion: string;
  model: string;
  reasoningEffort: string;
};

// biome-ignore lint/suspicious/noExplicitAny: tool outputs are plain JSON
export type Json = any;

/** A protocol error as a tool returns it. */
export type ToolError = {
  code: string;
  message: string;
  nextAction?: string;
  current?: Json;
  retryAfterMs?: number;
};

export type ToolResult =
  { ok: true; value: Json } | { ok: false; error: ToolError };

/** The request never got an answer: the server is gone or the socket broke. */
export class Unreachable extends Error {}

export class Mcp {
  private nextId = 1;

  private constructor(
    readonly url: string,
    private readonly token: string,
    private readonly session: string,
    private readonly protocol: string,
    readonly identity: Identity,
  ) {}

  static async connect(
    url: string,
    token: string,
    identity: Identity,
  ): Promise<Mcp> {
    const reply = await post(url, token, undefined, undefined, {
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: {
          name: identity.clientName,
          version: identity.clientVersion,
        },
      },
    });
    if (reply.status !== 200) {
      throw new Error(
        `initialize failed with ${reply.status}: ${await reply.text()}`,
      );
    }
    const session = reply.headers.get("mcp-session-id");
    if (!session) throw new Error("initialize returned no Mcp-Session-Id");
    const body = (await reply.json()) as Json;
    const protocol = body?.result?.protocolVersion ?? PROTOCOL_VERSION;
    const client = new Mcp(url, token, session, protocol, identity);
    const done = await post(url, token, session, protocol, {
      jsonrpc: "2.0",
      method: "notifications/initialized",
    });
    if (done.status !== 202 && done.status !== 200) {
      throw new Error(`notifications/initialized got ${done.status}`);
    }
    return client;
  }

  /** Calls a tool. Throws `Unreachable` when no answer came back. */
  async call(
    tool: string,
    args: Json,
    timeoutMs = 60_000,
  ): Promise<ToolResult> {
    const id = this.nextId++;
    const reply = await post(
      this.url,
      this.token,
      this.session,
      this.protocol,
      {
        jsonrpc: "2.0",
        id,
        method: "tools/call",
        params: { name: tool, arguments: args },
      },
      timeoutMs,
    );
    let text: string;
    try {
      text = await reply.text();
    } catch (error) {
      throw new Unreachable(`${tool}: the answer broke off (${String(error)})`);
    }
    if (reply.status === 429) {
      let error: ToolError = {
        code: "rate_limited",
        message: text,
        retryAfterMs: 500,
      };
      try {
        const parsed = JSON.parse(text);
        error = { retryAfterMs: 500, ...(parsed.error ?? parsed) };
      } catch {
        // Keep the plain text.
      }
      return { ok: false, error };
    }
    if (reply.status !== 200) {
      throw new Error(
        `${tool} failed with ${reply.status}: ${text.slice(0, 500)}`,
      );
    }
    let body: Json;
    try {
      body = JSON.parse(text);
    } catch {
      throw new Error(
        `${tool} answered with something that is not JSON: ${text.slice(0, 200)}`,
      );
    }
    if (body.error)
      throw new Error(`${tool} was refused: ${JSON.stringify(body.error)}`);
    const result = body.result ?? {};
    if (result.isError) {
      const text: string = result.content?.[0]?.text ?? "";
      let error: ToolError;
      try {
        const parsed = JSON.parse(text);
        error = parsed.error ?? parsed;
      } catch {
        error = { code: "internal", message: text };
      }
      return { ok: false, error };
    }
    return { ok: true, value: result.structuredContent };
  }

  /** `call`, but a tool error throws. */
  async must(tool: string, args: Json): Promise<Json> {
    const result = await this.call(tool, args);
    if (!result.ok) {
      throw new Error(
        `${tool} failed: ${result.error.code}: ${result.error.message}`,
      );
    }
    return result.value;
  }

  /** Declares the agent in `projectId` and returns the `context` output. */
  async declare(projectId: string): Promise<Json> {
    return this.must("context", {
      projectId,
      agent: {
        model: this.identity.model,
        reasoningEffort: this.identity.reasoningEffort,
      },
    });
  }

  async close(): Promise<void> {
    try {
      await fetch(`${this.url}/mcp`, {
        method: "DELETE",
        headers: {
          authorization: `Bearer ${this.token}`,
          "mcp-session-id": this.session,
          "mcp-protocol-version": this.protocol,
        },
        signal: AbortSignal.timeout(2000),
      });
    } catch {
      // The server may already be gone.
    }
  }
}

async function post(
  url: string,
  token: string,
  session: string | undefined,
  protocol: string | undefined,
  body: Json,
  timeoutMs = 60_000,
): Promise<Response> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${token}`,
    accept: "application/json, text/event-stream",
    "content-type": "application/json",
  };
  if (session) headers["mcp-session-id"] = session;
  if (protocol) headers["mcp-protocol-version"] = protocol;
  try {
    return await fetch(`${url}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (error) {
    throw new Unreachable(`no answer from ${url}/mcp: ${String(error)}`);
  }
}

export const AGENTS: Identity[] = [
  {
    clientName: "codex-mcp-client",
    clientVersion: "0.80.0",
    model: "gpt-6.3-astra",
    reasoningEffort: "low",
  },
  {
    clientName: "claude-code",
    clientVersion: "2.1.0",
    model: "claude-opus",
    reasoningEffort: "medium",
  },
  {
    clientName: "drill-agent",
    clientVersion: "1.0.0",
    model: "drill-model",
    reasoningEffort: "unknown",
  },
];

/** Every node of an artboard, read page by page with `read`. */
export async function readArtboard(
  mcp: Mcp,
  projectId: string,
  artboardId: string,
): Promise<{ revision: number; nodes: Json[] }> {
  const nodes: Json[] = [];
  let cursor: string | undefined;
  let revision = -1;
  for (let page = 0; page < 1000; page++) {
    const args: Json = { projectId, artboardId, format: "nodes", depth: 10 };
    if (cursor) args.cursor = cursor;
    const out = await mcp.must("read", args);
    revision = out.artboardRevision ?? revision;
    nodes.push(...(out.nodes ?? []));
    if (out.truncated) {
      throw new Error(
        `read of ${artboardId} was cut at depth 10; the drill expects shallow nodes`,
      );
    }
    cursor = out.nextCursor;
    if (!cursor) return { revision, nodes };
  }
  throw new Error(`read of ${artboardId} did not end after 1000 pages`);
}
