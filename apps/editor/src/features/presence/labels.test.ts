import { describe, expect, test } from "vitest";
import { LABEL_GAP, stackLabels } from "./labels";

describe("stackLabels", () => {
  test("labels far apart keep their place", () => {
    const offsets = stackLabels([
      { id: "a", x: 0, y: 0, width: 100, height: 22 },
      { id: "b", x: 400, y: 0, width: 100, height: 22 },
    ]);
    expect(offsets.get("a")).toBe(0);
    expect(offsets.get("b")).toBe(0);
  });

  test("overlapping labels stack below each other", () => {
    const offsets = stackLabels([
      { id: "b", x: 10, y: 4, width: 120, height: 38 },
      { id: "a", x: 0, y: 0, width: 120, height: 22 },
      { id: "c", x: 20, y: 8, width: 120, height: 22 },
    ]);
    expect(offsets.get("a")).toBe(0);
    expect(offsets.get("b")).toBe(22 + LABEL_GAP - 4);
    expect(offsets.get("c")).toBe(22 + LABEL_GAP + 38 + LABEL_GAP - 8);
  });
});
