import { execFileSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  AGENT_TOOLS,
  type AgentTool,
  agentPrompt,
  agentSetup,
  codexToml,
  isAgentTool,
  MCP_REMOTE,
  shellQuote,
  TOKEN_PLACEHOLDER,
  tokenName,
} from "./agent-setup";

const URL_ = "http://127.0.0.1:7410/mcp";
const TOKEN = `dlt_${"0123456789abcdef".repeat(4)}`;
const input = { url: URL_, token: TOKEN };
const AUTH = `Bearer ${TOKEN}`;

const STUBS = ["claude", "codex", "copilot", "code", "agy", "opencode"];

let home: string;

/** Runs a command in a shell with a fresh home and stand-ins for the agent CLIs. */
function run(command: string): void {
  execFileSync("sh", ["-c", command], {
    env: {
      PATH: `${join(home, "bin")}:${process.env.PATH ?? ""}`,
      HOME: home,
      STUB_OUT: join(home, "calls"),
    },
    stdio: "pipe",
  });
}

/** The arguments a stand-in CLI was last called with. */
function argsOf(cli: string): string[] {
  return readFileSync(join(home, "calls", cli), "utf8")
    .split("\0")
    .slice(0, -1);
}

function readJson(...path: string[]): Record<string, unknown> {
  return JSON.parse(readFileSync(join(home, ...path), "utf8"));
}

function commandOf(tool: AgentTool, index = 0): string {
  return agentSetup(tool, input).commands[index].code;
}

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "delight-agent-setup-"));
  mkdirSync(join(home, "bin"));
  mkdirSync(join(home, "calls"));
  for (const cli of STUBS) {
    const stub = join(home, "bin", cli);
    writeFileSync(
      stub,
      `#!/bin/sh\nprintf '%s\\0' "$@" > "$STUB_OUT/${cli}"\n`,
    );
    chmodSync(stub, 0o755);
  }
});

afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

describe("agent tools", () => {
  it("lists the agents people use, with another agent last", () => {
    expect(AGENT_TOOLS.map((tool) => tool.label)).toEqual([
      "Claude Code",
      "Codex",
      "Cursor",
      "GitHub Copilot",
      "Antigravity",
      "Claude Desktop",
      "OpenCode",
      "Junie",
      "Other agents",
    ]);
  });

  it("forgets tools that are no longer offered", () => {
    expect(isAgentTool("claudeCode")).toBe(true);
    for (const old of ["vscode", "gemini", "zed", null, 3]) {
      expect(isAgentTool(old)).toBe(false);
    }
  });

  it("fills the address and token into every tool's commands", () => {
    for (const { id } of AGENT_TOOLS) {
      const setup = agentSetup(id, input);
      expect(setup.commands.length, id).toBeGreaterThan(0);
      for (const { code } of setup.commands) {
        expect(code, id).toContain(URL_);
        expect(code, id).toContain(TOKEN);
        expect(code, id).not.toContain(TOKEN_PLACEHOLDER);
      }
    }
  });

  it("shows a stand-in until a token is made", () => {
    for (const { id } of AGENT_TOOLS) {
      const setup = agentSetup(id, { url: URL_, token: null });
      expect(setup.commands[0].code, id).toContain(TOKEN_PLACEHOLDER);
    }
  });

  it("names tokens so each one can be told apart", () => {
    expect(tokenName(new Date(2026, 11, 18, 18, 40))).toBe(
      "Agent, Dec 18, 6:40 PM",
    );
  });
});

describe("agent commands, run in a shell", () => {
  it("Claude Code: claude mcp add for the user, over HTTP with the token", () => {
    run(commandOf("claudeCode"));
    expect(argsOf("claude")).toEqual([
      "mcp",
      "add",
      "--transport",
      "http",
      "--scope",
      "user",
      "delight",
      URL_,
      "--header",
      `Authorization: ${AUTH}`,
    ]);
  });

  it("Codex: replaces any old entry and appends the table to config.toml", () => {
    mkdirSync(join(home, ".codex"));
    writeFileSync(join(home, ".codex", "config.toml"), 'model = "gpt"\n');
    run(commandOf("codex"));
    expect(argsOf("codex")).toEqual(["mcp", "remove", "delight"]);
    expect(readFileSync(join(home, ".codex", "config.toml"), "utf8")).toBe(
      `model = "gpt"\n\n${codexToml(input)}\n`,
    );
  });

  it("Codex: makes the settings folder when Codex has none yet", () => {
    rmSync(join(home, "bin", "codex"));
    run(commandOf("codex"));
    expect(readFileSync(join(home, ".codex", "config.toml"), "utf8")).toBe(
      `\n[mcp_servers.delight]\nurl = "${URL_}"\nhttp_headers = { Authorization = "${AUTH}" }\n`,
    );
  });

  it("Cursor: merges Delight into ~/.cursor/mcp.json and keeps other servers", () => {
    mkdirSync(join(home, ".cursor"));
    writeFileSync(
      join(home, ".cursor", "mcp.json"),
      JSON.stringify({
        mcpServers: { other: { url: "https://x" }, delight: { url: "old" } },
        extra: true,
      }),
    );
    run(commandOf("cursor"));
    expect(readJson(".cursor", "mcp.json")).toEqual({
      mcpServers: {
        other: { url: "https://x" },
        delight: { url: URL_, headers: { Authorization: AUTH } },
      },
      extra: true,
    });
  });

  it("Cursor: leaves a settings file it can't read alone", () => {
    mkdirSync(join(home, ".cursor"));
    const file = join(home, ".cursor", "mcp.json");
    writeFileSync(file, "{ // a comment\n}");
    expect(() => run(commandOf("cursor"))).toThrow();
    expect(readFileSync(file, "utf8")).toBe("{ // a comment\n}");
  });

  it("GitHub Copilot: VS Code's --add-mcp and the Copilot CLI", () => {
    const setup = agentSetup("copilot", input);
    expect(setup.commands.map((command) => command.label)).toEqual([
      "VS Code",
      "Copilot CLI",
    ]);
    run(setup.commands[0].code);
    const [flag, json] = argsOf("code");
    expect(flag).toBe("--add-mcp");
    expect(JSON.parse(json)).toEqual({
      name: "delight",
      type: "http",
      url: URL_,
      headers: { Authorization: AUTH },
    });
    run(setup.commands[1].code);
    expect(argsOf("copilot")).toEqual([
      "mcp",
      "add",
      "--transport",
      "http",
      "--header",
      `Authorization: ${AUTH}`,
      "delight",
      URL_,
    ]);
  });

  it("Antigravity: agy mcp add over HTTP with the header", () => {
    run(commandOf("antigravity"));
    expect(argsOf("agy")).toEqual([
      "mcp",
      "add",
      "--type",
      "http",
      "-H",
      `Authorization: ${AUTH}`,
      "delight",
      URL_,
    ]);
  });

  it("Claude Desktop: runs the mcp-remote bridge from its config file", () => {
    run(commandOf("claudeDesktop"));
    // On Linux Claude Desktop keeps its settings in ~/.config/Claude.
    expect(readJson(".config", "Claude", "claude_desktop_config.json")).toEqual(
      {
        mcpServers: {
          delight: {
            command: "npx",
            args: [
              "-y",
              MCP_REMOTE,
              URL_,
              "--transport",
              "http-only",
              "--no-oauth",
              "--header",
              // biome-ignore lint/suspicious/noTemplateCurlyInString: mcp-remote's own placeholder.
              "Authorization:${DELIGHT_AUTH}",
            ],
            env: { DELIGHT_AUTH: AUTH },
          },
        },
      },
    );
  });

  it("OpenCode: opencode mcp add for every project, with the header", () => {
    run(commandOf("opencode"));
    expect(argsOf("opencode")).toEqual([
      "mcp",
      "add",
      "delight",
      "--global",
      "--url",
      URL_,
      "--header",
      `Authorization=${AUTH}`,
    ]);
  });

  it("Junie: merges Delight into ~/.junie/mcp/mcp.json", () => {
    run(commandOf("junie"));
    expect(readJson(".junie", "mcp", "mcp.json")).toEqual({
      mcpServers: { delight: { url: URL_, headers: { Authorization: AUTH } } },
    });
  });

  it("quotes an address with a quote in it", () => {
    const odd = { url: "https://x.test/it's/mcp", token: TOKEN };
    run(agentSetup("claudeCode", odd).commands[0].code);
    expect(argsOf("claude")).toContain("https://x.test/it's/mcp");
    run(agentSetup("cursor", odd).commands[0].code);
    expect(readJson(".cursor", "mcp.json")).toMatchObject({
      mcpServers: { delight: { url: "https://x.test/it's/mcp" } },
    });
  });
});

describe("the prompt for other agents", () => {
  it("has the address and token, and asks the agent to declare itself", () => {
    const setup = agentSetup("other", input);
    expect(setup.commands).toEqual([
      { label: "Prompt", code: agentPrompt(input), copyLabel: "Copy prompt" },
    ]);
    const prompt = agentPrompt(input);
    expect(prompt).toContain(`- URL: ${URL_}`);
    expect(prompt).toContain(`- Header: Authorization: ${AUTH}`);
    expect(prompt).toContain("listing Delight's tools");
    expect(prompt).toContain("declare your model and reasoning effort");
  });
});

describe("shellQuote", () => {
  it("leaves plain words alone and quotes the rest", () => {
    expect(shellQuote("http://127.0.0.1:7410/mcp")).toBe(
      "http://127.0.0.1:7410/mcp",
    );
    expect(shellQuote("a b")).toBe("'a b'");
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
    expect(shellQuote("")).toBe("''");
  });
});
