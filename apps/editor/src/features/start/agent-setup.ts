// What the Connect an agent dialog offers for each agent tool: one command to
// run, with the MCP address and the token in it, or for any other agent one
// prompt that has it set itself up.
//
// Checked against each tool's own docs (December 2026):
// - Claude Code: `claude mcp add --transport http --scope user <name> <url>
//   --header` (code.claude.com/docs/en/mcp).
// - Codex: `[mcp_servers.<name>]` with `url` and `http_headers` in
//   ~/.codex/config.toml; `codex mcp add` takes no static header, so the
//   command removes any old entry and appends the table (OpenAI's Codex MCP
//   docs).
// - Cursor: `mcpServers.<name>` with `url` and `headers` in ~/.cursor/mcp.json.
//   Its CLI adds only local servers and its install link fails on some
//   versions, so the command merges the entry into that file.
// - GitHub Copilot: `code --add-mcp` for VS Code (servers with `type: "http"`)
//   and `copilot mcp add --transport http --header` for the Copilot CLI.
// - Antigravity: `agy mcp add --type http -H <header> <name> <url>`, which
//   writes ~/.gemini/config/mcp_config.json for the app, IDE and CLI. Gemini
//   CLI moved to the Antigravity CLI in 2026.
// - Claude Desktop: claude_desktop_config.json takes local (stdio) servers
//   only, so the entry runs the mcp-remote bridge with the header.
// - OpenCode: `opencode mcp add <name> --global --url --header NAME=VALUE`.
// - Junie: `mcpServers.<name>` with `url` and `headers` in
//   ~/.junie/mcp/mcp.json; it has no add command.

export type AgentTool =
  | "claudeCode"
  | "codex"
  | "cursor"
  | "copilot"
  | "antigravity"
  | "claudeDesktop"
  | "opencode"
  | "junie"
  | "other";

export interface AgentToolInfo {
  id: AgentTool;
  /** The name on the tile. */
  label: string;
}

/** In the order the tiles show, the most used first. */
export const AGENT_TOOLS: readonly AgentToolInfo[] = [
  { id: "claudeCode", label: "Claude Code" },
  { id: "codex", label: "Codex" },
  { id: "cursor", label: "Cursor" },
  { id: "copilot", label: "GitHub Copilot" },
  { id: "antigravity", label: "Antigravity" },
  { id: "claudeDesktop", label: "Claude Desktop" },
  { id: "opencode", label: "OpenCode" },
  { id: "junie", label: "Junie" },
  { id: "other", label: "Other agents" },
];

export const DEFAULT_AGENT_TOOL: AgentTool = "claudeCode";

export function isAgentTool(value: unknown): value is AgentTool {
  return AGENT_TOOLS.some((tool) => tool.id === value);
}

export function agentToolInfo(tool: AgentTool): AgentToolInfo {
  return AGENT_TOOLS.find((each) => each.id === tool) ?? AGENT_TOOLS[0];
}

/** The name agents see Delight's server under. */
export const SERVER_NAME = "delight";
/** Stands in for the token until one is made. */
export const TOKEN_PLACEHOLDER = "YOUR_DELIGHT_TOKEN";
/** The mcp-remote release Claude Desktop runs, pinned so it can't change under people. */
export const MCP_REMOTE = "mcp-remote@0.19.0";

export interface SetupInput {
  /** The MCP address, as the server reports it. */
  url: string;
  /** The agent's token, or null before one is made. */
  token: string | null;
}

export interface SetupCommand {
  /** What the block holds, shown above it. */
  label: string;
  code: string;
  copyLabel: string;
}

export interface AgentSetup {
  /** One sentence on what to do with the commands. */
  intro: string;
  commands: SetupCommand[];
  /** What to do after, or what the command needs, when it isn't obvious. */
  note?: string;
}

/** Quotes a value for a POSIX shell, leaving plain words as they are. */
export function shellQuote(value: string): string {
  if (value === "") return "''";
  if (/^[A-Za-z0-9_\-./:@=,+%]+$/.test(value)) return value;
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

function bearer(input: SetupInput): string {
  return `Bearer ${input.token ?? TOKEN_PLACEHOLDER}`;
}

function remoteEntry(input: SetupInput) {
  return { url: input.url, headers: { Authorization: bearer(input) } };
}

/** The lines Codex's config.toml gets for Delight. */
export function codexToml(input: SetupInput): string {
  return [
    `[mcp_servers.${SERVER_NAME}]`,
    `url = ${JSON.stringify(input.url)}`,
    `http_headers = { Authorization = ${JSON.stringify(bearer(input))} }`,
  ].join("\n");
}

/**
 * A `node -e` command that puts `entry` under `mcpServers.delight` in a JSON
 * settings file and keeps everything else in it. A file that isn't plain
 * JSON is left alone: the command stops with the parse error.
 */
export function jsonSettingsCommand(fileExpr: string, entry: unknown): string {
  const script = [
    `const fs=require("fs"),path=require("path"),os=require("os");`,
    `const file=${fileExpr};`,
    `let config={};`,
    `try{const text=fs.readFileSync(file,"utf8");if(text.trim())config=JSON.parse(text)}`,
    `catch(error){if(error.code!=="ENOENT")throw error}`,
    `config.mcpServers={...config.mcpServers,${SERVER_NAME}:${JSON.stringify(entry)}};`,
    `fs.mkdirSync(path.dirname(file),{recursive:true});`,
    `fs.writeFileSync(file,JSON.stringify(config,null,2)+"\\n");`,
    `console.log("Added Delight to "+file);`,
  ].join("");
  return `node -e ${shellQuote(script)}`;
}

const CURSOR_FILE = `path.join(os.homedir(),".cursor","mcp.json")`;
const JUNIE_FILE = `path.join(os.homedir(),".junie","mcp","mcp.json")`;
const CLAUDE_DESKTOP_FILE =
  `path.join(process.platform==="darwin"?path.join(os.homedir(),"Library","Application Support")` +
  `:process.platform==="win32"?process.env.APPDATA:path.join(os.homedir(),".config"),` +
  `"Claude","claude_desktop_config.json")`;

function command(code: string, label = "Command"): SetupCommand {
  return { label, code, copyLabel: "Copy command" };
}

export function agentSetup(tool: AgentTool, input: SetupInput): AgentSetup {
  const url = shellQuote(input.url);
  const header = shellQuote(`Authorization: ${bearer(input)}`);
  switch (tool) {
    case "claudeCode":
      return {
        intro:
          "Run this in a terminal. It adds Delight to Claude Code for all your projects.",
        commands: [
          command(
            `claude mcp add --transport http --scope user ${SERVER_NAME} ${url} --header ${header}`,
          ),
        ],
      };
    case "codex": {
      const lines = ["", ...codexToml(input).split("\n")].map(shellQuote);
      return {
        intro:
          "Run this in a terminal. It adds Delight to Codex's settings, replacing an older Delight entry.",
        commands: [
          command(
            `codex mcp remove ${SERVER_NAME} >/dev/null 2>&1; mkdir -p ~/.codex && printf '%s\\n' ${lines.join(" ")} >> ~/.codex/config.toml`,
          ),
        ],
      };
    }
    case "cursor":
      return {
        intro:
          "Run this in a terminal. It adds Delight to Cursor for all your projects.",
        commands: [
          command(jsonSettingsCommand(CURSOR_FILE, remoteEntry(input))),
        ],
        note: "It needs Node.js. Restart Cursor if Delight doesn't show up under MCP.",
      };
    case "copilot":
      return {
        intro:
          "Run the one for where you use Copilot. Each adds Delight for all your projects.",
        commands: [
          command(
            `code --add-mcp ${shellQuote(
              JSON.stringify({
                name: SERVER_NAME,
                type: "http",
                ...remoteEntry(input),
              }),
            )}`,
            "VS Code",
          ),
          command(
            `copilot mcp add --transport http --header ${header} ${SERVER_NAME} ${url}`,
            "Copilot CLI",
          ),
        ],
      };
    case "antigravity":
      return {
        intro:
          "Run this in a terminal. It adds Delight to the Antigravity app, IDE and CLI.",
        commands: [
          command(`agy mcp add --type http -H ${header} ${SERVER_NAME} ${url}`),
        ],
      };
    case "claudeDesktop":
      return {
        intro:
          "Run this in a terminal. It adds Delight to Claude Desktop through the mcp-remote bridge.",
        commands: [
          command(
            jsonSettingsCommand(CLAUDE_DESKTOP_FILE, {
              command: "npx",
              args: [
                "-y",
                MCP_REMOTE,
                input.url,
                "--transport",
                "http-only",
                "--no-oauth",
                "--header",
                // mcp-remote fills ${DELIGHT_AUTH} from env, so the token stays out of args.
                // biome-ignore lint/suspicious/noTemplateCurlyInString: mcp-remote's own placeholder.
                "Authorization:${DELIGHT_AUTH}",
              ],
              env: { DELIGHT_AUTH: bearer(input) },
            }),
          ),
        ],
        note: "It needs Node.js. Quit and reopen Claude Desktop to load Delight.",
      };
    case "opencode":
      return {
        intro:
          "Run this in a terminal. It adds Delight to OpenCode for all your projects.",
        commands: [
          command(
            `opencode mcp add ${SERVER_NAME} --global --url ${url} --header ${shellQuote(`Authorization=${bearer(input)}`)}`,
          ),
        ],
      };
    case "junie":
      return {
        intro:
          "Run this in a terminal. It adds Delight to Junie's settings for all your projects.",
        commands: [
          command(jsonSettingsCommand(JUNIE_FILE, remoteEntry(input))),
        ],
        note: "It needs Node.js. Junie loads Delight the next time it starts.",
      };
    case "other":
      return {
        intro:
          "Paste this into your agent. It adds Delight to its own settings and checks that Delight's tools show up.",
        commands: [
          {
            label: "Prompt",
            code: agentPrompt(input),
            copyLabel: "Copy prompt",
          },
        ],
      };
  }
}

/** One prompt any agent can follow to add Delight to its own settings. */
export function agentPrompt(input: SetupInput): string {
  return [
    "Add the Delight MCP server to your own MCP settings so you can use Delight's design tools.",
    "",
    `- Name: ${SERVER_NAME}`,
    `- Transport: Streamable HTTP (type "http")`,
    `- URL: ${input.url}`,
    `- Header: Authorization: ${bearer(input)}`,
    "",
    "Use your own command or settings file for MCP servers. Add it for my user so it works in every project, and keep the servers that are already there. If a server named delight exists, replace it. If you need a restart or reload to see new servers, tell me exactly what to restart.",
    "",
    `Then check that it works by listing Delight's tools. Before your first change in a Delight project, call Delight's context tool and declare your model and reasoning effort (use "unknown" for the effort if you can't tell).`,
  ].join("\n");
}

/** A name for a token made in the dialog, so tokens tell apart in `delight agents`. */
export function tokenName(now: Date): string {
  const when = now.toLocaleString("en-US", {
    month: "short",
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
  });
  return `Agent, ${when}`;
}
