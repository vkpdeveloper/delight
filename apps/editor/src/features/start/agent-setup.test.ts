import { describe, expect, it } from "vitest";
import {
  agentPrompt,
  agentPromptParts,
  SUPPORTED_AGENTS,
  tokenName,
} from "./agent-setup";

const URL_ = "http://127.0.0.1:7410/mcp";
const TOKEN = `dlt_${"0123456789abcdef".repeat(4)}`;

describe("agentPrompt", () => {
  it("gives the agent everything it needs to add Delight itself", () => {
    const prompt = agentPrompt(URL_, TOKEN);
    expect(prompt).toMatch(
      /^Add the Delight MCP server to your own MCP settings/,
    );
    expect(prompt).toContain("- Name: delight");
    expect(prompt).toContain(`- Transport: Streamable HTTP (type "http")`);
    expect(prompt).toContain(`- URL: ${URL_}`);
    expect(prompt).toContain(`\n- Header: Authorization: Bearer ${TOKEN}\n\n`);
    expect(prompt).toContain("Add it for my user so it works in every project");
    expect(prompt).toContain("keep the servers that are already there");
    expect(prompt).toMatch(/listing Delight's tools\.$/);
  });

  it("splits around the token, so the dialog can put a link there", () => {
    const { before, after } = agentPromptParts(URL_);
    expect(before).toMatch(/Authorization: Bearer $/);
    expect(after).toMatch(/^\n\nUse your own command/);
    expect(`${before}${TOKEN}${after}`).toBe(agentPrompt(URL_, TOKEN));
  });

  it("doesn't ask about reasoning", () => {
    expect(agentPrompt(URL_, TOKEN)).not.toMatch(/reasoning/i);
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
