import { describe, expect, it } from "vitest";
import { standInData } from "@/data/stand-in";
import { visibleLayerRows } from "@/panels/layer-rows";

const settings = standInData.pages[0];
const roots = settings?.artboards ?? [];

describe("visibleLayerRows", () => {
  it("shows only the top level when nothing is open", () => {
    const rows = visibleLayerRows(roots, new Set());
    expect(rows.every((row) => row.depth === 0)).toBe(true);
    expect(rows.map((row) => row.node.name)).toContain("Billing");
    expect(rows[0]?.posInSet).toBe(1);
    expect(rows[0]?.setSize).toBe(rows.length);
  });

  it("opens the branches that are expanded", () => {
    const rows = visibleLayerRows(roots, new Set(["ab-billing"]));
    const billing = rows.find((row) => row.node.id === "ab-billing");
    expect(billing?.expanded).toBe(true);
    expect(rows.some((row) => row.parentId === "ab-billing")).toBe(true);
  });

  it("shows only matching branches when searching, opened", () => {
    const rows = visibleLayerRows(roots, new Set(), "invoice row");
    const names = rows.map((row) => row.node.name);
    expect(names).toContain("Billing");
    expect(names).toContain("Invoice list");
    expect(names.filter((name) => name === "Invoice row")).toHaveLength(3);
    expect(names).not.toContain("Profile");
    expect(names).not.toContain("Payment method");
    for (const row of rows) {
      if (row.hasChildren) expect(row.expanded).toBe(true);
    }
  });

  it("returns nothing when no layer matches", () => {
    expect(visibleLayerRows(roots, new Set(), "zzzz")).toEqual([]);
  });
});
