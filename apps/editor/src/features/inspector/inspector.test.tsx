import type { Node, Op } from "@delight/protocol";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
  fixtureArtboard,
  fixtureLibrary,
  fixtureNodes,
  getFixtureActor,
  getFixtureChildren,
  renderFixtureActor,
} from "./fixtures";
import type { InspectorEdit, InspectorProps } from "./types";
import { Inspector } from "./ui/inspector";

function setup(nodes: readonly Node[], extra: Partial<InspectorProps> = {}) {
  const edits: InspectorEdit[] = [];
  const view = render(
    <div style={{ width: 360 }}>
      <Inspector
        nodes={nodes}
        artboard={fixtureArtboard}
        library={fixtureLibrary}
        getActor={getFixtureActor}
        getChildren={getFixtureChildren}
        renderActor={renderFixtureActor}
        onEdit={(edit) => edits.push(edit)}
        {...extra}
      />
    </div>,
  );
  return { edits, ...view };
}

const textbox = (name: string) => screen.getByRole("textbox", { name });
const button = (name: string) => screen.getByRole("button", { name });

function typeAndEnter(input: HTMLElement, value: string) {
  fireEvent.change(input, { target: { value } });
  fireEvent.keyDown(input, { key: "Enter" });
}

function onlyOp(edits: InspectorEdit[]): Op {
  expect(edits).toHaveLength(1);
  const [edit] = edits;
  expect(edit?.ops).toHaveLength(1);
  const op = edit?.ops[0];
  if (op === undefined) throw new Error("no op");
  return op;
}

describe("Inspector", () => {
  it("asks for a selection when nothing is selected", () => {
    setup([]);
    expect(screen.getByText("Select a layer to inspect it")).toBeTruthy();
  });

  it("changes only the inspected instance's variant at 360 px with no sideways scroll", () => {
    const { edits } = setup([fixtureNodes.upgrade]);
    const panel = screen.getByRole("region", { name: "Inspector" });
    const scroller = Array.from(panel.querySelectorAll("div")).find(
      (element) => element.style.overflowX === "hidden",
    );
    expect(scroller).toBeTruthy();
    expect(panel.className).toContain("min-w-0");
    expect(panel.className).toContain("w-full");

    fireEvent.change(screen.getByRole("combobox", { name: "Variant" }), {
      target: { value: "secondary" },
    });

    expect(onlyOp(edits)).toEqual({
      op: "setInstance",
      nodeId: fixtureNodes.upgrade.id,
      variants: { variant: "secondary" },
      props: {},
      reset: [],
      resetAll: false,
    });
  });

  it("shows a token-bound fill with its value in Light and Dark", () => {
    const { container, edits } = setup([fixtureNodes.card]);
    const binding = container.querySelector('[data-token="action.primary"]');
    if (!(binding instanceof HTMLElement)) throw new Error("no binding");
    expect(within(binding).getByText("action.primary")).toBeTruthy();
    expect(binding.textContent).toContain("action.primary → indigo.600");
    expect(binding.querySelector('[data-mode="Light"]')?.textContent).toContain(
      "#4f46e5",
    );
    expect(binding.querySelector('[data-mode="Dark"]')?.textContent).toContain(
      "#a5b4fc",
    );

    fireEvent.click(button("Unbind Fill from action.primary"));
    expect(onlyOp(edits)).toEqual({
      op: "unbindProps",
      nodeId: fixtureNodes.card.id,
      keys: ["fill"],
    });
  });

  it("marks a local change with Reset and resets one or all", () => {
    const { edits } = setup([fixtureNodes.upgrade]);
    expect(screen.getByText("Local changes")).toBeTruthy();

    fireEvent.click(button("Reset width to the component"));
    expect(onlyOp(edits)).toMatchObject({
      op: "setInstance",
      nodeId: fixtureNodes.upgrade.id,
      reset: ["width"],
      resetAll: false,
    });

    edits.length = 0;
    fireEvent.click(button("Reset all local changes"));
    expect(onlyOp(edits)).toMatchObject({
      op: "setInstance",
      resetAll: true,
    });
  });

  it("resets a changed variant to the default option", () => {
    const { edits } = setup([fixtureNodes.cancel]);
    fireEvent.click(button("Reset variant to the component"));
    expect(onlyOp(edits)).toMatchObject({
      op: "setInstance",
      nodeId: fixtureNodes.cancel.id,
      variants: { variant: "primary" },
    });
  });

  it("names the last editor through renderActor, with model and effort on hover", () => {
    setup([fixtureNodes.card]);
    expect(screen.getByText("Last edited by")).toBeTruthy();
    const badge = screen.getByTestId("actor-badge");
    expect(badge.textContent).toContain("Amber Falcon");
    const title = badge.getAttribute("title") ?? "";
    expect(title).toContain("Codex");
    expect(title).toContain("gpt-6.3-astra");
    expect(title).toContain("high reasoning effort");
  });

  it("sends a typing session as one edit when Enter is pressed", () => {
    const { edits } = setup([fixtureNodes.card]);
    const gap = textbox("Gap");
    fireEvent.change(gap, { target: { value: "2" } });
    fireEvent.change(gap, { target: { value: "20" } });
    expect(edits).toHaveLength(0);
    fireEvent.keyDown(gap, { key: "Enter" });
    expect(onlyOp(edits)).toEqual({
      op: "patchNode",
      nodeId: fixtureNodes.card.id,
      set: { gap: { kind: "number", value: 20, unit: "px" } },
      unset: [],
    });
    expect(edits[0]?.label).toBe("Set gap");
  });

  it("reverts a typing session on Escape", () => {
    const { edits } = setup([fixtureNodes.card]);
    const gap = textbox("Gap") as HTMLInputElement;
    fireEvent.change(gap, { target: { value: "99" } });
    fireEvent.keyDown(gap, { key: "Escape" });
    expect(gap.value).toBe("16");
    fireEvent.blur(gap);
    expect(edits).toHaveLength(0);
  });

  it("sends a scrub drag as one edit", () => {
    const { edits, container } = setup([fixtureNodes.card]);
    const gap = textbox("Gap");
    const handle = container.querySelector(
      `label[for="${gap.id}"][data-scrub-handle]`,
    );
    if (handle === null) throw new Error("no scrub handle");
    fireEvent.pointerDown(handle, { button: 0, clientX: 100, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 103, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 108, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientX: 110, pointerId: 1 });
    expect(onlyOp(edits)).toEqual({
      op: "patchNode",
      nodeId: fixtureNodes.card.id,
      set: { gap: { kind: "number", value: 26, unit: "px" } },
      unset: [],
    });
  });

  it("writes at the chosen breakpoint and shows where values come from", () => {
    const { edits } = setup([fixtureNodes.card]);
    fireEvent.click(button("md"));
    expect(screen.getByText("Edits apply from 768 px up")).toBeTruthy();
    expect((textbox("Gap") as HTMLInputElement).value).toBe("24");
    expect(button("Clear gap at md")).toBeTruthy();
    expect(screen.getAllByText("From Base").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Set at md").length).toBeGreaterThan(0);

    typeAndEnter(textbox("Gap"), "32");
    expect(onlyOp(edits)).toEqual({
      op: "patchNode",
      nodeId: fixtureNodes.card.id,
      set: { "md:gap": { kind: "number", value: 32, unit: "px" } },
      unset: [],
    });
  });

  it("binds a property to a token picked from the compatible list", () => {
    const { edits } = setup([fixtureNodes.card]);
    fireEvent.click(button("Bind gap to a token"));
    const list = screen.getByRole("list", { name: "Tokens for gap" });
    const entries = within(list).getAllByRole("button");
    const names = entries.map((entry) => entry.textContent ?? "");
    expect(names.some((name) => name.includes("space.4"))).toBe(true);
    expect(names.some((name) => name.includes("action.primary"))).toBe(false);

    const space = entries.find((entry) =>
      (entry.textContent ?? "").includes("space.4"),
    );
    if (space === undefined) throw new Error("no space.4 entry");
    fireEvent.click(space);
    expect(onlyOp(edits)).toEqual({
      op: "patchNode",
      nodeId: fixtureNodes.card.id,
      set: { gap: { kind: "token", variableId: "var_spacefour" } },
      unset: [],
    });
  });

  it("offers color tokens in the swatch, not beside the label", () => {
    setup([fixtureNodes.title]);
    expect(
      screen.queryByRole("button", { name: "Bind text color to a token" }),
    ).toBeNull();
  });

  it("edits through the Tailwind view and refuses classes it cannot read", () => {
    const { edits } = setup([fixtureNodes.card]);
    fireEvent.click(button("Tailwind"));
    const classes = screen.getByRole("textbox", {
      name: "Classes at every width",
    }) as HTMLTextAreaElement;
    expect(classes.value).toContain("gap-4");
    expect(classes.value).toContain("bg-primary");

    typeAndEnter(classes, classes.value.replace("gap-4", "gap-6"));
    expect(onlyOp(edits)).toEqual({
      op: "patchNode",
      nodeId: fixtureNodes.card.id,
      set: { gap: { kind: "number", value: 24, unit: "px" } },
      unset: [],
    });

    edits.length = 0;
    typeAndEnter(classes, `${classes.value} bogus-class`);
    expect(edits).toHaveLength(0);
    expect(screen.getByText("bogus-class")).toBeTruthy();
  });

  it("shows Mixed for a multiple selection and edits every node at once", () => {
    const { edits } = setup([fixtureNodes.card, fixtureNodes.avatar]);
    expect(screen.getByText("2 layers")).toBeTruthy();
    const width = textbox("Width") as HTMLInputElement;
    expect(width.value).toBe("");
    expect(width.placeholder).toBe("Mixed");

    typeAndEnter(width, "100");
    expect(edits).toHaveLength(1);
    expect(edits[0]?.label).toBe("Set width on 2 layers");
    expect(
      edits[0]?.ops.map((op) => op.op === "patchNode" && op.nodeId),
    ).toEqual([fixtureNodes.card.id, fixtureNodes.avatar.id]);
  });

  it("disables a property the component reserves for its variants", () => {
    setup([fixtureNodes.upgrade]);
    expect((textbox("Fill") as HTMLInputElement).disabled).toBe(true);
    // The reason shows when the dimmed field's label is hovered.
    expect(screen.getAllByTitle("Set by the variant").length).toBeGreaterThan(
      0,
    );
  });

  it("offers only compatible components to swap to", () => {
    const { edits } = setup([fixtureNodes.upgrade]);
    const swap = screen.getByRole("combobox", { name: "Swap component" });
    const options = within(swap)
      .getAllByRole("option")
      .map((option) => option.textContent);
    expect(options).toContain("Link button");
    expect(options).not.toContain("Badge");

    fireEvent.change(swap, { target: { value: "cmp_linkbutton" } });
    expect(onlyOp(edits)).toMatchObject({
      op: "setInstance",
      componentId: "cmp_linkbutton",
    });
  });

  it("lists slots, selects a slot's child and locates the definition", () => {
    const onSelectNode = vi.fn();
    const onLocateDefinition = vi.fn();
    setup([fixtureNodes.upgrade], { onSelectNode, onLocateDefinition });
    fireEvent.click(button("Select Arrow icon in leading icon"));
    expect(onSelectNode).toHaveBeenCalledWith(fixtureNodes.icon.id);
    fireEvent.click(button("Go to the Button component"));
    expect(onLocateDefinition).toHaveBeenCalledWith("cmp_button01");
  });

  it("edits a declared component property", () => {
    const { edits } = setup([fixtureNodes.upgrade]);
    typeAndEnter(textbox("Label"), "Upgrade now");
    expect(onlyOp(edits)).toMatchObject({
      op: "setInstance",
      props: { label: "Upgrade now" },
    });
  });
});
