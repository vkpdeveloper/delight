import { describe, expect, it } from "vitest";
import {
  assignAgentColors,
  clientLabel,
  generateAgentName,
  shortAgentName,
  smoothToward,
} from "./agents";

describe("agent names", () => {
  it("makes a stable two-word name from an id", () => {
    const name = generateAgentName("session-1");
    expect(name.split(" ")).toHaveLength(2);
    expect(generateAgentName("session-1")).toBe(name);
  });

  it("cuts long names to two words and fills in empty ones", () => {
    expect(shortAgentName("Amber Falcon of the North", "x")).toBe(
      "Amber Falcon",
    );
    expect(shortAgentName("  ", "session-1")).toBe(
      generateAgentName("session-1"),
    );
  });
});

describe("clientLabel", () => {
  it("names well-known clients so Codex and Claude are easy to tell apart", () => {
    expect(clientLabel("codex")).toBe("Codex");
    expect(clientLabel("codex-mcp-client")).toBe("Codex");
    expect(clientLabel("Claude")).toBe("Claude");
    expect(clientLabel("claudeCode")).toBe("Claude Code");
    expect(clientLabel("vscode")).toBe("VS Code");
  });

  it("shows other clients as given, kept short", () => {
    expect(clientLabel("Zed")).toBe("Zed");
    expect(clientLabel("A very long client name here")).toBe(
      "A very long cli…",
    );
    expect(clientLabel(undefined)).toBeNull();
    expect(clientLabel(" ")).toBeNull();
  });
});

describe("assignAgentColors", () => {
  it("keeps chosen colors and gives everyone else a different one", () => {
    const agents = [
      { id: "a", color: 1 as const },
      { id: "b" },
      { id: "c" },
      { id: "d" },
      { id: "e" },
      { id: "f" },
    ];
    const colors = assignAgentColors(agents);
    expect(colors.get("a")).toBe(1);
    expect(new Set(colors.values()).size).toBe(6);
  });

  it("keeps an agent's earlier color while it is free", () => {
    const first = assignAgentColors([{ id: "x" }]);
    const again = assignAgentColors([{ id: "y" }, { id: "x" }], first);
    expect(again.get("x")).toBe(first.get("x"));
    expect(again.get("y")).not.toBe(again.get("x"));
  });
});

describe("smoothToward", () => {
  it("glides toward the target without passing it", () => {
    const start = { x: 0, y: 0 };
    const target = { x: 100, y: 50 };
    const step = smoothToward(start, target, 16);
    expect(step.x).toBeGreaterThan(0);
    expect(step.x).toBeLessThan(100);
    expect(step.y).toBeGreaterThan(0);
    const later = smoothToward(start, target, 2000);
    expect(later.x).toBeCloseTo(100, 3);
    expect(smoothToward(start, target, 0)).toEqual(start);
  });
});
