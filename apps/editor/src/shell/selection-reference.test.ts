import { describe, expect, it } from "vitest";
import { standInData } from "@/data/stand-in";
import {
  linkNamesSelection,
  selectionReference,
} from "@/shell/selection-reference";

const ORIGIN = "http://127.0.0.1:7410";

function at(pathname: string, search = "") {
  return { origin: ORIGIN, pathname, search };
}

describe("linkNamesSelection", () => {
  it("matches a link that names exactly the selected layers", () => {
    const link = {
      projectId: "prj_atom0000001",
      artboardId: "ab_profile0001",
      nodeIds: ["n_profilebtn01"],
    };
    expect(linkNamesSelection(link, ["n_profilebtn01"])).toBe(true);
    expect(linkNamesSelection(link, ["ab_profile0001"])).toBe(false);
    expect(linkNamesSelection(link, ["n_profilename1"])).toBe(false);
    expect(linkNamesSelection(link, [])).toBe(false);
  });

  it("matches a link to a selected artboard", () => {
    const link = {
      projectId: "prj_atom0000001",
      artboardId: "ab_profile0001",
      nodeIds: [],
    };
    expect(linkNamesSelection(link, ["ab_profile0001"])).toBe(true);
  });
});

describe("selectionReference", () => {
  it("is null with nothing selected", () => {
    expect(
      selectionReference({
        data: standInData,
        pageId: "page-settings",
        selection: [],
        location: at("/"),
      }),
    ).toBeNull();
  });

  it("places one layer in its artboard", () => {
    const reference = selectionReference({
      data: standInData,
      pageId: "page-settings",
      selection: ["profile-save"],
      location: at("/"),
    });
    expect(reference?.summary).toBe("Save in Profile");
    expect(reference?.link).toEqual({
      projectId: "prj-atom",
      pageId: "page-settings",
      artboardId: "ab-profile",
      nodeIds: ["profile-save"],
    });
    expect(reference?.url).toBe(
      `${ORIGIN}/p/prj-atom?page=page-settings&artboard=ab-profile&node=profile-save`,
    );
  });

  it("names a selected artboard by itself", () => {
    const reference = selectionReference({
      data: standInData,
      pageId: "page-settings",
      selection: ["ab-billing"],
      location: at("/"),
    });
    expect(reference?.summary).toBe("Billing");
    expect(reference?.link.artboardId).toBe("ab-billing");
    expect(reference?.link.nodeIds).toEqual([]);
  });

  it("counts several layers", () => {
    const reference = selectionReference({
      data: standInData,
      pageId: "page-settings",
      selection: ["profile-title", "profile-save"],
      location: at("/"),
    });
    expect(reference?.summary).toBe("2 layers in Profile");
    expect(reference?.link.nodeIds).toEqual(["profile-title", "profile-save"]);
  });

  it("uses the address bar when it already names the selection", () => {
    const reference = selectionReference({
      data: standInData,
      pageId: "pg_screens0001",
      selection: ["n_profilebtn01"],
      location: at(
        "/p/prj_atom0000001",
        "?page=pg_screens0001&artboard=ab_profile0001&node=n_profilebtn01",
      ),
    });
    expect(reference?.link).toEqual({
      projectId: "prj_atom0000001",
      pageId: "pg_screens0001",
      artboardId: "ab_profile0001",
      nodeIds: ["n_profilebtn01"],
    });
    expect(reference?.url).toBe(
      `${ORIGIN}/p/prj_atom0000001?page=pg_screens0001&artboard=ab_profile0001&node=n_profilebtn01`,
    );
  });
});
