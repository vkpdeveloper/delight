import { describe, expect, it } from "vitest";
import { searchSource } from "./fixtures";
import { buildSearchIndex, searchIndex } from "./search";

const index = buildSearchIndex(searchSource);

function keys(query: string, limit?: number): string[] {
  return searchIndex(index, query, limit).results.map((result) => result.key);
}

describe("project search", () => {
  it("finds pages, artboards, layers, text and components", () => {
    expect(keys("home")).toEqual(["page:pg_home0001", "node:n_title001"]);
    expect(keys("cart")).toEqual(["artboard:ab_cart00001"]);
    expect(keys("start")).toEqual(["node:n_cta00001"]);
    // The instance matches by its component's name, exactly.
    expect(keys("button")).toEqual([
      "component:cmp_button001",
      "node:n_cta00001",
      "artboard:ab_button001",
    ]);
  });

  it("ranks exact, then prefix, then word start, then anywhere", () => {
    // "Checkout" (page, exact) before "Start checkout" (layer, word start).
    expect(keys("checkout")).toEqual(["page:pg_checkout1", "node:n_cta00001"]);
  });

  it("shows the page and artboard of every result", () => {
    const [title] = searchIndex(index, "welcome").results;
    expect(title).toMatchObject({
      kind: "text",
      label: "Title",
      pageName: "Home",
      artboardName: "Desktop",
      inContent: true,
      link: {
        projectId: "prj_delight01",
        pageId: "pg_home0001",
        artboardId: "ab_desktop01",
        nodeIds: ["n_title001"],
      },
    });
    const [page] = searchIndex(index, "components").results;
    expect(page).toMatchObject({ kind: "page", pageName: "Components" });
    expect(page.link).toEqual({
      projectId: "prj_delight01",
      pageId: "pg_library01",
      nodeIds: [],
    });
  });

  it("collapses whitespace and cuts long text to a snippet", () => {
    const [title] = searchIndex(index, "your home").results;
    expect(title.highlight).toEqual({
      text: "Welcome back to your home",
      start: 16,
      end: 25,
    });
    const [summary] = searchIndex(index, "within").results;
    expect(summary.label).toBe(
      "Your order ships in two days. Returns are free within thirty days of delivery, no questions asked.",
    );
    const { text, start, end } = summary.highlight;
    expect(text.startsWith("…")).toBe(true);
    expect(text.endsWith("…")).toBe(true);
    expect(text.slice(start, end)).toBe("within");
  });

  it("skips orphans and components with no specimen", () => {
    expect(keys("lost")).toEqual([]);
    expect(keys("badge")).toEqual([]);
  });

  it("limits results but counts them all", () => {
    const all = searchIndex(index, "o");
    expect(all.total).toBeGreaterThan(2);
    const some = searchIndex(index, "o", 2);
    expect(some.results).toHaveLength(2);
    expect(some.total).toBe(all.total);
    expect(searchIndex(index, "   ").total).toBe(0);
  });
});
