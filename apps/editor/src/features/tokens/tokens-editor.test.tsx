import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fixtureArtboards, fixtureLibrary } from "@/features/library/fixtures";
import type { LibraryWriteRequest } from "@/features/library/types";
import { fixtureFindUsages, fixtureResult, fixtureSelection } from "./fixtures";
import { TokensEditor } from "./tokens-editor";

afterEach(cleanup);

function setup() {
  const write = vi.fn(async (request: LibraryWriteRequest) =>
    fixtureResult(request),
  );
  const findUsages = vi.fn(fixtureFindUsages);
  render(
    <TokensEditor
      library={fixtureLibrary()}
      artboards={fixtureArtboards}
      write={write}
      findUsages={findUsages}
      selection={fixtureSelection}
    />,
  );
  return { write, findUsages };
}

function openCollection(name: string) {
  const nav = screen.getByRole("navigation", { name: "Collections" });
  fireEvent.click(
    within(nav).getByRole("button", { name: new RegExp(`^${name}`) }),
  );
}

function openActions(tokenName: string) {
  fireEvent.click(
    screen.getByRole("button", {
      name: `More details and actions for ${tokenName}`,
    }),
  );
}

describe("TokensEditor", () => {
  it("shows modes as columns with each token's value", () => {
    setup();
    openCollection("Color");
    const table = screen.getByRole("table");
    expect(
      within(table).getByRole("columnheader", { name: /Light/ }),
    ).toBeTruthy();
    expect(
      within(table).getByRole("columnheader", { name: /Dark/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: "Edit action.primary in Dark" })
        .textContent,
    ).toContain("indigo.400");
  });

  it("previews dependents and instance counts before applying a Dark change once", async () => {
    const { write } = setup();
    openCollection("Color");
    fireEvent.click(
      screen.getByRole("button", { name: "Edit action.primary in Dark" }),
    );
    fireEvent.click(screen.getByRole("radio", { name: /indigo\.300/ }));
    fireEvent.click(screen.getByRole("button", { name: "Preview impact" }));

    const impact = await screen.findByRole("region", {
      name: "Impact preview",
    });
    expect(within(impact).getByText("button.primary.fill")).toBeTruthy();
    expect(
      within(impact).getByText("Linked instances").parentElement?.textContent,
    ).toContain("14");
    expect(within(impact).getByText("Dark: changes")).toBeTruthy();
    expect(within(impact).getByText("Checkout / Dark")).toBeTruthy();
    expect(within(impact).getByText("Light: keeps its look")).toBeTruthy();

    const expectedOps = [
      {
        op: "updateVariable",
        variableId: "var_actionprimary",
        values: {
          mode_darkmode: { kind: "alias", variableId: "var_indigo300" },
        },
      },
    ];
    // Only the dry run has been sent so far.
    expect(write).toHaveBeenCalledTimes(1);
    expect(write.mock.calls[0]?.[0]).toMatchObject({
      dryRun: true,
      ops: expectedOps,
    });

    fireEvent.click(screen.getByRole("button", { name: "Apply change" }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write.mock.calls[1]?.[0]).toMatchObject({
      dryRun: false,
      ops: expectedOps,
    });
  });

  it("rejects an invalid color without sending anything", () => {
    const { write } = setup();
    fireEvent.click(
      screen.getByRole("button", { name: "Edit indigo.600 in Value" }),
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Color" }), {
      target: { value: "not a color" },
    });
    expect(screen.getByText(/Use a color like/)).toBeTruthy();
    expect(
      (
        screen.getByRole("button", {
          name: "Preview impact",
        }) as HTMLButtonElement
      ).disabled,
    ).toBe(true);
    expect(write).not.toHaveBeenCalled();
  });

  it("renames a token, keeping its ID and flagging the changed CSS name", async () => {
    const { write } = setup();
    openCollection("Color");
    openActions("action.primary");
    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    fireEvent.change(screen.getByRole("textbox", { name: "Name" }), {
      target: { value: "action.brand" },
    });

    const flag = screen.getByText("The CSS name changes").parentElement;
    expect(flag?.textContent).toContain(
      "--action-primary becomes --action-brand",
    );

    fireEvent.click(screen.getByRole("button", { name: "Rename" }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0]?.[0]).toMatchObject({
      dryRun: false,
      ops: [
        {
          op: "updateVariable",
          variableId: "var_actionprimary",
          name: "action.brand",
          cssName: "--action-brand",
        },
      ],
    });
  });

  it("blocks deleting a referenced token without a replacement and shows the path", async () => {
    const { write } = setup();
    openCollection("Color");
    openActions("action.primary");
    fireEvent.click(screen.getByRole("button", { name: "Delete" }));

    const blocked = await screen.findByText(/action\.primary is still in use/);
    const notice = blocked.closest("[role=alert]");
    expect(notice?.textContent).toContain(
      "button.primary.fill → action.primary (Light, Dark)",
    );
    expect(notice?.textContent).toContain("Settings › Save link › Text color");
    const deleteButton = screen.getByRole("button", { name: "Delete token" });
    expect((deleteButton as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(deleteButton);
    expect(write).not.toHaveBeenCalled();

    // With a replacement the delete goes through and names it.
    fireEvent.click(screen.getByRole("radio", { name: /surface\.default/ }));
    fireEvent.click(
      screen.getByRole("button", { name: "Delete and use surface.default" }),
    );
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0]?.[0].ops).toEqual([
      {
        op: "deleteVariable",
        variableId: "var_actionprimary",
        replacement: "var_surfacedefault",
      },
    ]);
  });

  it("shows the server's error without its path and keeps the drawer open", async () => {
    const write = vi.fn(async (_request: LibraryWriteRequest) => {
      throw {
        code: "token_cycle",
        message: "This alias would make a loop.",
        path: "ops[0].values.mode_darkmode",
      };
    });
    render(
      <TokensEditor
        library={fixtureLibrary()}
        artboards={fixtureArtboards}
        write={write}
        findUsages={fixtureFindUsages}
      />,
    );
    openCollection("Color");
    fireEvent.click(
      screen.getByRole("button", { name: "Edit action.primary in Dark" }),
    );
    fireEvent.click(screen.getByRole("radio", { name: /indigo\.300/ }));
    fireEvent.click(screen.getByRole("button", { name: "Preview impact" }));
    const alert = await screen.findByText("This alias would make a loop.");
    expect(alert.closest("[role=alert]")?.textContent).not.toContain(
      "mode_darkmode",
    );
    expect(screen.queryByRole("button", { name: "Apply change" })).toBeNull();
  });

  it("binds a token to a selected property and unbinds a usage", async () => {
    const { write } = setup();
    openCollection("Color");
    openActions("action.primary");
    fireEvent.click(screen.getByRole("button", { name: "Bind to selection" }));
    fireEvent.click(screen.getByRole("button", { name: "Bind" }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0]?.[0].ops).toEqual([
      {
        op: "patchNode",
        nodeId: "n_headline0001",
        set: { color: { kind: "token", variableId: "var_actionprimary" } },
        unset: [],
      },
    ]);

    fireEvent.click(
      screen.getByRole("button", { name: "Close Bind action.primary" }),
    );
    openActions("action.primary");
    fireEvent.click(screen.getByRole("button", { name: "Search usages" }));
    fireEvent.click(
      await screen.findByRole("button", {
        name: "Unbind text color on Save link",
      }),
    );
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write.mock.calls[1]?.[0].ops).toEqual([
      { op: "unbindProps", nodeId: "n_savelink0001", keys: ["color"] },
    ]);
  });

  it("finds tokens across collections by name", () => {
    setup();
    fireEvent.change(screen.getByRole("searchbox", { name: "Search tokens" }), {
      target: { value: "primary" },
    });
    expect(screen.getByText("Search results")).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /^button\.primary\.fill/ }),
    ).toBeTruthy();
    expect(
      screen.getByRole("button", { name: /^action\.primary/ }),
    ).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^indigo\.600/ })).toBeNull();
  });
});
