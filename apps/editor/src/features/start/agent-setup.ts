// How to add Delight's MCP server to each agent tool, with the server's real
// address and the agent's token filled in. Each command follows the tool's
// own documentation as of December 2026:
//
// - Claude Code: `claude mcp add --transport http` with `--header` and
//   `--scope user` (code.claude.com/docs/en/mcp).
// - Codex: `[mcp_servers.<name>]` with `url` and `http_headers` in
//   ~/.codex/config.toml, and `codex mcp remove` (Codex MCP docs).
// - Cursor, now Grok Build: the `cursor://anysphere.cursor-deeplink/mcp/install`
//   install link with base64 JSON, and `url` with `headers` in
//   ~/.cursor/mcp.json (its MCP and install-link docs).
// - VS Code: `code --add-mcp` with a JSON server whose `type` is `http`, and
//   the `servers` key in mcp.json (VS Code's MCP configuration reference).
// - Gemini CLI: `gemini mcp add --transport http --scope user --header`
//   (geminicli.com/docs/tools/mcp-server).
// - opencode: `opencode mcp add --global --url --header NAME=VALUE`
//   (opencode.ai/docs/mcp-servers).
// - Zed: `context_servers` with `url` and `headers` (zed.dev/docs/ai/mcp).
// - Claude Desktop: custom connectors by URL are reached from Anthropic's
//   servers, so they can't reach a server on this computer
//   (claude.com/docs/connectors/custom).

/** The agent tools the setup dialog has instructions for. */
export type AgentTool =
  | "claudeCode"
  | "codex"
  | "cursor"
  | "vscode"
  | "gemini"
  | "opencode"
  | "zed"
  | "claudeDesktop"
  | "other";

export interface AgentToolInfo {
  id: AgentTool;
  /** The tool's name in the picker. */
  label: string;
  /** What the token is called in Delight's list of paired agents. */
  pairName: string;
}

export const AGENT_TOOLS: readonly AgentToolInfo[] = [
  { id: "claudeCode", label: "Claude Code", pairName: "Claude Code" },
  { id: "codex", label: "Codex", pairName: "Codex" },
  { id: "cursor", label: "Cursor", pairName: "Cursor" },
  { id: "vscode", label: "VS Code", pairName: "VS Code" },
  { id: "gemini", label: "Gemini CLI", pairName: "Gemini CLI" },
  { id: "opencode", label: "opencode", pairName: "opencode" },
  { id: "zed", label: "Zed", pairName: "Zed" },
  { id: "claudeDesktop", label: "Claude Desktop", pairName: "Claude Desktop" },
  { id: "other", label: "Another agent", pairName: "Agent" },
];

export const DEFAULT_AGENT_TOOL: AgentTool = "claudeCode";

export function isAgentTool(value: unknown): value is AgentTool {
  return AGENT_TOOLS.some((tool) => tool.id === value);
}

export function agentToolInfo(tool: AgentTool): AgentToolInfo {
  return AGENT_TOOLS.find((each) => each.id === tool) ?? AGENT_TOOLS[0];
}

/** The name every tool gives the server, so its tools read `delight`. */
export const SERVER_NAME = "delight";

/** Stands in for the token until Delight makes one. */
export const TOKEN_PLACEHOLDER = "YOUR_DELIGHT_TOKEN";

export interface SetupInput {
  /** The MCP address, as the server reports it. */
  url: string;
  /** The agent's token, or null before one is made. */
  token: string | null;
}

/** One thing to copy: a command, a config block or a value. */
export interface Snippet {
  /** What to do with it, shown above it. */
  label: string;
  code: string;
  /** The copy button's name. */
  copyLabel: string;
}

export interface AgentSetup {
  /** One or two sentences on what to do. */
  intro: string;
  snippets: Snippet[];
  /** A link that opens the tool and offers to install the server. */
  installLink?: { label: string; href: string };
  /**
   * Why this tool can't connect to this address, shown instead of the
   * snippets. No token is made for it.
   */
  unavailable?: string;
  /** A sentence after the snippets, such as a limit the tool has. */
  note?: string;
}

/** Characters a POSIX shell reads literally outside quotes. */
const SHELL_SAFE = /^[A-Za-z0-9_\-./:@=,+%]+$/;

/** One shell word that holds `value` exactly, quoted only when needed. */
export function shellQuote(value: string): string {
  if (value.length > 0 && SHELL_SAFE.test(value)) return value;
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function bearer(token: string | null): string {
  return `Bearer ${token ?? TOKEN_PLACEHOLDER}`;
}

function headers(token: string | null) {
  return { Authorization: bearer(token) };
}

function json(value: unknown): string {
  return JSON.stringify(value, null, 2);
}

/** A TOML basic string. JSON's escapes are all valid TOML escapes. */
function tomlString(value: string): string {
  return JSON.stringify(value);
}

/** Base64 of the text's UTF-8 bytes, as Cursor's install link wants it. */
function base64(text: string): string {
  let binary = "";
  for (const byte of new TextEncoder().encode(text)) {
    binary += String.fromCharCode(byte);
  }
  return btoa(binary);
}

/** The Codex config block for the server. */
export function codexToml({ url, token }: SetupInput): string {
  return [
    `[mcp_servers.${SERVER_NAME}]`,
    `url = ${tomlString(url)}`,
    `http_headers = { "Authorization" = ${tomlString(bearer(token))} }`,
  ].join("\n");
}

/** The link that opens Cursor and offers to install the server. */
export function cursorInstallLink({ url, token }: SetupInput): string {
  const config = base64(JSON.stringify({ url, headers: headers(token) }));
  return `cursor://anysphere.cursor-deeplink/mcp/install?name=${SERVER_NAME}&config=${encodeURIComponent(config)}`;
}

/**
 * Whether the address only works on this computer, so a service that calls
 * in from the internet can't reach it.
 */
export function isLocalAddress(url: string): boolean {
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase();
  } catch {
    return true;
  }
  return (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host === "[::1]" ||
    host === "0.0.0.0" ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host)
  );
}

/** What to run or paste to add Delight to one agent tool. */
export function agentSetup(tool: AgentTool, input: SetupInput): AgentSetup {
  const { url, token } = input;
  const authorization = `Authorization: ${bearer(token)}`;
  switch (tool) {
    case "claudeCode":
      return {
        intro:
          "Run this in a terminal. It adds Delight for your user, so Claude Code can use it in every project.",
        snippets: [
          {
            label: "Command",
            code: [
              "claude mcp add --transport http --scope user",
              SERVER_NAME,
              shellQuote(url),
              "--header",
              shellQuote(authorization),
            ].join(" "),
            copyLabel: "Copy command",
          },
        ],
      };
    case "codex":
      return {
        intro:
          "Run this in a terminal. It replaces any Delight entry in ~/.codex/config.toml with this one.",
        snippets: [
          {
            label: "Command",
            code: [
              `codex mcp remove ${SERVER_NAME} >/dev/null 2>&1; mkdir -p ~/.codex && cat >> ~/.codex/config.toml <<'EOF'`,
              "",
              codexToml(input),
              "EOF",
            ].join("\n"),
            copyLabel: "Copy command",
          },
          {
            label: "Or add this to ~/.codex/config.toml yourself",
            code: codexToml(input),
            copyLabel: "Copy config",
          },
        ],
      };
    case "cursor":
      return {
        intro:
          "Open the install link, and Cursor (now called Grok Build) asks to add Delight. Or add the server to ~/.cursor/mcp.json yourself.",
        installLink: {
          label: "Add to Cursor",
          href: cursorInstallLink(input),
        },
        snippets: [
          {
            label: "~/.cursor/mcp.json",
            code: json({
              mcpServers: { [SERVER_NAME]: { url, headers: headers(token) } },
            }),
            copyLabel: "Copy config",
          },
        ],
      };
    case "vscode":
      return {
        intro:
          "Run this in a terminal to add Delight to VS Code for GitHub Copilot. It needs the code command on your PATH.",
        snippets: [
          {
            label: "Command",
            code: `code --add-mcp ${shellQuote(
              JSON.stringify({
                name: SERVER_NAME,
                type: "http",
                url,
                headers: headers(token),
              }),
            )}`,
            copyLabel: "Copy command",
          },
          {
            label:
              "Or run MCP: Open User Configuration in VS Code and add this",
            code: json({
              servers: {
                [SERVER_NAME]: { type: "http", url, headers: headers(token) },
              },
            }),
            copyLabel: "Copy config",
          },
        ],
      };
    case "gemini":
      return {
        intro:
          "Run this in a terminal. It adds Delight to ~/.gemini/settings.json, so Gemini CLI can use it in every project.",
        snippets: [
          {
            label: "Command",
            code: [
              "gemini mcp add --transport http --scope user",
              SERVER_NAME,
              shellQuote(url),
              "--header",
              shellQuote(authorization),
            ].join(" "),
            copyLabel: "Copy command",
          },
        ],
      };
    case "opencode":
      return {
        intro:
          "Run this in a terminal. It adds Delight for every project you open in opencode.",
        snippets: [
          {
            label: "Command",
            code: [
              "opencode mcp add",
              SERVER_NAME,
              "--global --url",
              shellQuote(url),
              "--header",
              shellQuote(`Authorization=${bearer(token)}`),
            ].join(" "),
            copyLabel: "Copy command",
          },
        ],
      };
    case "zed":
      return {
        intro:
          "Run zed: open settings file in Zed and add this inside the outer braces. If context_servers is already there, add only the delight entry to it.",
        snippets: [
          {
            label: "settings.json",
            code: `"context_servers": ${json({
              [SERVER_NAME]: { url, headers: headers(token) },
            })}`,
            copyLabel: "Copy config",
          },
        ],
      };
    case "claudeDesktop":
      if (isLocalAddress(url)) {
        return {
          intro: "",
          snippets: [],
          unavailable:
            "Claude Desktop reaches connectors from Anthropic's servers, so it can't reach Delight running on this computer. Use Claude Code, or run Delight with a public https address.",
        };
      }
      return {
        intro:
          "In Claude, open Customize, then Connectors, and choose Add custom connector. Paste the address, choose No sign-in, and add a request header named authorization with the value below.",
        snippets: [
          { label: "Server address", code: url, copyLabel: "Copy address" },
          {
            label: "authorization header value",
            code: bearer(token),
            copyLabel: "Copy header value",
          },
        ],
        note: "Request headers are in beta, so some Claude accounts don't show them yet.",
      };
    case "other":
      return {
        intro:
          "Most agent tools read this in their MCP settings file. The prompt below also works with any agent that can change its own settings.",
        snippets: [
          {
            label: "MCP settings",
            code: json({
              mcpServers: {
                [SERVER_NAME]: { type: "http", url, headers: headers(token) },
              },
            }),
            copyLabel: "Copy config",
          },
        ],
      };
  }
}

/**
 * One prompt for any agent: add Delight to its own MCP settings, check the
 * connection, and declare its model and reasoning effort as the spec asks.
 */
export function agentPrompt({ url, token }: SetupInput): string {
  return `Add the Delight MCP server to your own MCP settings so you can use Delight's design tools.

- Name: ${SERVER_NAME}
- Transport: Streamable HTTP (type "http")
- URL: ${url}
- Header: Authorization: ${bearer(token)}

Use your own command or settings file for MCP servers. Add it for my user so it works in every project, and keep the servers that are already there. If a server named ${SERVER_NAME} exists, replace it. If you need a restart or reload to see new servers, tell me exactly what to restart.

Then check that it works by listing Delight's tools. Before your first change in a Delight project, call Delight's context tool and declare your model and reasoning effort (use "unknown" for the effort if you can't tell).`;
}
