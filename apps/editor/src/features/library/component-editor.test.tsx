import type { DryRunReport } from "@delight/protocol";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { fixtureResult } from "@/features/tokens/fixtures";
import { ComponentEditor } from "./component-editor";
import { BUTTON, fixtureArtboards, fixtureLibrary } from "./fixtures";
import type { LibraryWriteRequest } from "./types";

afterEach(cleanup);

const buttonReport: DryRunReport = {
  affectedDefinitions: [BUTTON],
  affectedVariables: [],
  affectedArtboards: ["ab_checkoutlight", "ab_settingspage"],
  affectedInstances: 6,
  likelyConflicts: [],
};

function setup() {
  const write = vi.fn(async (request: LibraryWriteRequest) =>
    fixtureResult(request, buttonReport),
  );
  const onPublished = vi.fn();
  render(
    <ComponentEditor
      library={fixtureLibrary()}
      componentId={BUTTON}
      write={write}
      artboards={fixtureArtboards}
      onPublished={onPublished}
    />,
  );
  return { write, onPublished };
}

function previewButton() {
  return screen.getByRole("button", {
    name: "Preview changes",
  }) as HTMLButtonElement;
}

describe("ComponentEditor", () => {
  it("shows a specimen grid of options, sizes, states, content extremes and modes", () => {
    setup();
    const specimen = screen.getByRole("region", { name: "Specimen" });
    const headings = within(specimen)
      .getAllByRole("heading")
      .map((heading) => heading.textContent);
    expect(headings).toEqual([
      "Variant options",
      "Sizes",
      "States",
      "Content extremes",
      "Color modes",
    ]);
    for (const caption of ["ghost", "lg", "pressed", "Long content", "Dark"]) {
      expect(within(specimen).getByText(caption)).toBeTruthy();
    }
  });

  it("counts artboards it can't name without listing their ids", async () => {
    const write = vi.fn(async (request: LibraryWriteRequest) =>
      fixtureResult(request, {
        ...buttonReport,
        affectedArtboards: ["ab_checkoutlight", "ab_notloaded01"],
      }),
    );
    render(
      <ComponentEditor
        library={fixtureLibrary()}
        componentId={BUTTON}
        write={write}
        artboards={fixtureArtboards}
      />,
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Description" }), {
      target: { value: "Starts an action." },
    });
    fireEvent.click(previewButton());
    const affected = await screen.findByRole("region", {
      name: "Affected instances",
    });
    expect(affected.textContent).toContain("on 2 artboards.");
    const listed = within(affected).getByRole("list", {
      name: "Affected artboards",
    });
    expect(
      within(listed)
        .getAllByRole("listitem")
        .map((item) => item.textContent),
    ).toEqual(["Checkout / Light"]);
    expect(affected.textContent).not.toContain("ab_notloaded01");
  });

  it("previews affected instances, then publishes once", async () => {
    const { write, onPublished } = setup();
    expect(previewButton().disabled).toBe(true);
    fireEvent.change(screen.getByRole("textbox", { name: "Description" }), {
      target: { value: "Starts an action." },
    });
    fireEvent.click(previewButton());

    const affected = await screen.findByRole("region", {
      name: "Affected instances",
    });
    expect(affected.textContent).toContain(
      "Publishing Button updates 6 linked instances on 2 artboards.",
    );
    expect(within(affected).getByText("Checkout / Light")).toBeTruthy();
    expect(within(affected).getByText("Settings")).toBeTruthy();
    expect(write).toHaveBeenCalledTimes(1);
    const sent = write.mock.calls[0]?.[0];
    expect(sent?.dryRun).toBe(true);
    expect(sent?.ops).toEqual([
      {
        op: "updateComponent",
        definition: expect.objectContaining({
          id: BUTTON,
          description: "Starts an action.",
        }),
      },
    ]);

    fireEvent.click(screen.getByRole("button", { name: "Publish" }));
    await waitFor(() => expect(write).toHaveBeenCalledTimes(2));
    expect(write.mock.calls[1]?.[0].dryRun).toBe(false);
    await waitFor(() => expect(onPublished).toHaveBeenCalledTimes(1));
    expect(screen.getByText("Published Button.")).toBeTruthy();
  });

  it("asks for a migration before a variant option is removed", async () => {
    const { write } = setup();
    fireEvent.click(
      screen.getByRole("button", { name: "Remove variant option ghost" }),
    );

    expect(
      screen.getByText("This change needs a migration for existing instances."),
    ).toBeTruthy();
    expect(
      screen.getByText(
        "The ghost option of variant is removed. Pick the option its instances move to.",
      ),
    ).toBeTruthy();
    expect(previewButton().disabled).toBe(true);

    fireEvent.change(
      screen.getByRole("combobox", { name: "Move ghost instances to" }),
      {
        target: { value: "secondary" },
      },
    );
    expect(previewButton().disabled).toBe(false);
    fireEvent.click(previewButton());
    await waitFor(() => expect(write).toHaveBeenCalledTimes(1));
    expect(write.mock.calls[0]?.[0].ops[0]).toMatchObject({
      op: "updateComponent",
      migration: {
        variantOptions: { variant: { ghost: "secondary" } },
        propertyValues: {},
      },
    });
  });

  it("asks for a value when a property becomes required", () => {
    setup();
    const loading = screen.getByRole("group", { name: "Property loading" });
    fireEvent.click(
      within(loading).getByRole("checkbox", { name: "Required" }),
    );
    expect(
      screen.getByText(
        "loading is now a required property. Give existing instances a value.",
      ),
    ).toBeTruthy();
    expect(previewButton().disabled).toBe(true);

    const value = screen.getByRole("textbox", {
      name: "Value of loading for existing instances",
    });
    fireEvent.change(value, { target: { value: "sometimes" } });
    expect(screen.getByText("Enter true or false.")).toBeTruthy();
    expect(previewButton().disabled).toBe(true);
    fireEvent.change(value, { target: { value: "false" } });
    expect(previewButton().disabled).toBe(false);
  });

  it("blocks publishing an invalid definition and names the place", () => {
    const { write } = setup();
    fireEvent.change(screen.getByRole("textbox", { name: "JSX name" }), {
      target: { value: "button" },
    });
    const problems = screen
      .getByText("Fix these before publishing.")
      .closest("[role=alert]");
    expect(problems?.textContent).toContain("Component name:");
    expect(problems?.textContent).not.toContain("At name");
    expect(previewButton().disabled).toBe(true);
    fireEvent.click(previewButton());
    expect(write).not.toHaveBeenCalled();
  });

  it("shows the server's error without its path", async () => {
    const write = vi.fn(async (_request: LibraryWriteRequest) => {
      throw {
        code: "migration_required",
        message: "Instances still use the ghost option.",
        path: "ops[0].migration.variantOptions.variant",
      };
    });
    render(
      <ComponentEditor
        library={fixtureLibrary()}
        componentId={BUTTON}
        write={write}
      />,
    );
    fireEvent.change(screen.getByRole("textbox", { name: "Description" }), {
      target: { value: "Starts an action." },
    });
    fireEvent.click(previewButton());
    const message = await screen.findByText(
      "Instances still use the ghost option.",
    );
    expect(message.closest("[role=alert]")?.textContent).not.toContain(
      "ops[0]",
    );
    expect(screen.queryByRole("button", { name: "Publish" })).toBeNull();
  });
});
