import { describe, expect, it } from "vitest";
import { amberFalcon, NOW, overviewFixture } from "./fixtures";
import {
  artboardCount,
  canOpen,
  columnsOf,
  editedAt,
  editLine,
  filterRows,
  homeRows,
  isMoveKey,
  locateCandidates,
  moveIndex,
  nextProjectName,
  relativeTime,
  type StartRow,
  sortRows,
  startRows,
  statusMessage,
} from "./model";

describe("start rows", () => {
  it("lists recents first and each other file once", () => {
    const { recents, others } = startRows(overviewFixture());
    expect(recents.map((row) => row.fileName)).toEqual([
      "atom.delight",
      "moved.delight",
    ]);
    expect(others.map((row) => row.fileName)).toEqual([
      "future.delight",
      "moved-here.delight",
    ]);
    expect(others[0]?.name).toBe("future");
  });

  it("still lists a folder file that now holds another project", () => {
    const overview = overviewFixture();
    overview.files = overview.files.map((file) =>
      file.fileName === "atom.delight"
        ? { ...file, projectId: "prj_someoneelse" }
        : file,
    );
    const { others } = startRows(overview);
    expect(others.map((row) => row.fileName)).toContain("atom.delight");
  });

  it("finds the file that holds a missing recent's project", () => {
    const overview = overviewFixture();
    const missing = startRows(overview).recents[1];
    if (!missing) throw new Error("fixture changed");
    expect(
      locateCandidates(overview, missing).map((file) => file.fileName),
    ).toEqual(["moved-here.delight"]);
  });

  it("opens only ready files and explains the rest", () => {
    expect(canOpen("ready")).toBe(true);
    expect(canOpen("newerFormat")).toBe(false);
    expect(statusMessage({ status: "newerFormat" })).toMatch(/newer version/);
    expect(statusMessage({ status: "ready" })).toBeUndefined();
    // A raw database error stays out of the card.
    expect(
      statusMessage({
        status: "unreadable",
        message:
          "Delight couldn't read this file: database disk image is malformed",
      }),
    ).toBe("Delight couldn't read this file.");
    expect(
      statusMessage({
        status: "missing",
        message:
          "This file now holds another project. Locate where this one went.",
      }),
    ).toBe("This file now holds another project. Locate where this one went.");
  });
});

describe("names and times", () => {
  it("suggests a free Untitled name", () => {
    const overview = overviewFixture();
    expect(nextProjectName(overview)).toBe("Untitled");
    overview.files.push({
      fileName: "untitled.delight",
      status: "ready",
      name: "Untitled",
      bytes: 1,
      open: false,
    });
    expect(nextProjectName(overview)).toBe("Untitled 2");
  });

  it("says how long ago", () => {
    expect(relativeTime("2026-12-18T11:59:40Z", NOW)).toBe("just now");
    expect(relativeTime("2026-12-18T11:55:00Z", NOW)).toBe("5 min ago");
    expect(relativeTime("2026-12-18T09:00:00Z", NOW)).toBe("3 h ago");
    expect(relativeTime("2026-12-17T09:00:00Z", NOW)).toBe("yesterday");
    expect(relativeTime(undefined, NOW)).toBe("");
  });
});

describe("projects home", () => {
  it("shows each recent with what its file in the folder says", () => {
    const { recent, all } = homeRows(overviewFixture());
    expect(recent.map((row) => row.fileName)).toEqual([
      "atom.delight",
      "moved.delight",
    ]);
    const atom = recent[0];
    expect(atom?.cover?.name).toBe("Billing");
    expect(atom?.revision).toBe("1.42.3");
    expect(atom?.lastEdit?.actor.displayName).toBe("Amber Falcon");
    // The moved recent has no file, so nothing to draw.
    expect(recent[1]?.cover).toBeUndefined();
    expect(recent[1]?.status).toBe("missing");

    expect(all.map((row) => row.fileName)).toEqual([
      "atom.delight",
      "moved-here.delight",
      "future.delight",
    ]);
    // Opened times come from recents, matched by file and project.
    expect(all[0]?.openedAt).toBe("2026-12-18T11:55:00Z");
    expect(all[1]?.openedAt).toBeUndefined();
  });

  it("does not show a recent's cover when its file now holds another project", () => {
    const overview = overviewFixture();
    overview.files = overview.files.map((file) =>
      file.fileName === "atom.delight"
        ? { ...file, projectId: "prj_someoneelse" }
        : file,
    );
    const { recent, all } = homeRows(overview);
    expect(recent[0]?.cover).toBeUndefined();
    expect(all[0]?.openedAt).toBeUndefined();
  });

  it("takes the last edit's time over the file's", () => {
    const row: StartRow = {
      key: "file:a.delight",
      fileName: "a.delight",
      name: "A",
      status: "ready",
      open: false,
      recent: false,
      updatedAt: "2026-12-18T10:00:00Z",
    };
    expect(editedAt(row)).toBe("2026-12-18T10:00:00Z");
    expect(
      editedAt({
        ...row,
        lastEdit: { actor: amberFalcon, at: "2026-12-18T11:00:00Z" },
      }),
    ).toBe("2026-12-18T11:00:00Z");
  });

  it("says who edited last and when", () => {
    const { recent, all } = homeRows(overviewFixture());
    const atom = recent[0] as StartRow;
    expect(editLine(atom, NOW)).toEqual({
      actor: amberFalcon,
      text: "edited 10 min ago",
    });
    const future = all[2] as StartRow;
    expect(editLine(future, NOW)).toEqual({ text: "" });
    const moved = recent[1] as StartRow;
    expect(editLine(moved, NOW)).toEqual({ text: "Opened yesterday" });
    expect(
      editLine({ ...future, updatedAt: "2026-12-18T09:00:00Z" }, NOW),
    ).toEqual({ text: "Edited 3 h ago" });
  });

  it("counts artboards", () => {
    const { all } = homeRows(overviewFixture());
    expect(artboardCount(all[0] as StartRow)).toBe("3 artboards");
    expect(artboardCount({ ...(all[0] as StartRow), artboards: 1 })).toBe(
      "1 artboard",
    );
    expect(artboardCount(all[2] as StartRow)).toBeUndefined();
  });
});

describe("sorting and search", () => {
  const rows = (): StartRow[] => {
    const base = {
      status: "ready" as const,
      open: false,
      recent: false,
    };
    return [
      {
        ...base,
        key: "b",
        fileName: "b.delight",
        name: "Billing 10",
        updatedAt: "2026-12-18T09:00:00Z",
      },
      {
        ...base,
        key: "a",
        fileName: "a.delight",
        name: "Billing 2",
        openedAt: "2026-12-18T11:00:00Z",
        updatedAt: "2026-12-17T09:00:00Z",
      },
      {
        ...base,
        key: "c",
        fileName: "c.delight",
        name: "atlas",
        lastEdit: { actor: amberFalcon, at: "2026-12-18T11:30:00Z" },
      },
      { ...base, key: "d", fileName: "d.delight", name: "Zed" },
    ];
  };

  it("sorts by name with numbers in order, ignoring case", () => {
    expect(sortRows(rows(), "name").map((row) => row.name)).toEqual([
      "atlas",
      "Billing 2",
      "Billing 10",
      "Zed",
    ]);
  });

  it("sorts by last edit, newest first, undated last", () => {
    expect(sortRows(rows(), "edited").map((row) => row.key)).toEqual([
      "c",
      "b",
      "a",
      "d",
    ]);
  });

  it("sorts by last opened, then by last edit", () => {
    expect(sortRows(rows(), "opened").map((row) => row.key)).toEqual([
      "a",
      "c",
      "b",
      "d",
    ]);
  });

  it("does not change the rows it is given", () => {
    const given = rows();
    sortRows(given, "name");
    expect(given.map((row) => row.key)).toEqual(["b", "a", "c", "d"]);
  });

  it("finds rows that hold every word, by name, file or last editor", () => {
    expect(filterRows(rows(), "billing").map((row) => row.key)).toEqual([
      "b",
      "a",
    ]);
    expect(filterRows(rows(), "  BILLING   10 ").map((row) => row.key)).toEqual(
      ["b"],
    );
    expect(filterRows(rows(), "d.delight").map((row) => row.key)).toEqual([
      "d",
    ]);
    expect(filterRows(rows(), "amber").map((row) => row.key)).toEqual(["c"]);
    expect(filterRows(rows(), "")).toHaveLength(4);
    expect(filterRows(rows(), "nothing here")).toEqual([]);
  });
});

describe("moving between cards", () => {
  it("knows the keys that move", () => {
    expect(isMoveKey("ArrowDown")).toBe(true);
    expect(isMoveKey("Home")).toBe(true);
    expect(isMoveKey("Enter")).toBe(false);
  });

  it("moves across and down a grid of seven cards, three wide", () => {
    expect(moveIndex(0, "ArrowRight", 7, 3)).toBe(1);
    expect(moveIndex(6, "ArrowRight", 7, 3)).toBe(6);
    expect(moveIndex(0, "ArrowLeft", 7, 3)).toBe(0);
    expect(moveIndex(1, "ArrowDown", 7, 3)).toBe(4);
    // From the middle row to the short last row's only card.
    expect(moveIndex(5, "ArrowDown", 7, 3)).toBe(6);
    // On the last row, down stays put.
    expect(moveIndex(6, "ArrowDown", 7, 3)).toBe(6);
    expect(moveIndex(4, "ArrowUp", 7, 3)).toBe(1);
    expect(moveIndex(1, "ArrowUp", 7, 3)).toBe(1);
    expect(moveIndex(4, "Home", 7, 3)).toBe(0);
    expect(moveIndex(1, "End", 7, 3)).toBe(6);
  });

  it("moves one at a time in a list", () => {
    expect(moveIndex(2, "ArrowDown", 4, 1)).toBe(3);
    expect(moveIndex(2, "ArrowUp", 4, 1)).toBe(1);
    expect(moveIndex(3, "ArrowDown", 4, 1)).toBe(3);
  });

  it("has nowhere to go in an empty list", () => {
    expect(moveIndex(0, "ArrowDown", 0, 3)).toBe(-1);
  });

  it("counts the columns from where the cards sit", () => {
    expect(columnsOf([10, 10, 10, 250, 250])).toBe(3);
    expect(columnsOf([10, 11, 260])).toBe(2);
    expect(columnsOf([0, 0, 0])).toBe(3);
    expect(columnsOf([])).toBe(1);
  });
});
