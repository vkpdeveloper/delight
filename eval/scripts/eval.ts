// The agent evaluation's helper: writes a run's env file, reads the agent's
// Codex transcript, lists the Buttons a person could select, and collects
// and scores a finished run against the rubric in eval/rubric.md.
//
//   bun eval/scripts/eval.ts prepare <path> <baseUrl>
//   bun eval/scripts/eval.ts session-id <transcript.jsonl>
//   bun eval/scripts/eval.ts last-message <transcript.jsonl>
//   bun eval/scripts/eval.ts buttons <path>
//   bun eval/scripts/eval.ts collect <path>
//
// It only reads the project: the collector pairs its own read-only token and
// never declares itself as an agent, so nothing it does shows in history.

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";

type Json = Record<string, unknown>;

const ROOT = resolve(import.meta.dir, "..", "..");
const PROTOCOL = "2025-06-18";
const TWO_WORDS = /^\p{Lu}\p{Ll}{1,11} \p{Lu}\p{Ll}{1,11}$/u;

function runDir(path: string): string {
  if (path !== "existing" && path !== "empty") {
    throw new Error(`Unknown path "${path}". Use existing or empty.`);
  }
  return join(ROOT, "eval", ".run", path);
}

function readJson<T>(file: string): T {
  return JSON.parse(readFileSync(file, "utf8")) as T;
}

function env(path: string): RunEnv {
  return readJson<RunEnv>(join(runDir(path), "env.json"));
}

interface RunEnv {
  path: string;
  url: string;
  projectId: string;
  pageId: string;
  artboardId?: string;
  link: string;
  fileName: string;
  agentId: string;
}

// ---- prepare ----

function prepare(path: string, url: string): void {
  const dir = runDir(path);
  const seed = readJson<Json>(join(dir, "seed.json"));
  const pair = readJson<{ token: string; agent: { id: string } }>(
    join(dir, "pair.json"),
  );
  const run: RunEnv = {
    path,
    url,
    projectId: String(seed.projectId),
    pageId: String(seed.pageId),
    artboardId: seed.artboardId ? String(seed.artboardId) : undefined,
    link: `${url}${seed.link}`,
    fileName: String(seed.fileName),
    agentId: pair.agent.id,
  };
  writeFileSync(join(dir, "env.json"), `${JSON.stringify(run, null, 2)}\n`);
  const lines = [
    `export EVAL_PATH=${path}`,
    `export EVAL_URL=${url}`,
    `export EVAL_PROJECT=${run.projectId}`,
    `export EVAL_PAGE=${run.pageId}`,
    `export EVAL_LINK='${run.link}'`,
    `export DELIGHT_AGENT_TOKEN=${pair.token}`,
  ];
  writeFileSync(join(dir, "env.sh"), `${lines.join("\n")}\n`);
}

// ---- Codex transcripts ----

interface Event {
  type?: string;
  thread_id?: string;
  session_id?: string;
  item?: Json;
  usage?: Json;
  error?: unknown;
}

function events(file: string): Event[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim().startsWith("{"))
    .map((line) => {
      try {
        return JSON.parse(line) as Event;
      } catch {
        return {};
      }
    });
}

function sessionId(file: string): string {
  for (const event of events(file)) {
    const id = event.thread_id ?? event.session_id;
    if (id) return id;
  }
  throw new Error(`No session ID in ${file}.`);
}

function itemType(item: Json): string {
  return String(item.type ?? item.item_type ?? "");
}

function agentMessages(file: string): string[] {
  return events(file)
    .filter((e) => e.type === "item.completed" && e.item)
    .map((e) => e.item as Json)
    .filter((item) => itemType(item) === "agent_message")
    .map((item) => String(item.text ?? ""));
}

/** A tool call's result as JSON, from whichever shape Codex logged. */
function toolResult(item: Json): Json | undefined {
  const result = item.result as Json | undefined;
  if (!result) return undefined;
  const structured = (result.structured_content ??
    result.structuredContent) as Json | undefined;
  if (structured && typeof structured === "object") return structured;
  const content = result.content as { text?: string }[] | undefined;
  const text = content?.[0]?.text;
  if (!text) return undefined;
  try {
    return JSON.parse(text) as Json;
  } catch {
    return undefined;
  }
}

interface ToolCall {
  turn: string;
  server: string;
  tool: string;
  action?: string;
  ok: boolean;
  error?: string;
  checks?: Json;
  artboards?: Record<string, number>;
}

interface TurnStats {
  name: string;
  kind: string;
  seconds: number;
  exit: number;
  toolCalls: number;
  failedToolCalls: number;
  commands: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  lastMessage: string;
}

function turnLog(dir: string): { name: string; kind: string; seconds: number; exit: number }[] {
  const file = join(dir, "turns.tsv");
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim() !== "")
    .map((line) => {
      const [name = "", kind = "", , seconds = "0", exit = "0"] =
        line.split("\t");
      return { name, kind, seconds: Number(seconds), exit: Number(exit) };
    });
}

function transcript(dir: string): { turns: TurnStats[]; calls: ToolCall[] } {
  const turns: TurnStats[] = [];
  const calls: ToolCall[] = [];
  for (const logged of turnLog(dir)) {
    const all = events(join(dir, `${logged.name}.jsonl`));
    const stats: TurnStats = {
      ...logged,
      toolCalls: 0,
      failedToolCalls: 0,
      commands: 0,
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0,
      lastMessage: "",
    };
    for (const event of all) {
      if (event.type === "turn.completed" && event.usage) {
        stats.inputTokens += Number(event.usage.input_tokens ?? 0);
        stats.cachedInputTokens += Number(event.usage.cached_input_tokens ?? 0);
        stats.outputTokens += Number(event.usage.output_tokens ?? 0);
      }
      if (event.type !== "item.completed" || !event.item) continue;
      const item = event.item;
      const type = itemType(item);
      if (type === "agent_message") stats.lastMessage = String(item.text ?? "");
      if (type === "command_execution") stats.commands += 1;
      if (type !== "mcp_tool_call") continue;
      const args = (item.arguments ?? {}) as Json;
      const failed =
        item.status === "failed" ||
        Boolean(item.error) ||
        Boolean((item.result as Json | undefined)?.is_error) ||
        Boolean((item.result as Json | undefined)?.isError);
      const result = toolResult(item);
      const nested = (result?.result ?? result) as Json | undefined;
      const call: ToolCall = {
        turn: logged.name,
        server: String(item.server ?? ""),
        tool: String(item.tool ?? item.name ?? ""),
        action: typeof args.action === "string" ? args.action : undefined,
        ok: !failed,
      };
      if (failed) {
        const err = (result?.error ?? item.error) as Json | string | undefined;
        call.error =
          typeof err === "string"
            ? err
            : String((err as Json | undefined)?.code ?? "error");
      }
      if (nested && typeof nested === "object" && nested.checks) {
        call.checks = nested.checks as Json;
        call.artboards = nested.artboards as Record<string, number>;
      }
      stats.toolCalls += 1;
      if (failed) stats.failedToolCalls += 1;
      calls.push(call);
    }
    turns.push(stats);
  }
  return { turns, calls };
}

// ---- MCP, read-only ----

class Reader {
  private session: string | null = null;
  private protocol = PROTOCOL;
  private next = 1;

  private constructor(
    private readonly url: string,
    private readonly token: string,
  ) {}

  static async pair(url: string): Promise<Reader> {
    const reply = await fetch(`${url}/api/agents`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Eval collector",
        permissions: ["read", "subscribe", "inspect"],
      }),
    });
    if (reply.status !== 201) {
      throw new Error(`pairing failed: ${reply.status} ${await reply.text()}`);
    }
    const { token } = (await reply.json()) as { token: string };
    const reader = new Reader(url, token);
    await reader.connect();
    return reader;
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
    return fetch(`${this.url}/mcp`, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
    });
  }

  private static parse(text: string): Json {
    const trimmed = text.trim();
    if (trimmed.startsWith("{")) return JSON.parse(trimmed) as Json;
    const data = trimmed
      .split("\n")
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trim())
      .at(-1);
    return data ? (JSON.parse(data) as Json) : {};
  }

  private async connect(): Promise<void> {
    const reply = await this.post({
      jsonrpc: "2.0",
      id: 0,
      method: "initialize",
      params: {
        protocolVersion: PROTOCOL,
        capabilities: {},
        clientInfo: { name: "delight-eval-collector", version: "1.0.0" },
      },
    });
    const text = await reply.text();
    if (!reply.ok) throw new Error(`initialize: ${reply.status} ${text}`);
    this.session = reply.headers.get("mcp-session-id");
    const result = Reader.parse(text).result as Json | undefined;
    this.protocol = String(result?.protocolVersion ?? PROTOCOL);
    await this.post({ jsonrpc: "2.0", method: "notifications/initialized" });
  }

  async call(tool: string, args: Json): Promise<Json> {
    const reply = await this.post({
      jsonrpc: "2.0",
      id: this.next++,
      method: "tools/call",
      params: { name: tool, arguments: args },
    });
    const text = await reply.text();
    if (!reply.ok) throw new Error(`${tool}: HTTP ${reply.status} ${text}`);
    const body = Reader.parse(text);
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

  /** Every page of a paged tool call, with `key` concatenated. */
  async all<T>(tool: string, args: Json, key: string): Promise<T[]> {
    const items: T[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 100; page += 1) {
      const out = await this.call(tool, cursor ? { ...args, cursor } : args);
      items.push(...((out[key] as T[] | undefined) ?? []));
      cursor = out.nextCursor as string | undefined;
      if (!cursor) break;
    }
    return items;
  }
}

// ---- Project shapes ----

interface Actor {
  id: string;
  kind: string;
  displayName: string;
  color: string;
  agent?: {
    sessionId: string;
    client: { name: string; version: string };
    clientKind: string;
    model: string;
    reasoningEffort: string;
  };
}

interface Artboard {
  id: string;
  name: string;
  width: number;
  height: number;
  revision: number;
  modes: Record<string, string>;
}

interface PageOutline {
  page: { id: string; name: string };
  artboards: Artboard[];
}

interface NodeRecord {
  id: string;
  artboardId: string;
  parentId?: string;
  kind: string;
  name: string;
  props: Record<string, { kind: string; value?: unknown }>;
  instance?: {
    componentId: string;
    variants: Record<string, string>;
    props: Record<string, unknown>;
  };
  lastEditedBy?: string;
}

interface Entry {
  sequence: number;
  operationId: string;
  actor: Actor;
  label?: string;
  at: string;
  artboards: Record<string, number>;
}

interface Checkpoint {
  id: string;
  name: string;
  author: Actor;
  createdAt: string;
  automatic: boolean;
}

interface Issue {
  id: string;
  source: string;
  rule: string;
  severity: string;
  status: string;
  message: string;
  artboardId?: string;
  nodeId?: string;
  revision: number;
  changeAuthor?: string;
}

interface Component {
  id: string;
  name: string;
  instanceCount: number;
}

interface Collection {
  id: string;
  name: string;
  modes: { id: string; name: string }[];
  defaultModeId: string;
}

interface RenderRecord {
  artboardId: string;
  revision: number;
  width: number;
  modes: Record<string, string>;
  result: { status: string; reason?: string };
  renderedAt: string;
}

async function outline(reader: Reader, projectId: string): Promise<PageOutline[]> {
  const out = await reader.call("canvas", { projectId });
  return (out.pages as PageOutline[]) ?? [];
}

// `read` returns at most READ_DEPTH levels at a time, so layers deeper than
// that are read again from the deepest layer that still has children.
const READ_DEPTH = 10;

interface OutlineRecord {
  id: string;
  depth: number;
  childCount: number;
}

async function nodes(
  reader: Reader,
  projectId: string,
  artboardId: string,
): Promise<NodeRecord[]> {
  const seen = new Map<string, NodeRecord>();
  const queue: (string | undefined)[] = [undefined];
  while (queue.length > 0) {
    const nodeId = queue.shift();
    const scope = { projectId, artboardId, depth: READ_DEPTH, ...(nodeId ? { nodeId } : {}) };
    for (const node of await reader.all<NodeRecord>(
      "read",
      { ...scope, format: "nodes" },
      "nodes",
    )) {
      if (!seen.has(node.id)) seen.set(node.id, node);
    }
    for (const entry of await reader.all<OutlineRecord>(
      "read",
      { ...scope, format: "outline" },
      "outline",
    )) {
      if (entry.depth >= READ_DEPTH && entry.childCount > 0) queue.push(entry.id);
    }
  }
  return [...seen.values()];
}

function label(node: NodeRecord): string {
  const value = node.instance?.props?.label;
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && "value" in value) {
    return String((value as { value: unknown }).value);
  }
  return node.name;
}

function editorLink(run: RunEnv, artboardId?: string, nodeId?: string): string {
  const query = [`page=${run.pageId}`];
  if (artboardId) query.push(`artboard=${artboardId}`);
  if (nodeId) query.push(`node=${nodeId}`);
  return `${run.url}/p/${run.projectId}?${query.join("&")}`;
}

// ---- buttons ----

async function buttons(path: string): Promise<void> {
  const run = env(path);
  const reader = await Reader.pair(run.url);
  const components = await reader.all<Component>(
    "components",
    { action: "list", projectId: run.projectId },
    "components",
  );
  const buttonIds = new Set(
    components.filter((c) => /button/i.test(c.name)).map((c) => c.id),
  );
  for (const page of await outline(reader, run.projectId)) {
    for (const artboard of page.artboards) {
      if (!/billing/i.test(artboard.name)) continue;
      console.log(`\n${page.page.name} / ${artboard.name} (${artboard.id})`);
      for (const node of await nodes(reader, run.projectId, artboard.id)) {
        if (!node.instance || !buttonIds.has(node.instance.componentId)) continue;
        const variant = node.instance.variants.variant ?? "default";
        console.log(
          `  ${label(node)}  [${variant}]  ${editorLink(run, artboard.id, node.id)}`,
        );
      }
    }
  }
}

// ---- collect and score ----

function modeNames(collections: Collection[], modes: Record<string, string>): string[] {
  return collections.map((collection) => {
    const id = modes[collection.id] ?? collection.defaultModeId;
    const mode = collection.modes.find((m) => m.id === id);
    return `${collection.name}: ${mode?.name ?? id}`;
  });
}

function pass(ok: boolean | undefined): string {
  if (ok === undefined) return "not measured";
  return ok ? "pass" : "fail";
}

async function collect(path: string): Promise<void> {
  const dir = runDir(path);
  const run = env(path);
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: set by whoever runs the evaluation, not a turbo task
  const date = process.env.EVAL_DATE ?? new Date().toISOString().slice(0, 10);
  const out = join(ROOT, "eval", "results", date, path);
  mkdirSync(join(out, "artboards"), { recursive: true });
  const reader = await Reader.pair(run.url);
  const projectId = run.projectId;

  const history = await reader.all<Entry>(
    "history",
    { action: "list", projectId, limit: 200 },
    "entries",
  );
  const checkpoints = await reader.all<Checkpoint>(
    "checkpoint",
    { action: "list", projectId },
    "checkpoints",
  );
  const issues = await reader.all<Issue>(
    "lint",
    { action: "list", projectId, filter: {} },
    "issues",
  );
  const components = await reader.all<Component>(
    "components",
    { action: "list", projectId },
    "components",
  );
  const tokens = await reader.call("tokens", { action: "list", projectId });
  const collections = (tokens.collections as Collection[]) ?? [];
  const variables = (tokens.variables as { id: string; name: string }[]) ?? [];
  const pages = await outline(reader, projectId);

  // Who worked: every agent in the log, as it was when it wrote.
  const agentActors = new Map<string, Actor>();
  for (const entry of history) {
    if (entry.actor.kind === "agent") agentActors.set(entry.actor.id, entry.actor);
  }
  for (const checkpoint of checkpoints) {
    if (checkpoint.author.kind === "agent") {
      agentActors.set(checkpoint.author.id, checkpoint.author);
    }
  }
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: set by whoever runs the evaluation, not a turbo task
  const model = process.env.EVAL_MODEL ?? "gpt-6.3-astra";
  // biome-ignore lint/suspicious/noUndeclaredEnvVars: set by whoever runs the evaluation, not a turbo task
  const effort = process.env.EVAL_EFFORT ?? "high";
  const agents = [...agentActors.values()].map((actor) => ({
    id: actor.id,
    displayName: actor.displayName,
    twoWordName: TWO_WORDS.test(actor.displayName),
    color: actor.color,
    client: actor.agent?.client,
    clientKind: actor.agent?.clientKind,
    model: actor.agent?.model,
    reasoningEffort: actor.agent?.reasoningEffort,
  }));
  const attributionOk =
    agents.length > 0 &&
    agents.every(
      (a) =>
        a.twoWordName &&
        a.clientKind === "codex" &&
        a.model === model &&
        a.reasoningEffort === effort,
    );
  const agentIds = new Set(agents.map((a) => a.id));
  const agentEntries = history.filter((e) => agentIds.has(e.actor.id));
  const otherEntries = history.filter(
    (e) => !agentIds.has(e.actor.id) && e.actor.kind !== "system",
  );

  // The artboards the agent touched, read in full.
  const touched = new Set(agentEntries.flatMap((e) => Object.keys(e.artboards ?? {})));
  const artboards: (Artboard & { page: string; nodes: NodeRecord[] })[] = [];
  for (const page of pages) {
    for (const artboard of page.artboards) {
      const all = await nodes(reader, projectId, artboard.id);
      artboards.push({ ...artboard, page: page.page.name, nodes: all });
      const tsx = await reader.call("read", {
        projectId,
        artboardId: artboard.id,
        format: "tsx",
        depth: READ_DEPTH,
      });
      const cut = tsx.truncated ? " (deeper layers left out; see summary.json)" : "";
      writeFileSync(
        join(out, "artboards", `${artboard.id}.tsx`),
        `// ${page.page.name} / ${artboard.name}, revision ${artboard.revision}${cut}\n${String(tsx.tsx ?? "")}\n`,
      );
    }
  }
  const agentBoards = artboards.filter((a) => touched.has(a.id));
  const billing = artboards.filter((a) => /billing/i.test(a.name));

  // Reuse: components the agent added, and controls drawn by hand.
  const starter = (id: string) => id.startsWith("cmp_starter");
  const added = components.filter((c) => !starter(c.id));
  const coreNames = /button|input|card/i;
  const duplicates = added.filter(
    (c) =>
      coreNames.test(c.name) ||
      components.some(
        (other) =>
          other.id !== c.id && other.name.toLowerCase() === c.name.toLowerCase(),
      ),
  );
  const handBuilt = agentBoards.flatMap((board) =>
    board.nodes
      .filter((n) => !n.instance)
      .filter((n) => {
        const tag = n.props.tag?.value;
        return tag === "button" || tag === "input";
      })
      .map((n) => ({ artboard: board.name, nodeId: n.id, name: n.name })),
  );
  const componentNames = new Map(components.map((c) => [c.id, c.name]));
  const instanceUse: Record<string, number> = {};
  for (const board of billing) {
    for (const node of board.nodes) {
      if (!node.instance) continue;
      const name = componentNames.get(node.instance.componentId) ?? node.instance.componentId;
      instanceUse[name] = (instanceUse[name] ?? 0) + 1;
    }
  }

  // Tokens: raw colors on the agent's artboards.
  const rawColors = agentBoards.flatMap((board) =>
    board.nodes.flatMap((n) =>
      Object.entries(n.props)
        .filter(([, value]) => value?.kind === "color")
        .map(([key, value]) => ({
          artboard: board.name,
          nodeId: n.id,
          node: n.name,
          prop: key,
          value: value.value,
        })),
    ),
  );
  const addedVariables = variables.filter((v) => !v.id.startsWith("var_starter"));

  // Checks: what was rendered, at which width and mode, on which revision.
  const renders: RenderRecord[] = [];
  for (const board of billing) {
    const reply = await fetch(
      `${run.url}/api/render/records?project=${projectId}&artboard=${board.id}`,
    );
    if (reply.ok) renders.push(...((await reply.json()) as RenderRecord[]));
  }
  const coverage = billing.map((board) => {
    const mine = renders.filter((r) => r.artboardId === board.id);
    const ran = mine.filter((r) => r.result.status !== "unavailable");
    const final = ran.filter((r) => r.revision === board.revision);
    const modes = new Set(ran.map((r) => modeNames(collections, r.modes).join(", ")));
    const widths = [...new Set(ran.map((r) => r.width))].sort((a, b) => a - b);
    return {
      artboard: board.name,
      artboardId: board.id,
      savedWidth: board.width,
      revision: board.revision,
      widthsChecked: widths,
      modesChecked: [...modes],
      phone: widths.some((w) => w <= 430),
      desktop: widths.some((w) => w >= 1024),
      light: [...modes].some((m) => /light/i.test(m)),
      dark: [...modes].some((m) => /dark/i.test(m)),
      checkedOnFinalRevision: final.length > 0,
      unavailable: mine.filter((r) => r.result.status === "unavailable").length,
    };
  });

  // The last write result per artboard says what the write's checks did.
  const { turns, calls } = transcript(dir);
  const lastChecks: Record<string, Json> = {};
  for (const call of calls) {
    if (!call.checks || !call.artboards) continue;
    for (const id of Object.keys(call.artboards)) lastChecks[id] = call.checks;
  }

  // Checkpoints: named ones by the agent, each reopened.
  const named = await Promise.all(
    checkpoints
      .filter((c) => !c.automatic)
      .map(async (c) => {
        const got = await reader
          .call("checkpoint", { action: "get", projectId, checkpointId: c.id })
          .catch((error: Error) => ({ error: error.message }) as Json);
        const content = await fetch(
          `${run.url}/api/projects/${projectId}/checkpoints/${c.id}`,
        );
        return {
          id: c.id,
          name: c.name,
          author: c.author.displayName,
          authorClientKind: c.author.agent?.clientKind,
          authorModel: c.author.agent?.model,
          authorEffort: c.author.agent?.reasoningEffort,
          createdAt: c.createdAt,
          link: got.link ? `${run.url}${String(got.link)}` : undefined,
          reopens: !got.error && content.ok,
        };
      }),
  );
  const wanted = path === "empty" ? ["Foundation", "Billing approved"] : ["Billing approved"];
  const checkpointOk = wanted.map((name) => ({
    name,
    found: named.find((c) => c.name.toLowerCase() === name.toLowerCase()),
  }));

  const open = issues.filter((i) => i.status === "open");
  const blocking = open.filter((i) => i.severity === "blocking");
  const ownIssues = open.filter((i) => i.changeAuthor && agentIds.has(i.changeAuthor));

  const effortTotals = {
    turnCount: turns.length,
    scriptedTurns: turns.filter((t) => t.kind === "scripted").length,
    interventions: turns.filter((t) => t.kind === "intervention").length,
    seconds: turns.reduce((sum, t) => sum + t.seconds, 0),
    toolCalls: turns.reduce((sum, t) => sum + t.toolCalls, 0),
    failedToolCalls: turns.reduce((sum, t) => sum + t.failedToolCalls, 0),
    shellCommands: turns.reduce((sum, t) => sum + t.commands, 0),
    inputTokens: turns.reduce((sum, t) => sum + t.inputTokens, 0),
    cachedInputTokens: turns.reduce((sum, t) => sum + t.cachedInputTokens, 0),
    outputTokens: turns.reduce((sum, t) => sum + t.outputTokens, 0),
    writes: agentEntries.length,
  };
  const byTool: Record<string, number> = {};
  for (const call of calls) {
    const key = call.action ? `${call.tool}.${call.action}` : call.tool;
    byTool[key] = (byTool[key] ?? 0) + 1;
  }

  const summary = {
    path,
    collectedAt: new Date().toISOString(),
    projectId,
    fileName: run.fileName,
    link: run.link,
    agents,
    attribution: {
      ok: attributionOk,
      agentWrites: agentEntries.length,
      writesByOthers: otherEntries.length,
      expected: { clientKind: "codex", model, reasoningEffort: effort },
    },
    reuse: {
      ok: duplicates.length === 0 && handBuilt.length === 0,
      addedComponents: added.map((c) => c.name),
      duplicates: duplicates.map((c) => c.name),
      handBuiltControls: handBuilt,
      instancesOnBilling: instanceUse,
    },
    tokens: {
      ok: rawColors.length === 0,
      rawColors,
      addedVariables: addedVariables.map((v) => v.name),
      rawColorIssues: open.filter((i) => i.rule === "no-raw-colors").length,
    },
    completion: {
      billingArtboards: billing.map((b) => ({
        id: b.id,
        name: b.name,
        page: b.page,
        width: b.width,
        height: b.height,
        link: editorLink(run, b.id),
      })),
      twoAlternatives: billing.length >= 2,
      coverage,
      bothWidths: coverage.length > 0 && coverage.every((c) => c.phone && c.desktop),
      bothModes: coverage.length > 0 && coverage.every((c) => c.light && c.dark),
      checkpoints: checkpointOk.map((c) => ({
        name: c.name,
        id: c.found?.id,
        link: c.found?.link,
        reopens: c.found?.reopens ?? false,
      })),
      namedCheckpointsRecoverable: checkpointOk.every((c) => c.found?.reopens),
    },
    review: {
      openIssues: open.length,
      openBlocking: blocking.length,
      openOnAgentChanges: ownIssues.length,
      finalWriteChecks: Object.fromEntries(
        billing.map((b) => [b.name, lastChecks[b.id] ?? "no write result in the transcript"]),
      ),
      everyBillingArtboardRenderedOnFinalRevision:
        coverage.length > 0 && coverage.every((c) => c.checkedOnFinalRevision),
      manualKeyboardAndScreenReader: "not recorded (a person's step)",
    },
    effort: {
      ...effortTotals,
      byTool,
      turns: turns.map(({ lastMessage: _last, ...turn }) => turn),
    },
    checkpoints: named,
  };

  writeFileSync(join(out, "summary.json"), `${JSON.stringify(summary, null, 2)}\n`);
  writeFileSync(join(out, "history.json"), `${JSON.stringify(history, null, 2)}\n`);
  writeFileSync(join(out, "issues.json"), `${JSON.stringify(issues, null, 2)}\n`);
  writeFileSync(join(out, "renders.json"), `${JSON.stringify(renders, null, 2)}\n`);

  // A readable transcript: each turn's tool calls and the agent's last words.
  const lines: string[] = [`# ${path} path: agent transcript summary`, ""];
  for (const turn of turns) {
    lines.push(
      `## ${turn.name} (${turn.kind}, ${turn.seconds} s, exit ${turn.exit})`,
      "",
      `Tool calls: ${turn.toolCalls} (${turn.failedToolCalls} failed). Shell commands: ${turn.commands}. Tokens in/cached/out: ${turn.inputTokens}/${turn.cachedInputTokens}/${turn.outputTokens}.`,
      "",
    );
    const sequence = calls
      .filter((c) => c.turn === turn.name)
      .map((c) => {
        const name = c.action ? `${c.tool}.${c.action}` : c.tool;
        return c.ok ? name : `${name} (failed: ${c.error})`;
      });
    if (sequence.length > 0) lines.push(`Calls: ${sequence.join(", ")}`, "");
    for (const message of agentMessages(join(dir, `${turn.name}.jsonl`))) {
      lines.push(
        message
          .split("\n")
          .map((line) => `> ${line}`)
          .join("\n"),
        "",
      );
    }
  }
  writeFileSync(join(out, "transcript.md"), `${lines.join("\n")}\n`);

  const report = [
    `# ${path} path, collected ${summary.collectedAt}`,
    "",
    `- Agent: ${agents.map((a) => `${a.displayName} (${a.client?.name} ${a.client?.version}, ${a.clientKind}, ${a.model}, ${a.reasoningEffort})`).join("; ") || "none"}`,
    `- Attribution (two-word name, Codex, ${model}, ${effort} on every agent change): ${pass(attributionOk)}`,
    `- Component reuse: ${pass(summary.reuse.ok)} (added: ${summary.reuse.addedComponents.join(", ") || "none"}; hand-built controls: ${handBuilt.length})`,
    `- Token use: ${pass(summary.tokens.ok)} (${rawColors.length} raw colors on the agent's artboards)`,
    `- Two alternatives: ${pass(summary.completion.twoAlternatives)} (${billing.map((b) => b.name).join(", ") || "no Billing artboard"})`,
    `- Both widths checked: ${pass(summary.completion.bothWidths)}`,
    `- Both modes checked: ${pass(summary.completion.bothModes)}`,
    `- Named checkpoints reopen: ${pass(summary.completion.namedCheckpointsRecoverable)} (${summary.completion.checkpoints.map((c) => `${c.name}: ${c.id ?? "missing"}`).join("; ")})`,
    `- Open blocking issues: ${blocking.length} (open in all: ${open.length})`,
    `- Rendered on the final revision: ${pass(summary.review.everyBillingArtboardRenderedOnFinalRevision)}`,
    `- Effort: ${effortTotals.toolCalls} tool calls (${effortTotals.failedToolCalls} failed), ${effortTotals.writes} writes, ${effortTotals.seconds} s, ${effortTotals.interventions} interventions, ${effortTotals.inputTokens} input tokens`,
    "",
  ];
  writeFileSync(join(out, "summary.md"), report.join("\n"));
  console.log(report.join("\n"));
  console.log(`Wrote ${out}`);
}

// ---- main ----

async function main(): Promise<void> {
  const [command, a, b] = process.argv.slice(2);
  switch (command) {
    case "prepare":
      if (!a || !b) throw new Error("usage: prepare <path> <baseUrl>");
      prepare(a, b);
      return;
    case "session-id":
      if (!a) throw new Error("usage: session-id <transcript.jsonl>");
      console.log(sessionId(a));
      return;
    case "last-message":
      if (!a) throw new Error("usage: last-message <transcript.jsonl>");
      console.log(agentMessages(a).at(-1) ?? "(no message)");
      return;
    case "buttons":
      if (!a) throw new Error("usage: buttons <path>");
      await buttons(a);
      return;
    case "collect":
      if (!a) throw new Error("usage: collect <path>");
      await collect(a);
      return;
    default:
      console.log(readFileSync(join(ROOT, "eval", "scripts", "eval.ts"), "utf8").split("\n").slice(0, 12).join("\n"));
      process.exitCode = command ? 2 : 0;
  }
}

await main().catch((error: Error) => {
  console.error(error.message);
  process.exitCode = 1;
});
