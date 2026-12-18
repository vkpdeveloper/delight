import { AGENT_COLORS } from "@delight/protocol";
import { describe, expect, test } from "vitest";
import {
  actorDetailRows,
  formatActivityLine,
  formatCursorLine,
  formatWriteLine,
  readableTextColor,
} from "./actor-text";
import { amberFalcon, cobaltHeron, mayaChen } from "./fixtures";

describe("accessible names for agents", () => {
  test("start with the name and client a person sees", () => {
    expect(formatActivityLine(amberFalcon, "writing")).toBe(
      "Amber Falcon, Codex · writing",
    );
    expect(formatActivityLine(mayaChen, "reading")).toBe("Maya Chen · reading");
  });

  test("keep a cursor's visible name and write label together", () => {
    expect(formatWriteLine(amberFalcon, "writing", "Setting the title")).toBe(
      "Amber Falcon, Codex: Setting the title, writing",
    );
  });
});

describe("an agent's tool and model", () => {
  test("a cursor's name gives the tool and the model as people say them", () => {
    expect(formatCursorLine(amberFalcon, "writing")).toBe(
      "Amber Falcon, Codex, GPT-6.3 Astra · writing",
    );
    expect(formatCursorLine(cobaltHeron, "writing", "Setting the title")).toBe(
      "Cobalt Heron, Claude Code, Claude Sonnet 4.5: Setting the title, writing",
    );
    expect(formatCursorLine(mayaChen, "reading")).toBe("Maya Chen · reading");
  });

  test("details hold the tool and model, never a version or the effort", () => {
    expect(actorDetailRows(amberFalcon)).toEqual([
      { term: "Tool", value: "Codex" },
      { term: "Model", value: "GPT-6.3 Astra" },
    ]);
  });
});

describe("text on an agent's color", () => {
  test("reaches 4.5:1 on every agent color", () => {
    expect(
      AGENT_COLORS.map((color) => [color, readableTextColor(color)]),
    ).toEqual(
      AGENT_COLORS.map((color) => [
        color,
        color === "#d6409f"
          ? "#000000"
          : ["#3e63dd", "#8e4ec6", "#ab6400", "#6e56cf"].includes(color)
            ? "#ffffff"
            : "#161615",
      ]),
    );
  });
});
