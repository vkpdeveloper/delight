// What the issues specs share: an MCP agent that can say which client it
// is (the shared helper always says it is the e2e client), the lint tool,
// and small builders for the layers and tokens the specs check.

import { expect, type Locator, type Page } from "@playwright/test";
import { newId, px, str, ToolError } from "../support/mcp";
import type { DelightServer } from "../support/server";

export { newId, px, str, ToolError };

const PROTOCOL = "2025-06-18";

/** The client name Codex sends, which marks its writes as Codex's. */
export const CODEX_CLIENT = "codex-mcp-client";

export type Json = Record<string, unknown>;

export interface Expect {
  generation: number;
  artboards?: Record<string, number>;
  document?: number;
  library?: number;
}

export interface WriteResult {
  actorId: string;
  generation: number;
  documentRevision: number;
  libraryRevision: number;
  artboards: Record<string, number>;
}

export interface Finding {
  id: string;
  rule: string;
  severity: string;
  status: string;
  message: string;
  artboardId?: string;
  nodeId?: string;
  revision: number;
  changeAuthor?: string;
  suggestions: { description: string; ops: Json[] }[];
}

export interface ProjectContext {
  project: {
    id: string;
    generation: number;
    documentRevision: number;
    libraryRevision: number;
  };
  pages: {
    page: { id: string; name: string };
    artboards: { id: string; name: string; revision: number }[];
  }[];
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

export class IssuesAgent {
  private session: string | null = null;
  private protocol = PROTOCOL;
  private nextId = 1;

  private constructor(
    private readonly server: DelightServer,
    private readonly token: string,
    readonly name: string,
    private readonly client: string,
  ) {}

  /**
   * Pairs an agent the way the pairing dialog does, then starts an MCP
   * session as `client`.
   */
  static async pair(
    server: DelightServer,
    name: string,
    client = "delight-e2e",
  ): Promise<IssuesAgent> {
    const reply = await fetch(`${server.baseUrl}/api/agents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name }),
    });
    if (reply.status !== 201) {
      throw new Error(`pairing failed: ${reply.status} ${await reply.text()}`);
    }
    const body = (await reply.json()) as { token: string };
    const agent = new IssuesAgent(server, body.token, name, client);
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

  private async connect(): Promise<void> {
    const reply = await this.post({
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: {
        protocolVersion: PROTOCOL,
        capabilities: {},
        clientInfo: { name: this.client, version: "1.0.0" },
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
    return (await this.call("context", {
      projectId,
      agent: {
        model: "e2e-agent",
        reasoningEffort: "low",
        displayName: this.name,
      },
    })) as unknown as ProjectContext;
  }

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

  /** The stored findings that match `filter`, read with `lint list`. */
  async findings(projectId: string, filter: Json = {}): Promise<Finding[]> {
    const out = (await this.call("lint", {
      action: "list",
      projectId,
      filter,
    })) as { issues: Finding[] };
    return out.issues;
  }

  /** Applies a finding's first suggested fix through `lint applyFix`. */
  async applyFix(
    projectId: string,
    issueId: string,
    expect: Expect,
  ): Promise<WriteResult> {
    const out = (await this.call("lint", {
      action: "applyFix",
      projectId,
      issueId,
      suggestion: 0,
      operationId: newId("op"),
      expect,
    })) as { result: WriteResult };
    return out.result;
  }
}

/** The current revision of one artboard. */
export async function artboardRevision(
  agent: IssuesAgent,
  projectId: string,
  artboardId: string,
): Promise<number> {
  const context = await agent.context(projectId);
  for (const outline of context.pages) {
    const found = outline.artboards.find((a) => a.id === artboardId);
    if (found) return found.revision;
  }
  throw new Error(`No artboard ${artboardId}.`);
}

/** The first artboard of the first page that has one. */
export function firstArtboard(context: ProjectContext): {
  pageId: string;
  artboardId: string;
  revision: number;
} {
  for (const outline of context.pages) {
    const artboard = outline.artboards[0];
    if (artboard) {
      return {
        pageId: outline.page.id,
        artboardId: artboard.id,
        revision: artboard.revision,
      };
    }
  }
  throw new Error("The seeded project has no artboard.");
}

/** The open finding on `nodeId`, once the runtime has recorded it. */
export async function openFinding(
  agent: IssuesAgent,
  projectId: string,
  nodeId: string,
  rule = "no-raw-colors",
): Promise<Finding> {
  let found: Finding | undefined;
  await expect
    .poll(
      async () => {
        const open = await agent.findings(projectId, { status: "open", rule });
        found = open.find((finding) => finding.nodeId === nodeId);
        return found !== undefined;
      },
      { message: `an open ${rule} finding on ${nodeId}` },
    )
    .toBe(true);
  if (!found) throw new Error("unreachable");
  return found;
}

/** Waits until no open finding of `rule` is left on `nodeId`. */
export async function noOpenFinding(
  agent: IssuesAgent,
  projectId: string,
  nodeId: string,
  rule = "no-raw-colors",
): Promise<void> {
  await expect
    .poll(
      async () => {
        const open = await agent.findings(projectId, { status: "open", rule });
        return open.filter((finding) => finding.nodeId === nodeId).length;
      },
      { message: `no open ${rule} finding left on ${nodeId}` },
    )
    .toBe(0);
}

/**
 * Ops that add a collection with one mode and one color token per entry
 * of `colors`, so a raw color in a spec matches exactly one token.
 */
export function colorTokens(colors: Record<string, string>): {
  ops: Json[];
  variables: Record<string, string>;
} {
  const collectionId = newId("col");
  const modeId = newId("mode");
  const variables: Record<string, string> = {};
  const ops: Json[] = [
    {
      op: "createCollection",
      id: collectionId,
      name: "Issue checks",
      modes: [{ id: modeId, name: "Default" }],
    },
  ];
  for (const [name, value] of Object.entries(colors)) {
    const id = newId("var");
    variables[name] = id;
    ops.push({
      op: "createVariable",
      id,
      collectionId,
      name,
      type: "color",
      tier: "semantic",
      values: { [modeId]: { kind: "color", value } },
    });
  }
  return { ops, variables };
}

/** An absolutely placed frame filled with a raw color. */
export function rawColorFrame(
  id: string,
  name: string,
  fill: string,
  x: number,
): Json {
  return {
    id,
    kind: "frame",
    name,
    props: {
      position: str("absolute"),
      x: px(x),
      y: px(40),
      width: px(160),
      height: px(96),
      fill: { kind: "color", value: fill },
    },
  };
}

/** Opens the issues panel from the keyboard. */
export async function openIssues(page: Page): Promise<Locator> {
  const panel = page.getByRole("region", { name: "Issues" });
  if (!(await panel.isVisible())) await page.keyboard.press("Alt+Digit0");
  await expect(panel).toBeVisible();
  return panel;
}

/** The row of one finding in the panel. */
export function issueRow(panel: Locator, issueId: string): Locator {
  return panel.locator(`[data-issue-id="${issueId}"]`);
}
