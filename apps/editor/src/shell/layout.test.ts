import { describe, expect, it } from "vitest";
import { layoutFor } from "@/shell/layout";

describe("layoutFor", () => {
  it("keeps a wide window full", () => {
    expect(layoutFor(1440, false)).toBe("full");
    expect(layoutFor(1024, true)).toBe("full");
  });

  it("treats a narrow window with a mouse as an agent pane", () => {
    expect(layoutFor(800, false)).toBe("pane");
    expect(layoutFor(480, false)).toBe("pane");
    expect(layoutFor(420, false)).toBe("pane");
  });

  it("treats a narrow touch screen as a phone", () => {
    expect(layoutFor(480, true)).toBe("phone");
    expect(layoutFor(639, true)).toBe("phone");
    expect(layoutFor(640, true)).toBe("pane");
  });

  it("treats any window under 420px as a phone", () => {
    expect(layoutFor(419, false)).toBe("phone");
    expect(layoutFor(390, false)).toBe("phone");
    expect(layoutFor(390, true)).toBe("phone");
  });
});
