// An MCP agent for these specs that connects as a named client (Codex,
// Claude Code) and declares its own model and reasoning effort, so the
// editor shows it the way it shows that client's real agents.

import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { join } from "node:path";
import { editorPath } from "../../support/editor";
import type { DelightServer } from "../../support/server";

const PROTOCOL = "2025-06-18";

/** How often a write that lost the race to another agent is tried. */
const MAX_WRITE_TRIES = 10;

function isStale(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  return /stale_revision|stale_generation|conflict/.test(text);
}

export type Json = Record<string, unknown>;

/** The seeded Atom project and its Billing artboard (from `seed_atom`). */
export const ATOM = {
  project: "prj_atom0000001",
  page: "pg_screens0001",
  billing: "ab_billing0001",
  billingMain: "n_billingmain1",
} as const;

/** The editor opened on Billing. */
export const BILLING_PATH = editorPath(ATOM.project, {
  pageId: ATOM.page,
  artboardId: ATOM.billing,
});

export interface ClientIdentity {
  /** `clientInfo.name` sent in `initialize`. */
  clientName: string;
  clientVersion: string;
  model: string;
  /** The model as the editor shows it. */
  modelName: string;
  reasoningEffort: string;
}

export const CODEX: ClientIdentity = {
  clientName: "codex-mcp-client",
  clientVersion: "0.98.0",
  model: "gpt-6.3-astra",
  modelName: "GPT-6.3 Astra",
  reasoningEffort: "high",
};

export const CLAUDE_CODE: ClientIdentity = {
  clientName: "claude-code",
  clientVersion: "2.3.1",
  model: "claude-sonnet-4-5",
  modelName: "Claude Sonnet 4.5",
  reasoningEffort: "medium",
};

/** A fresh ID with the protocol's prefix, such as `n_` for a node. */
export function newId(prefix: string): string {
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
  let out = "";
  for (const byte of randomBytes(16)) out += alphabet[byte % alphabet.length];
  return `${prefix}_${out}`;
}

export function str(value: string): Json {
  return { kind: "string", value };
}

export function px(value: number): Json {
  return { kind: "number", value, unit: "px" };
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

export interface WriteResult {
  actorId?: string;
  generation: number;
  artboards: Record<string, number>;
  created: { kind: string; id: string }[];
}

interface ContextOutput {
  project: { id: string; generation: number };
  pages: { artboards: { id: string; revision: number }[] }[];
}

export class WorkingAgent {
  private session: string | null = null;
  private protocol = PROTOCOL;
  private nextId = 1;
  private generation = 0;
  private readonly revisions = new Map<string, number>();

  private constructor(
    private readonly server: DelightServer,
    private readonly token: string,
    readonly identity: ClientIdentity,
  ) {}

  /** Pairs, connects as `identity`'s client and declares its model. */
  static async join(
    server: DelightServer,
    identity: ClientIdentity,
  ): Promise<WorkingAgent> {
    const reply = await fetch(`${server.baseUrl}/api/agents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: identity.clientName }),
    });
    if (reply.status !== 201) {
      throw new Error(`pairing failed: ${reply.status} ${await reply.text()}`);
    }
    const { token } = (await reply.json()) as { token: string };
    const agent = new WorkingAgent(server, token, identity);
    await agent.connect();
    await agent.declare();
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
    return fetch(`${this.server.baseUrl}/mcp`, {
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
        clientInfo: {
          name: this.identity.clientName,
          version: this.identity.clientVersion,
        },
      },
    });
    const text = await reply.text();
    if (!reply.ok) {
      throw new Error(`initialize failed: ${reply.status} ${text}`);
    }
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
    if (result.isError) throw new Error(`${tool}: ${content}`);
    return result.structuredContent ?? (JSON.parse(content) as Json);
  }

  private async declare(): Promise<void> {
    const out = (await this.call("context", {
      projectId: ATOM.project,
      agent: {
        model: this.identity.model,
        reasoningEffort: this.identity.reasoningEffort,
      },
    })) as unknown as ContextOutput;
    this.generation = out.project.generation;
    for (const page of out.pages) {
      for (const artboard of page.artboards) {
        this.revisions.set(artboard.id, artboard.revision);
      }
    }
  }

  /** One write to an artboard, expecting the revision this agent last saw. */
  async write(
    artboardId: string,
    ops: Json[],
    label: string,
  ): Promise<WriteResult> {
    const attempt = async () =>
      (await this.call("write", {
        projectId: ATOM.project,
        operationId: newId("op"),
        expect: {
          generation: this.generation,
          artboards: { [artboardId]: this.revisions.get(artboardId) ?? 0 },
        },
        ops,
        label,
      })) as unknown as WriteResult;
    let result: WriteResult | undefined;
    for (let tries = 1; result === undefined; tries += 1) {
      try {
        result = await attempt();
      } catch (error) {
        // Another agent wrote first: catch up and try again, the way an
        // agent that loses the race does.
        if (tries >= MAX_WRITE_TRIES || !isStale(error)) throw error;
        await this.declare();
      }
    }
    this.generation = result.generation;
    const revision = result.artboards[artboardId];
    if (revision !== undefined) this.revisions.set(artboardId, revision);
    return result;
  }

  /** Adds an absolutely placed text layer to an artboard. */
  addText(
    artboardId: string,
    id: string,
    content: string,
    at: { x: number; y: number; fontSize?: number } = { x: 24, y: 24 },
  ): Promise<WriteResult> {
    return this.write(
      artboardId,
      [
        {
          op: "insertNodes",
          parent: { artboardId },
          position: { kind: "end" },
          nodes: [
            {
              id,
              kind: "text",
              name: "Note",
              props: {
                position: str("absolute"),
                x: px(at.x),
                y: px(at.y),
                content: str(content),
                fontSize: px(at.fontSize ?? 16),
              },
            },
          ],
        },
      ],
      "Add a note",
    );
  }

  /** Changes a text layer's words. */
  setText(
    artboardId: string,
    id: string,
    content: string,
  ): Promise<WriteResult> {
    return this.write(
      artboardId,
      [
        {
          op: "patchNode",
          nodeId: id,
          set: { content: str(content) },
          unset: [],
        },
      ],
      "Reword the note",
    );
  }

  /** Moves an absolutely placed layer. */
  moveTo(
    artboardId: string,
    id: string,
    x: number,
    y: number,
  ): Promise<WriteResult> {
    return this.write(
      artboardId,
      [
        {
          op: "patchNode",
          nodeId: id,
          set: { x: px(x), y: px(y) },
          unset: [],
        },
      ],
      "Move the note",
    );
  }
}

/**
 * Runs `agent-sim` with a script from this folder against the server.
 * Build it first with `cargo build --release -p delight-agent-sim`, or set
 * `DELIGHT_AGENT_SIM` to another binary.
 */
export function runAgentSim(
  server: DelightServer,
  script: string,
): { process: ChildProcess; done: Promise<string> } {
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: a test override, not a turbo task
  const override = process.env.DELIGHT_AGENT_SIM;
  const binary =
    override ?? join(process.cwd(), "target", "release", "delight-agent-sim");
  const child = spawn(
    binary,
    [
      join(process.cwd(), "e2e", "agents-at-work", script),
      "--url",
      server.baseUrl,
    ],
    { stdio: ["ignore", "pipe", "pipe"] },
  );
  const output: string[] = [];
  child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
  child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
  const done = new Promise<string>((resolve, reject) => {
    child.once("error", reject);
    child.once("exit", (code, signal) => {
      const text = output.join("");
      // Stopped by the spec once it has what it needs.
      if (code === 0 || signal !== null) resolve(text);
      else reject(new Error(`agent-sim exited with ${code}:\n${text}`));
    });
  });
  return { process: child, done };
}
