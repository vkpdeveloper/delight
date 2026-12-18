// An agent for the specs: paired with the runtime, talking MCP over HTTP,
// so its writes arrive in the editor the way a real agent's do.

import { randomBytes } from "node:crypto";
import type { DelightServer } from "./server";

const PROTOCOL = "2025-06-18";

/** A fresh ID with the protocol's prefix, such as `n_` for a node. */
export function newId(prefix: string): string {
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  const bytes = randomBytes(16);
  let out = "";
  for (const byte of bytes) out += alphabet[byte % alphabet.length];
  return `${prefix}_${out}`;
}

export type Json = Record<string, unknown>;

export class ToolError extends Error {
  constructor(
    readonly tool: string,
    readonly error: Json,
  ) {
    super(`${tool} failed: ${JSON.stringify(error)}`);
  }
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

export class Agent {
  private session: string | null = null;
  private protocol = PROTOCOL;
  private nextId = 1;

  private constructor(
    private readonly server: DelightServer,
    private readonly token: string,
    readonly name: string,
  ) {}

  /** Pairs a new agent the way the editor's pairing dialog does. */
  static async pair(server: DelightServer, name: string): Promise<Agent> {
    const reply = await fetch(`${server.baseUrl}/api/agents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (reply.status !== 201) {
      throw new Error(`pairing failed: ${reply.status} ${await reply.text()}`);
    }
    const body = (await reply.json()) as { token: string };
    const agent = new Agent(server, body.token, name);
    await agent.connect();
    return agent;
  }

  private async post(body: Json): Promise<Response> {
    const headers: Record<string, string> = {
      Authorization: `Bearer ${this.token}`,
      Accept: "application/json, text/event-stream",
      "Content-Type": "application/json",
    };
    if (this.session) {
      headers["Mcp-Session-Id"] = this.session;
      headers["MCP-Protocol-Version"] = this.protocol;
    }
    return fetch(`${this.server.baseUrl}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  }

  /** Starts an MCP session. Call again after the server restarts. */
  async connect(): Promise<void> {
    this.session = null;
    const reply = await this.post({
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: {
        protocolVersion: PROTOCOL,
        capabilities: {},
        clientInfo: { name: "delight-e2e", version: "1.0.0" },
      },
    });
    const text = await reply.text();
    if (!reply.ok)
      throw new Error(`initialize failed: ${reply.status} ${text}`);
    this.session = reply.headers.get("mcp-session-id");
    const body = parseBody(text, reply.headers.get("content-type"));
    const result = body.result as { protocolVersion?: string } | undefined;
    this.protocol = result?.protocolVersion ?? PROTOCOL;
    await this.post({ jsonrpc: "2.0", method: "notifications/initialized" });
  }

  /** Calls a tool and returns its structured result, or throws its error. */
  async call(tool: string, args: Json): Promise<Json> {
    const id = this.nextId++;
    const reply = await this.post({
      jsonrpc: "2.0",
      id,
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
    if (result.isError) throw new ToolError(tool, JSON.parse(content) as Json);
    return result.structuredContent ?? (JSON.parse(content) as Json);
  }

  async firstProjectId(): Promise<string> {
    const out = (await this.call("project", { action: "list" })) as {
      projects: { project: { id: string }; missing?: boolean }[];
    };
    const found = out.projects.find((p) => !p.missing);
    if (!found) throw new Error("The seeded folder has no project.");
    return found.project.id;
  }

  /** Declares the agent; returns the project's pages and artboards. */
  async context(projectId: string): Promise<ProjectContext> {
    const out = (await this.call("context", {
      projectId,
      agent: {
        model: "e2e-agent",
        reasoningEffort: "low",
        displayName: this.name,
      },
    })) as unknown as ProjectContext;
    return out;
  }

  /** One write batch. Returns the runtime's write result. */
  async write(
    projectId: string,
    expect: Expect,
    ops: Json[],
    label: string,
  ): Promise<WriteResult> {
    return (await this.call("write", {
      projectId,
      operationId: newId("op"),
      expect,
      ops,
      label,
    })) as unknown as WriteResult;
  }

  async readNodes(
    projectId: string,
    artboardId: string,
  ): Promise<{ nodes: NodeRecord[]; artboardRevision?: number }> {
    return (await this.call("read", {
      projectId,
      artboardId,
      format: "nodes",
      depth: 64,
    })) as unknown as { nodes: NodeRecord[]; artboardRevision?: number };
  }
}

export interface ProjectContext {
  project: { id: string; generation: number; documentRevision: number };
  pages: {
    page: { id: string; name: string };
    artboards: { id: string; name: string; revision: number; width: number }[];
  }[];
}

export interface Expect {
  generation: number;
  artboards?: Record<string, number>;
  document?: number;
  library?: number;
}

export interface WriteResult {
  generation: number;
  documentRevision: number;
  artboards: Record<string, number>;
  created: { kind: string; id: string }[];
}

export interface NodeRecord {
  id: string;
  parentId?: string;
  name: string;
  kind: string;
  props: Record<string, { kind: string; value?: unknown }>;
}

/** A design-system string value. */
export function str(value: string): Json {
  return { kind: "string", value };
}

/** A pixel length. */
export function px(value: number): Json {
  return { kind: "number", value, unit: "px" };
}
