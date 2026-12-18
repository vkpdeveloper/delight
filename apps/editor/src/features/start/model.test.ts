import { describe, expect, it } from "vitest";
import { NOW, overviewFixture } from "./fixtures";
import {
  canOpen,
  locateCandidates,
  nextProjectName,
  relativeTime,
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
