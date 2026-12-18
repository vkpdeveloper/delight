import { describe, expect, it } from "vitest";
import { fixtureArtboards, fixturePages, fixturePresence } from "./fixtures";
import {
  createPageOp,
  duplicatePageOp,
  filterPages,
  movePageOp,
  needsConfirmation,
  nextPageName,
  pageAfterDelete,
  pageImpact,
  placePageOp,
  sortPages,
} from "./model";

describe("pages model", () => {
  it("sorts pages by order", () => {
    const shuffled = [fixturePages[2], fixturePages[0], fixturePages[1]];
    expect(sortPages(shuffled).map((page) => page.name)).toEqual([
      "Home",
      "Checkout",
      "Scratch",
    ]);
  });

  it("filters pages by name, ignoring case", () => {
    expect(filterPages(fixturePages, "CHECK").map((page) => page.id)).toEqual([
      "pg_checkout1",
    ]);
    expect(filterPages(fixturePages, "  ")).toHaveLength(3);
  });

  it("lists the artboards and each editor once for a delete", () => {
    const impact = pageImpact("pg_home0001", fixtureArtboards, fixturePresence);
    expect(impact.artboards.map((artboard) => artboard.name)).toEqual([
      "Desktop",
      "Mobile",
    ]);
    expect(impact.editors.map((state) => state.actor.displayName)).toEqual([
      "Cobalt Heron",
      "Amber Falcon",
    ]);
    expect(needsConfirmation(impact)).toBe(true);
    expect(
      needsConfirmation(
        pageImpact("pg_empty001", fixtureArtboards, fixturePresence),
      ),
    ).toBe(false);
  });

  it("names a new page after the last free number", () => {
    expect(nextPageName(fixturePages)).toBe("Page 4");
    expect(
      nextPageName([
        ...fixturePages,
        { id: "pg_page0004", name: "Page 4", order: "a3" },
      ]),
    ).toBe("Page 5");
  });

  it("builds page ops", () => {
    expect(createPageOp("pg_new00001", "Page 4", "pg_home0001")).toEqual({
      op: "createPage",
      id: "pg_new00001",
      name: "Page 4",
      position: { kind: "after", siblingId: "pg_home0001" },
    });
    expect(createPageOp("pg_new00001", "Page 4")).toEqual({
      op: "createPage",
      id: "pg_new00001",
      name: "Page 4",
      position: { kind: "end" },
    });
    expect(movePageOp(fixturePages, "pg_checkout1", -1)).toEqual({
      op: "movePage",
      pageId: "pg_checkout1",
      position: { kind: "before", siblingId: "pg_home0001" },
    });
    expect(movePageOp(fixturePages, "pg_home0001", -1)).toBeUndefined();
    expect(movePageOp(fixturePages, "pg_empty001", 1)).toBeUndefined();
    expect(placePageOp("pg_home0001", "pg_home0001", "after")).toBeUndefined();
    expect(duplicatePageOp(fixturePages[0], "pg_copy0001")).toEqual({
      op: "duplicatePage",
      pageId: "pg_home0001",
      id: "pg_copy0001",
      name: "Home copy",
    });
  });

  it("opens the next page after a delete, else the previous", () => {
    expect(pageAfterDelete(fixturePages, "pg_home0001")).toBe("pg_checkout1");
    expect(pageAfterDelete(fixturePages, "pg_empty001")).toBe("pg_checkout1");
    expect(pageAfterDelete(fixturePages.slice(0, 1), "pg_home0001")).toBe(
      undefined,
    );
  });
});
