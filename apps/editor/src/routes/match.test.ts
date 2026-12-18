import { describe, expect, it } from "vitest";
import { matchRoute } from "./match";

describe("matchRoute", () => {
  it("opens a live project from a design link", () => {
    expect(
      matchRoute("/p/prj_atom0000001", "?artboard=ab_profile0001"),
    ).toEqual({ kind: "project", projectId: "prj_atom0000001" });
  });

  it("still opens the project when the query is unreadable", () => {
    expect(matchRoute("/p/prj_atom0000001", "?node=nope")).toEqual({
      kind: "project",
      projectId: "prj_atom0000001",
    });
  });

  it("opens the render page the runtime draws in", () => {
    expect(matchRoute("/render")).toEqual({ kind: "render" });
  });

  it("opens the stand-in editor everywhere else", () => {
    expect(matchRoute("/")).toEqual({ kind: "stand-in" });
    expect(matchRoute("/p/not-a-project")).toEqual({ kind: "stand-in" });
  });

  it("opens the start screen at /start, and at / when asked", () => {
    expect(matchRoute("/start")).toEqual({ kind: "start" });
    expect(matchRoute("/", "", "start")).toEqual({ kind: "start" });
    expect(matchRoute("/stand-in", "", "start")).toEqual({ kind: "stand-in" });
  });
});
