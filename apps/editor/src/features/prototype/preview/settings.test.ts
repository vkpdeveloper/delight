import { describe, expect, it } from "vitest";
import { DEFAULT_SETTINGS, parseSettings } from "./settings";

describe("parseSettings", () => {
  it("starts from the defaults", () => {
    expect(parseSettings(null)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings("not json")).toEqual(DEFAULT_SETTINGS);
  });

  it("keeps what it can read and drops the rest", () => {
    const settings = parseSettings(
      JSON.stringify({
        device: { kind: "preset", id: "pixel-9" },
        scaleMode: "huge",
        hints: true,
        background: "dark",
      }),
    );
    expect(settings.device).toEqual({ kind: "preset", id: "pixel-9" });
    expect(settings.scaleMode).toBe("fit");
    expect(settings.hints).toBe(true);
    expect(settings.background).toBe("dark");
  });

  it("forgets a device that no longer exists and clamps custom sizes", () => {
    expect(
      parseSettings(JSON.stringify({ device: { kind: "preset", id: "gone" } }))
        .device,
    ).toEqual({ kind: "design" });
    expect(
      parseSettings(
        JSON.stringify({ device: { kind: "custom", width: 1, height: 1e9 } }),
      ).device,
    ).toEqual({ kind: "custom", width: 240, height: 4320 });
  });
});
