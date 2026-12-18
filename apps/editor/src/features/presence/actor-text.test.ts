import { describe, expect, test } from "vitest";
import { formatActivityLine, formatWriteLine } from "./actor-text";
import { amberFalcon, mayaChen } from "./fixtures";

describe("accessible names for agents", () => {
  test("start with the name a person sees, then the client in parentheses", () => {
    expect(formatActivityLine(amberFalcon, "writing")).toBe(
      "Amber Falcon (Codex) · writing",
    );
    expect(formatActivityLine(mayaChen, "reading")).toBe("Maya Chen · reading");
  });

  test("keep a cursor's visible name and write label together", () => {
    expect(formatWriteLine(amberFalcon, "writing", "Setting the title")).toBe(
      "Amber Falcon (Codex): Setting the title (writing)",
    );
  });
});
