import { describe, expect, it } from "vitest";
import {
  agentPrompt,
  SUPPORTED_AGENTS,
  TOKEN_PLACEHOLDER,
  tokenName,
} from "./agent-setup";

const URL_ = "http://127.0.0.1:7410/mcp";
const TOKEN = `dlt_${"0123456789abcdef".repeat(4)}`;

describe("agentPrompt", () => {
  it("gives the agent everything it needs to add Delight itself", () => {
    const prompt = agentPrompt({ url: URL_, token: TOKEN });
    expect(prompt).toMatch(
      /^Add the Delight MCP server to your own MCP settings/,
    );
    expect(prompt).toContain("- Name: delight");
    expect(prompt).toContain(`- Transport: Streamable HTTP (type "http")`);
    expect(prompt).toContain(`- URL: ${URL_}`);
    expect(prompt).toContain(`- Header: Authorization: Bearer ${TOKEN}`);
    expect(prompt).toContain("Add it for my user so it works in every project");
    expect(prompt).toContain("keep the servers that are already there");
    expect(prompt).toContain("listing Delight's tools");
  });

  it("holds a placeholder until there's a token", () => {
    const prompt = agentPrompt({ url: URL_, token: null });
    expect(prompt).toContain(
      `- Header: Authorization: Bearer ${TOKEN_PLACEHOLDER}`,
    );
    expect(prompt).not.toContain("dlt_");
  });

  it("doesn't ask about reasoning", () => {
    expect(agentPrompt({ url: URL_, token: TOKEN })).not.toMatch(/reasoning/i);
  });
});

describe("SUPPORTED_AGENTS", () => {
  it("lists the agents that add their own MCP servers, most used first", () => {
    expect(SUPPORTED_AGENTS.map((agent) => agent.label)).toEqual([
      "Claude Code",
      "Codex",
      "Cursor",
      "GitHub Copilot",
      "Antigravity",
      "OpenCode",
      "Junie",
    ]);
  });
});

describe("tokenName", () => {
  it("dates the token so tokens tell apart", () => {
    expect(tokenName(new Date(2026, 11, 18, 18, 40))).toBe(
      "Agent, Dec 18, 6:40 PM",
    );
  });
});
