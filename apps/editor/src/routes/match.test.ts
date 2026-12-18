import { describe, expect, it } from "vitest";
import { HOME_PATH, matchRoute } from "./match";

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

  it("opens the stand-in editor only at /stand-in", () => {
    expect(matchRoute("/stand-in")).toEqual({ kind: "stand-in" });
    expect(matchRoute("/stand-in/")).toEqual({ kind: "stand-in" });
  });

  it("sends unknown addresses and unreadable project links home", () => {
    expect(matchRoute("/p/not-a-project")).toEqual({ kind: "start" });
    expect(matchRoute("/somewhere")).toEqual({ kind: "start" });
  });

  it("opens the projects home at / and /start", () => {
    expect(matchRoute("/")).toEqual({ kind: "start" });
    expect(matchRoute(HOME_PATH)).toEqual({ kind: "start" });
    expect(matchRoute("/start")).toEqual({ kind: "start" });
  });
});
