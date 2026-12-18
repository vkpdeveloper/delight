import { describe, expect, it } from "vitest";
import {
  AGENT_BRANDS,
  agentBrandFromClientName,
  agentBrandLabel,
  agentBrandOf,
} from "./brands";

describe("agentBrandOf", () => {
  it("follows the client kind the agent connected as", () => {
    expect(agentBrandOf("claudeCode")).toBe("claudeCode");
    expect(agentBrandOf("codex")).toBe("codex");
    expect(agentBrandOf("cursor")).toBe("cursor");
    expect(agentBrandOf("claude")).toBe("claude");
    expect(agentBrandOf("gemini")).toBe("gemini");
  });

  it("shows VS Code agents as GitHub Copilot", () => {
    expect(agentBrandOf("vscode", "Visual Studio Code")).toBe("copilot");
  });

  it("names other clients from the name they sent", () => {
    expect(agentBrandOf("other", "antigravity")).toBe("antigravity");
    expect(agentBrandOf("other", "opencode")).toBe("opencode");
    expect(agentBrandOf("other", "Zed")).toBe("zed");
    expect(agentBrandOf("other", "junie-mcp")).toBe("junie");
    expect(agentBrandOf("other", "Roo Code")).toBe("rooCode");
    expect(agentBrandOf("other", "Cline")).toBe("cline");
    expect(agentBrandOf("other", "kiro-cli")).toBe("kiro");
    expect(agentBrandOf("other", "amp")).toBe("amp");
    expect(agentBrandOf("other", "windsurf-client")).toBe("windsurf");
    expect(agentBrandOf("other", "github-copilot")).toBe("copilot");
    expect(agentBrandOf(undefined, "my-own-agent")).toBe("other");
  });

  it("doesn't read words that only contain a tool's name", () => {
    expect(agentBrandFromClientName("example-client")).toBe("other");
    expect(agentBrandFromClientName("brazed")).toBe("other");
    expect(agentBrandFromClientName("github-actions-agent")).toBe("other");
  });
});

describe("agentBrandLabel", () => {
  it("gives every brand the name people use", () => {
    expect(agentBrandLabel("claudeCode")).toBe("Claude Code");
    expect(agentBrandLabel("copilot")).toBe("GitHub Copilot");
    expect(agentBrandLabel("other")).toBe("Agent");
    for (const brand of AGENT_BRANDS) {
      expect(agentBrandLabel(brand)).not.toBe("");
    }
  });
});
