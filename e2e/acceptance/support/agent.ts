// An MCP agent for the acceptance specs. It connects as a named client
// (Codex, Claude Code or a plain test client), declares its model and
// reasoning effort, and can be paired with a token limited to some project
// files or some permissions, so access boundaries can be checked too.

import { randomBytes } from "node:crypto";

const PROTOCOL = "2025-06-18";

export type Json = Record<string, unknown>;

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

export function token(variableId: string): Json {
  return { kind: "token", variableId };
}

export function color(value: string): Json {
  return { kind: "color", value };
}

/** Who an agent says it is. */
export interface Identity {
  /** `clientInfo.name` sent in `initialize`. */
  client: string;
  clientVersion: string;
  model: string;
  reasoningEffort: string;
  /** Declared display name; left out, the runtime picks a two-word name. */
  displayName?: string;
  /** Declared client kind; left out, the runtime guesses it from `client`. */
  clientKind?: string;
}

/** Codex connects as `codex-mcp-client` and declares no client kind. */
export const CODEX: Identity = {
  client: "codex-mcp-client",
  clientVersion: "0.98.0",
  model: "gpt-6.3-astra",
  reasoningEffort: "high",
};

/** Claude Code connects as `claude-code`. */
export const CLAUDE_CODE: Identity = {
  client: "claude-code",
  clientVersion: "2.3.1",
  model: "claude-sonnet-4-5",
  reasoningEffort: "medium",
};

/** A plain test client with a readable name. */
export function tester(displayName: string): Identity {
  return {
    client: "delight-acceptance",
    clientVersion: "1.0.0",
    model: "acceptance-agent",
    reasoningEffort: "low",
    displayName,
  };
}

export class ToolError extends Error {
  constructor(
    readonly tool: string,
    readonly error: Json,
  ) {
    super(`${tool} failed: ${JSON.stringify(error)}`);
  }

  /** The protocol error inside the tool's answer. */
  get body(): { code?: string; message?: string; nextAction?: string } {
    const outer = this.error as {
      code?: string;
      message?: string;
      nextAction?: string;
      error?: { code?: string; message?: string; nextAction?: string };
    };
    return outer.error ?? outer;
  }

  get code(): string | undefined {
    return this.body.code;
  }
}

/** The error code of a failed call, whatever form the failure took. */
export function errorCode(error: unknown): string | undefined {
  if (error instanceof ToolError) return error.code;
  const text = error instanceof Error ? error.message : String(error);
  return /"code"\s*:\s*"([a-z_]+)"/.exec(text)?.[1];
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

export interface ActorRecord {
  id: string;
  kind: string;
  displayName: string;
  color: string;
  agent?: {
    clientKind: string;
    model: string;
    reasoningEffort: string;
    client?: { name: string; version?: string };
  };
}

export interface ProjectContext {
  project: {
    id: string;
    name?: string;
    generation: number;
    documentRevision: number;
    libraryRevision: number;
  };
  pages: {
    page: { id: string; name: string };
    artboards: {
      id: string;
      name: string;
      revision: number;
      width: number;
      pageId?: string;
    }[];
  }[];
  actor?: ActorRecord;
  collections?: { id: string; name: string; modes: { id: string; name: string }[] }[];
}

export interface Expect {
  generation: number;
  artboards?: Record<string, number>;
  document?: number;
  library?: number;
}

export interface CheckStatus {
  status: "passed" | "failed" | "pending" | "unavailable" | "skipped";
  reason?: string;
  issueCount?: number;
}

export interface WriteResult {
  actorId: string;
  generation: number;
  documentRevision: number;
  libraryRevision: number;
  artboards: Record<string, number>;
  created: { kind: string; id: string }[];
  checks?: { structure: CheckStatus; shadcn: CheckStatus; visual: CheckStatus };
  replayed?: boolean;
  link?: string;
}

export interface NodeRecord {
  id: string;
  artboardId?: string;
  parentId?: string;
  name: string;
  kind: string;
  props: Record<string, { kind: string; value?: unknown; variableId?: string }>;
  instance?: {
    componentId: string;
    variants: Record<string, string>;
    props: Record<string, unknown>;
  };
  lastEditedBy?: string;
}

/** What a write touches, so its expectations can be read fresh. */
export interface Scope {
  artboards?: string[];
  document?: boolean;
  library?: boolean;
}

export interface PairOptions {
  /** Project files the token may use; empty means all. */
  projects?: string[];
  /** What the token may do; left out, everything. */
  permissions?: string[];
}

export class McpAgent {
  private session: string | null = null;
  private protocol = PROTOCOL;
  private nextId = 1;
  /** The last `context` answer, per project. */
  readonly seen = new Map<string, ProjectContext>();

  private constructor(
    private readonly server: { baseUrl: string },
    private readonly token: string,
    readonly identity: Identity,
    readonly pairedAs: string,
    /** The paired credential's ID, for revoking it. */
    readonly agentId: string,
  ) {}

  /** Pairs a token the way the pairing dialog does, then connects. */
  static async pair(
    server: { baseUrl: string },
    identity: Identity,
    options: PairOptions = {},
  ): Promise<McpAgent> {
    const pairedAs = identity.displayName ?? identity.client;
    const reply = await fetch(`${server.baseUrl}/api/agents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: pairedAs, ...options }),
    });
    if (reply.status !== 201) {
      throw new Error(`pairing failed: ${reply.status} ${await reply.text()}`);
    }
    const body = (await reply.json()) as {
      token: string;
      agent?: { id?: string };
    };
    const agent = new McpAgent(
      server,
      body.token,
      identity,
      pairedAs,
      body.agent?.id ?? "",
    );
    await agent.connect();
    return agent;
  }

  /** The same token on another server (a copied file keeps no tokens). */
  get bearer(): string {
    return this.token;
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

  /** Starts a new MCP session, as a client does after a lost connection. */
  async connect(): Promise<void> {
    this.session = null;
    const reply = await this.post({
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: {
        protocolVersion: PROTOCOL,
        capabilities: {},
        clientInfo: {
          name: this.identity.client,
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

  /** Calls a tool and returns its structured result, or throws its error. */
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
    if (body.error) {
      throw new ToolError(tool, { error: body.error } as Json);
    }
    const result = body.result as {
      isError?: boolean;
      structuredContent?: Json;
      content?: { text?: string }[];
    };
    const content = result.content?.[0]?.text ?? "{}";
    if (result.isError) {
      let parsed: Json;
      try {
        parsed = JSON.parse(content) as Json;
      } catch {
        parsed = { error: { message: content } };
      }
      throw new ToolError(tool, parsed);
    }
    return result.structuredContent ?? (JSON.parse(content) as Json);
  }

  /** Declares the agent on a project and returns the project's outline. */
  async context(projectId: string): Promise<ProjectContext> {
    const agent: Json = {
      model: this.identity.model,
      reasoningEffort: this.identity.reasoningEffort,
    };
    if (this.identity.displayName) agent.displayName = this.identity.displayName;
    if (this.identity.clientKind) agent.clientKind = this.identity.clientKind;
    const out = (await this.call("context", {
      projectId,
      agent,
    })) as unknown as ProjectContext;
    this.seen.set(projectId, out);
    return out;
  }

  /** This agent's actor, as the runtime stamped it. */
  async actor(projectId: string): Promise<ActorRecord> {
    const out = await this.context(projectId);
    if (!out.actor) throw new Error("context returned no actor");
    return out.actor;
  }

  /** The expectations for a write to `scope`, read fresh from `context`. */
  async expect(projectId: string, scope: Scope): Promise<Expect> {
    const out = await this.context(projectId);
    const expect: Expect = { generation: out.project.generation };
    if (scope.artboards?.length) {
      expect.artboards = {};
      for (const id of scope.artboards) {
        expect.artboards[id] = revisionOf(out, id);
      }
    }
    if (scope.document) expect.document = out.project.documentRevision;
    if (scope.library) expect.library = out.project.libraryRevision;
    return expect;
  }

  /** One write batch with the expectations given. */
  async write(
    projectId: string,
    expect: Expect,
    ops: Json[],
    label: string,
    operationId = newId("op"),
  ): Promise<WriteResult> {
    return (await this.call("write", {
      projectId,
      operationId,
      expect,
      ops,
      label,
    })) as unknown as WriteResult;
  }

  /**
   * Reads the revisions `scope` names, then writes. When another writer got
   * there first, catches up and tries again, the way an agent that loses a
   * race does; any other refusal is thrown.
   */
  async commit(
    projectId: string,
    scope: Scope,
    ops: Json[],
    label: string,
  ): Promise<WriteResult> {
    for (let tries = 1; ; tries += 1) {
      const expect = await this.expect(projectId, scope);
      try {
        return await this.write(projectId, expect, ops, label);
      } catch (error) {
        const code = errorCode(error);
        const stale =
          code === "stale_revision" ||
          code === "stale_generation" ||
          code === "conflict";
        if (!stale || tries >= 10) throw error;
      }
    }
  }

  /** A document op (page or artboard) through `canvas`. */
  async canvas(
    projectId: string,
    ops: Json[],
    label: string,
    scope: Scope = { document: true },
  ): Promise<{ pages: ProjectContext["pages"]; result: WriteResult }> {
    const expect = await this.expect(projectId, scope);
    return (await this.call("canvas", {
      projectId,
      operationId: newId("op"),
      expect,
      ops,
      label,
    })) as unknown as { pages: ProjectContext["pages"]; result: WriteResult };
  }

  async readNodes(projectId: string, artboardId: string): Promise<NodeRecord[]> {
    const out = (await this.call("read", {
      projectId,
      artboardId,
      format: "nodes",
      depth: 64,
    })) as unknown as { nodes: NodeRecord[] };
    return out.nodes;
  }

  async node(
    projectId: string,
    artboardId: string,
    nodeId: string,
  ): Promise<NodeRecord | undefined> {
    const nodes = await this.readNodes(projectId, artboardId);
    return nodes.find((node) => node.id === nodeId);
  }

  async tokens(projectId: string): Promise<Library> {
    const out = (await this.call("tokens", {
      action: "list",
      projectId,
    })) as unknown as Library;
    let cursor = (out as { nextCursor?: string }).nextCursor;
    while (cursor) {
      const more = (await this.call("tokens", {
        action: "list",
        projectId,
        cursor,
      })) as unknown as Library & { nextCursor?: string };
      out.variables.push(...more.variables);
      cursor = more.nextCursor;
    }
    return out;
  }

  /** The alias chain of a variable in the given modes. */
  async resolve(
    projectId: string,
    variableId: string,
    modes: Record<string, string> = {},
  ): Promise<{ variableId: string; name: string; modeId: string; value: Json }[]> {
    const out = (await this.call("tokens", {
      action: "resolve",
      projectId,
      variableId,
      modes,
    })) as unknown as {
      chain: { variableId: string; name: string; modeId: string; value: Json }[];
    };
    return out.chain;
  }

  async component(projectId: string, componentId: string): Promise<Json> {
    const out = (await this.call("components", {
      action: "get",
      projectId,
      componentId,
    })) as { definition: Json };
    return out.definition;
  }

  async componentUsages(
    projectId: string,
    componentId: string,
  ): Promise<{ nodeId: string; artboardId: string; pageId: string }[]> {
    const out = (await this.call("components", {
      action: "usages",
      projectId,
      componentId,
    })) as { usages: { nodeId: string; artboardId: string; pageId: string }[] };
    return out.usages;
  }

  async saveCheckpoint(projectId: string, name: string): Promise<string> {
    const out = (await this.call("checkpoint", {
      action: "create",
      projectId,
      name,
      operationId: newId("op"),
    })) as { checkpoints?: { id: string; name: string }[] };
    const made = out.checkpoints?.find((c) => c.name === name);
    if (made) return made.id;
    const listed = await this.checkpoints(projectId);
    const found = listed.find((c) => c.name === name);
    if (!found) throw new Error(`checkpoint ${name} was not listed`);
    return found.id;
  }

  async checkpoints(projectId: string): Promise<Checkpoint[]> {
    const out = (await this.call("checkpoint", {
      action: "list",
      projectId,
    })) as { checkpoints: Checkpoint[] };
    return out.checkpoints;
  }

  /** Plans and performs a restore of a checkpoint. */
  async restore(projectId: string, checkpointId: string): Promise<WriteResult> {
    const planned = (await this.call("checkpoint", {
      action: "planRestore",
      projectId,
      checkpointId,
    })) as { restorePlan: { expectedGeneration: number } };
    const out = (await this.call("checkpoint", {
      action: "restore",
      projectId,
      checkpointId,
      expectedGeneration: planned.restorePlan.expectedGeneration,
      operationId: newId("op"),
    })) as { result: WriteResult };
    return out.result;
  }

  async compare(
    projectId: string,
    from: Json,
    to: Json,
  ): Promise<{
    artboards: { artboardId: string; name: string; change: string }[];
    components: string[];
    variables: string[];
  }> {
    const out = (await this.call("checkpoint", {
      action: "compare",
      projectId,
      from,
      to,
    })) as {
      comparison: {
        artboards: { artboardId: string; name: string; change: string }[];
        components: string[];
        variables: string[];
      };
    };
    return out.comparison;
  }

  async history(projectId: string, args: Json = {}): Promise<HistoryEntry[]> {
    const out = (await this.call("history", {
      action: "list",
      projectId,
      limit: 200,
      ...args,
    })) as { entries: HistoryEntry[] };
    return out.entries;
  }

  async exportProject(args: Json): Promise<ExportOutput> {
    return (await this.call("export", args)) as unknown as ExportOutput;
  }

  async lint(args: Json): Promise<Json> {
    return this.call("lint", args);
  }
}

export interface Library {
  collections: {
    id: string;
    name: string;
    defaultModeId: string;
    modes: { id: string; name: string }[];
  }[];
  variables: {
    id: string;
    collectionId: string;
    name: string;
    type: string;
    tier: string;
    cssName: string;
    values: Record<string, Json>;
  }[];
}

export interface Checkpoint {
  id: string;
  name: string;
  author: ActorRecord;
  automatic: boolean;
  generation: number;
  bytes: number;
}

export interface HistoryEntry {
  sequence: number;
  operationId: string;
  actor: ActorRecord;
  label?: string;
  [key: string]: unknown;
}

export interface ExportOutput {
  checkpointId?: string;
  files: {
    path: string;
    bytes: number;
    sha256: string;
    url?: string;
    contents?: string;
  }[];
  manifest: {
    dependencies: string[];
    components: string[];
    missingFonts: string[];
    unverified: string[];
    lossy: string[];
    nodeRefs: {
      nodeId: string;
      name: string;
      kind: string;
      file: string;
      line: number;
      column: number;
      element: string;
    }[];
  };
  openIssues: { id: string; rule: string; nodeId?: string; artboardId?: string }[];
}

export function revisionOf(context: ProjectContext, artboardId: string): number {
  for (const outline of context.pages) {
    const found = outline.artboards.find((a) => a.id === artboardId);
    if (found) return found.revision;
  }
  throw new Error(`No artboard ${artboardId} in the outline.`);
}

export function pageOf(context: ProjectContext, artboardId: string): string {
  for (const outline of context.pages) {
    if (outline.artboards.some((a) => a.id === artboardId)) {
      return outline.page.id;
    }
  }
  throw new Error(`No artboard ${artboardId} in the outline.`);
}

/** A variable by its name, such as `primary` or `radius`. */
export function variableNamed(library: Library, name: string) {
  const found = library.variables.find((v) => v.name === name);
  if (!found) throw new Error(`No token named ${name}.`);
  return found;
}

/** A collection by its name, with its modes by name. */
export function collectionNamed(library: Library, name: string) {
  const found = library.collections.find((c) => c.name === name);
  if (!found) throw new Error(`No collection named ${name}.`);
  const mode = (modeName: string): string => {
    const hit = found.modes.find((m) => m.name === modeName);
    if (!hit) throw new Error(`${name} has no mode ${modeName}.`);
    return hit.id;
  };
  return { ...found, mode };
}

/** Text of every exported file that came with its contents. */
export function exportedText(out: ExportOutput): string {
  return out.files.map((file) => file.contents ?? "").join("\n");
}
