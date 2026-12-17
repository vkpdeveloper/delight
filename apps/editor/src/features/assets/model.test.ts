import { describe, expect, it } from "vitest";
import { fixtureLibrary } from "@/features/library/fixtures";
import {
  duplicateOf,
  fontRows,
  fontStatusText,
  formatBytes,
  referencedFamilies,
} from "./model";

describe("fontRows", () => {
  it("flags restricted, unknown and missing fonts with their fallback", () => {
    const rows = fontRows(fixtureLibrary());
    expect(
      rows.map((row) => [row.family, row.status, row.fallback, row.usedBy]),
    ).toEqual([
      ["Halcyon Serif", "missing", undefined, ["font.display"]],
      ["Atlas Grotesk", "restricted", "Inter", ["font.brand"]],
      ["Mystery Sans", "unknown", undefined, []],
      ["Inter", "embedded", undefined, ["font.sans"]],
    ]);
    expect(rows.map(fontStatusText)).toEqual([
      "No font file is in the library, so exports use the browser's default font.",
      "Its license doesn't allow embedding, so exports use Inter.",
      "Its license is unknown, so it isn't embedded and exports use the browser's default font.",
      "Embedded in exports.",
    ]);
  });

  it("counts families named inside type styles", () => {
    const library = fixtureLibrary();
    const typeBody = library.variables.find(
      (variable) => variable.name === "type.body",
    );
    const value = typeBody ? Object.values(typeBody.values)[0] : undefined;
    if (value?.kind === "typography") {
      value.fontFamily = { kind: "string", value: "inter" };
    }
    expect(referencedFamilies(library.variables).get("Inter")).toEqual([
      "font.sans",
      "type.body",
    ]);
  });
});

describe("helpers", () => {
  it("formats sizes", () => {
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(98_400)).toBe("96 KB");
    expect(formatBytes(1_700_000)).toBe("1.6 MB");
  });

  it("finds a duplicate by content hash", () => {
    const library = fixtureLibrary();
    const [hero] = library.assets;
    expect(
      hero &&
        duplicateOf(library, { ...hero, id: "ast_newupload1", name: "Copy" })
          ?.id,
    ).toBe("ast_heroimage");
  });
});
