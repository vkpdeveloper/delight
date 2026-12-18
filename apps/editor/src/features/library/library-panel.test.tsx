import type { Library } from "@delight/protocol";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { COMPONENT_DRAG_TYPE, componentDropOp } from "./drag";
import { BUTTON, CARD, fixtureLibrary } from "./fixtures";
import { LibraryPanel } from "./library-panel";
import type { InsertTarget, RenderThumbnail } from "./types";

afterEach(cleanup);

const target: InsertTarget = {
  parent: { artboardId: "ab_checkoutlight" },
  position: { kind: "end" },
};

/** A stand-in for the browser's drag data. */
function dragData() {
  const store = new Map<string, string>();
  return {
    store,
    types: [] as string[],
    effectAllowed: "uninitialized",
    setData(format: string, value: string) {
      store.set(format, value);
    },
    getData(format: string) {
      return store.get(format) ?? "";
    },
  };
}

function setup(
  props: {
    insertTarget?: InsertTarget;
    library?: Library;
    renderThumbnail?: RenderThumbnail;
  } = { insertTarget: target },
) {
  const onInsert = vi.fn();
  const onLocateDefinition = vi.fn();
  const onEditComponent = vi.fn();
  render(
    <LibraryPanel
      library={props.library ?? fixtureLibrary()}
      insertTarget={props.insertTarget}
      onInsert={onInsert}
      onLocateDefinition={onLocateDefinition}
      onEditComponent={onEditComponent}
      renderThumbnail={props.renderThumbnail}
    />,
  );
  return { onInsert, onLocateDefinition, onEditComponent };
}

function listedNames() {
  const list = screen.getByRole("list", { name: "Component list" });
  return within(list)
    .getAllByRole("button", { expanded: false })
    .map(
      (button) =>
        button.querySelector("[data-component-name]")?.textContent ?? "",
    );
}

describe("LibraryPanel", () => {
  it("lists components and filters them by name, description or option", async () => {
    setup();
    expect(listedNames()).toEqual(["Button", "Card", "Input"]);
    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search components" }),
      {
        target: { value: "ghost" },
      },
    );
    expect(screen.getByRole("button", { name: "Insert Button" })).toBeTruthy();
    await waitFor(() =>
      expect(screen.queryByRole("button", { name: "Insert Card" })).toBeNull(),
    );

    fireEvent.change(
      screen.getByRole("searchbox", { name: "Search components" }),
      {
        target: { value: "nothing like this" },
      },
    );
    expect(screen.getByText(/No components match/)).toBeTruthy();
  });

  it("inserts a linked instance at the target with the keyboard", () => {
    const { onInsert } = setup();
    const insert = screen.getByRole("button", { name: "Insert Button" });
    insert.focus();
    fireEvent.click(insert);
    expect(onInsert).toHaveBeenCalledTimes(1);
    const op = onInsert.mock.calls[0]?.[0];
    expect(op).toMatchObject({
      op: "insertNodes",
      parent: { artboardId: "ab_checkoutlight" },
      position: { kind: "end" },
      nodes: [
        {
          kind: "instance",
          name: "Button",
          props: {},
          instance: {
            componentId: BUTTON,
            variants: { variant: "primary", size: "md" },
            props: { label: "Button" },
          },
        },
      ],
    });
    expect(op.nodes[0].id).toMatch(/^n_[A-Za-z0-9]{8,64}$/);
    expect(screen.getByRole("status").textContent).toBe(
      "Inserted Button (primary, md).",
    );
  });

  it("shows variants and inserts a chosen option", () => {
    const { onInsert } = setup();
    const toggle = screen.getByRole("button", {
      name: /^›?\s*Button/,
      expanded: false,
    });
    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    const sizes = screen.getByRole("list", { name: "Button size options" });
    fireEvent.click(
      within(sizes).getByRole("button", { name: "Insert Button with size lg" }),
    );
    expect(onInsert.mock.calls[0]?.[0].nodes[0].instance.variants).toEqual({
      variant: "primary",
      size: "lg",
    });
  });

  it("drags a component and turns the drop into an insert op", () => {
    setup();
    const data = dragData();
    fireEvent.click(
      screen.getByRole("button", { name: /^›?\s*Button/, expanded: false }),
    );
    fireEvent.dragStart(
      screen.getByRole("button", {
        name: "Insert Button with variant destructive",
      }),
      { dataTransfer: data },
    );
    expect(JSON.parse(data.store.get(COMPONENT_DRAG_TYPE) ?? "{}")).toEqual({
      componentId: BUTTON,
      variants: { variant: "destructive", size: "md" },
    });
    expect(data.effectAllowed).toBe("copy");

    const drop = componentDropOp(fixtureLibrary(), data, {
      parent: { artboardId: "ab_settingspage", nodeId: "n_savelink0001" },
      position: { kind: "start" },
    });
    expect(drop).toMatchObject({
      op: "insertNodes",
      parent: { artboardId: "ab_settingspage", nodeId: "n_savelink0001" },
      nodes: [
        {
          instance: {
            componentId: BUTTON,
            variants: { variant: "destructive" },
          },
        },
      ],
    });
  });

  it("ignores drops that are not library components", () => {
    const data = dragData();
    data.setData("text/plain", "hello");
    expect(componentDropOp(fixtureLibrary(), data, target)).toBeUndefined();
    data.setData(COMPONENT_DRAG_TYPE, "{not json");
    expect(componentDropOp(fixtureLibrary(), data, target)).toBeUndefined();
    data.setData(
      COMPONENT_DRAG_TYPE,
      JSON.stringify({ componentId: "cmp_gone00001" }),
    );
    expect(componentDropOp(fixtureLibrary(), data, target)).toBeUndefined();
  });

  it("locates and edits a definition", () => {
    const { onLocateDefinition, onEditComponent } = setup();
    fireEvent.click(
      screen.getByRole("button", { name: "Locate definition of Card" }),
    );
    expect(onLocateDefinition.mock.calls[0]?.[0].id).toBe(CARD);
    fireEvent.click(screen.getByRole("button", { name: "Edit Button" }));
    expect(onEditComponent).toHaveBeenCalledWith(BUTTON);
  });

  it("disables keyboard insert without a target", () => {
    const { onInsert } = setup({});
    const insert = screen.getByRole("button", {
      name: "Insert Button",
    }) as HTMLButtonElement;
    expect(insert.disabled).toBe(true);
    fireEvent.click(
      screen.getByRole("button", { name: /^›?\s*Button/, expanded: false }),
    );
    fireEvent.click(
      screen.getByRole("button", { name: "Insert Button with size sm" }),
    );
    expect(onInsert).not.toHaveBeenCalled();
  });
  it("shows the whole name of a long component, breaking between words", () => {
    const library = fixtureLibrary();
    const button = library.components.find((item) => item.id === BUTTON);
    if (!button) throw new Error("The fixture has no Button.");
    library.components.push({
      ...button,
      id: "cmp_dropdownmenucheckboxitem",
      name: "DropdownMenuCheckboxItem",
    });
    setup({ insertTarget: target, library });
    expect(listedNames()).toContain("DropdownMenuCheckboxItem");
    const name = screen
      .getByRole("button", { name: "DropdownMenuCheckboxItem" })
      .querySelector("[data-component-name]");
    expect(name?.querySelectorAll("wbr")).toHaveLength(3);
    expect(name?.className).not.toContain("truncate");
  });

  it("draws a thumbnail for each component and each variant option", () => {
    const renderThumbnail = vi.fn<RenderThumbnail>((definition, variants) => (
      <span data-testid="thumbnail">
        {definition.name} {Object.values(variants).join(" ")}
      </span>
    ));
    const { onInsert } = setup({ insertTarget: target, renderThumbnail });
    expect(renderThumbnail).toHaveBeenCalledWith(
      expect.objectContaining({ id: BUTTON }),
      { variant: "primary", size: "md" },
    );
    expect(renderThumbnail).toHaveBeenCalledWith(
      expect.objectContaining({ id: CARD }),
      {},
    );
    for (const thumbnail of screen.queryAllByTestId("thumbnail")) {
      expect(thumbnail.closest("[aria-hidden='true']")).not.toBeNull();
    }

    const toggle = screen.getByRole("button", {
      name: "Button",
      expanded: false,
    });
    expect(toggle).toHaveAccessibleDescription("2 variants, Protected");
    fireEvent.click(toggle);
    const sizes = screen.getByRole("list", { name: "Button size options" });
    const large = within(sizes).getByRole("button", {
      name: "Insert Button with size lg",
    });
    expect(large).toHaveTextContent("Button primary lg");
    fireEvent.click(large);
    expect(onInsert.mock.calls[0]?.[0].nodes[0].instance.variants).toEqual({
      variant: "primary",
      size: "lg",
    });
  });
});
