import { describe, expect, it } from "vitest";
import {
  AGENT_TOOLS,
  agentPrompt,
  agentSetup,
  codexToml,
  cursorInstallLink,
  isLocalAddress,
  shellQuote,
  TOKEN_PLACEHOLDER,
} from "./agent-setup";

const URL_ = "http://127.0.0.1:7410/mcp";
const TOKEN = `dlt_${"0123456789abcdef".repeat(4)}`;
const input = { url: URL_, token: TOKEN };

/** Undoes `shellQuote` for the single-quoted words these commands use. */
function unquote(word: string): string {
  if (!word.startsWith("'")) return word;
  return word.slice(1, -1).replaceAll(`'\\''`, "'");
}

/** The last single-quoted word of a command. */
function lastQuoted(command: string): string {
  const match = command.match(/'(?:[^']|'\\'')*'$/);
  if (!match) throw new Error(`no quoted word at the end of ${command}`);
  return unquote(match[0]);
}

describe("agent setup", () => {
  it("fills the real address and token into every tool's setup", () => {
    for (const tool of AGENT_TOOLS) {
      const setup = agentSetup(tool.id, input);
      if (setup.unavailable !== undefined) continue;
      const text = [
        ...setup.snippets.map((s) => s.code),
        setup.installLink?.href ?? "",
      ].join("\n");
      expect(text, tool.label).toContain(URL_);
      expect(text, tool.label).toContain(TOKEN);
      expect(text, tool.label).not.toContain(TOKEN_PLACEHOLDER);
      expect(setup.snippets.length, tool.label).toBeGreaterThan(0);
    }
  });

  it("shows a placeholder until the token is made", () => {
    const setup = agentSetup("claudeCode", { url: URL_, token: null });
    expect(setup.snippets[0]?.code).toContain(TOKEN_PLACEHOLDER);
  });

  it("gives Claude Code one command for every project", () => {
    expect(agentSetup("claudeCode", input).snippets[0]?.code).toBe(
      `claude mcp add --transport http --scope user delight ${URL_} --header 'Authorization: Bearer ${TOKEN}'`,
    );
  });

  it("gives Codex a command that replaces its config entry", () => {
    const [command, config] = agentSetup("codex", input).snippets;
    expect(config?.code).toBe(codexToml(input));
    expect(config?.code).toBe(
      [
        "[mcp_servers.delight]",
        `url = "${URL_}"`,
        `http_headers = { "Authorization" = "Bearer ${TOKEN}" }`,
      ].join("\n"),
    );
    expect(command?.code).toBe(
      [
        "codex mcp remove delight >/dev/null 2>&1; mkdir -p ~/.codex && cat >> ~/.codex/config.toml <<'EOF'",
        "",
        codexToml(input),
        "EOF",
      ].join("\n"),
    );
  });

  it("escapes quotes in Codex's TOML strings", () => {
    expect(codexToml({ url: 'http://x.test/"a"\\b', token: TOKEN })).toContain(
      'url = "http://x.test/\\"a\\"\\\\b"',
    );
  });

  it("gives Cursor an install link holding the server's config", () => {
    const link = cursorInstallLink(input);
    expect(link).toMatch(
      /^cursor:\/\/anysphere\.cursor-deeplink\/mcp\/install\?name=delight&config=/,
    );
    const config = decodeURIComponent(link.split("config=")[1] ?? "");
    expect(JSON.parse(atob(config))).toEqual({
      url: URL_,
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    const setup = agentSetup("cursor", input);
    expect(setup.installLink?.href).toBe(link);
    expect(JSON.parse(setup.snippets[0]?.code ?? "")).toEqual({
      mcpServers: {
        delight: { url: URL_, headers: { Authorization: `Bearer ${TOKEN}` } },
      },
    });
  });

  it("gives VS Code a code --add-mcp command with an http server", () => {
    const [command, config] = agentSetup("vscode", input).snippets;
    expect(command?.code.startsWith("code --add-mcp '")).toBe(true);
    expect(JSON.parse(lastQuoted(command?.code ?? ""))).toEqual({
      name: "delight",
      type: "http",
      url: URL_,
      headers: { Authorization: `Bearer ${TOKEN}` },
    });
    expect(JSON.parse(config?.code ?? "")).toEqual({
      servers: {
        delight: {
          type: "http",
          url: URL_,
          headers: { Authorization: `Bearer ${TOKEN}` },
        },
      },
    });
  });

  it("gives Gemini CLI and opencode user-wide commands", () => {
    expect(agentSetup("gemini", input).snippets[0]?.code).toBe(
      `gemini mcp add --transport http --scope user delight ${URL_} --header 'Authorization: Bearer ${TOKEN}'`,
    );
    expect(agentSetup("opencode", input).snippets[0]?.code).toBe(
      `opencode mcp add delight --global --url ${URL_} --header 'Authorization=Bearer ${TOKEN}'`,
    );
  });

  it("gives Zed a context_servers entry for its settings file", () => {
    const code = agentSetup("zed", input).snippets[0]?.code ?? "";
    expect(JSON.parse(`{${code}}`)).toEqual({
      context_servers: {
        delight: { url: URL_, headers: { Authorization: `Bearer ${TOKEN}` } },
      },
    });
  });

  it("says Claude Desktop can't reach this computer, but sets up a public address", () => {
    const local = agentSetup("claudeDesktop", input);
    expect(local.unavailable).toMatch(/can't reach Delight/);
    expect(local.snippets).toEqual([]);

    const remote = agentSetup("claudeDesktop", {
      url: "https://delight.example.com/mcp",
      token: TOKEN,
    });
    expect(remote.unavailable).toBeUndefined();
    expect(remote.snippets.map((s) => s.code)).toEqual([
      "https://delight.example.com/mcp",
      `Bearer ${TOKEN}`,
    ]);
  });

  it("gives any other agent the common mcpServers config", () => {
    expect(
      JSON.parse(agentSetup("other", input).snippets[0]?.code ?? ""),
    ).toEqual({
      mcpServers: {
        delight: {
          type: "http",
          url: URL_,
          headers: { Authorization: `Bearer ${TOKEN}` },
        },
      },
    });
  });

  it("writes one prompt any agent can follow", () => {
    const prompt = agentPrompt(input);
    expect(prompt).toContain(`URL: ${URL_}`);
    expect(prompt).toContain(`Header: Authorization: Bearer ${TOKEN}`);
    expect(prompt).toMatch(/Streamable HTTP/);
    expect(prompt).toMatch(/listing Delight's tools/);
    expect(prompt).toMatch(/context tool/);
    expect(prompt).toMatch(/model and reasoning effort/);
  });

  it("quotes shell words only when it has to", () => {
    expect(shellQuote(URL_)).toBe(URL_);
    expect(shellQuote("a b")).toBe("'a b'");
    expect(shellQuote("it's")).toBe(`'it'\\''s'`);
    expect(unquote(shellQuote("it's"))).toBe("it's");
    expect(shellQuote("")).toBe("''");
    expect(shellQuote("$HOME")).toBe("'$HOME'");
  });

  it("tells addresses on this computer or network from public ones", () => {
    expect(isLocalAddress("http://127.0.0.1:7410/mcp")).toBe(true);
    expect(isLocalAddress("http://localhost:7410/mcp")).toBe(true);
    expect(isLocalAddress("http://[::1]:7410/mcp")).toBe(true);
    expect(isLocalAddress("http://192.168.1.20:7410/mcp")).toBe(true);
    expect(isLocalAddress("https://delight.example.com/mcp")).toBe(false);
    expect(isLocalAddress("not a url")).toBe(true);
  });
});
