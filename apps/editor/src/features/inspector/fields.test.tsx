// How the inspector's fields feel to use, held to Figma's: pasted colors in
// any form, the picker, opacity as a percentage, sums in number fields,
// arrows that apply at once, and nudging layers whose values differ.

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
import type { InspectorEdit } from "./types";
import { Inspector } from "./ui/inspector";

function setup(nodes: readonly Node[]) {
  const edits: InspectorEdit[] = [];
  render(
    <div style={{ width: 360 }}>
      <Inspector
        nodes={nodes}
        artboard={fixtureArtboard}
        library={fixtureLibrary}
        getActor={getFixtureActor}
        getChildren={getFixtureChildren}
        renderActor={renderFixtureActor}
        onEdit={(edit) => edits.push(edit)}
      />
    </div>,
  );
  return { edits };
}

const textbox = (name: string) =>
  screen.getByRole("textbox", { name }) as HTMLInputElement;

function onlyOp(edits: InspectorEdit[]): Op {
  expect(edits).toHaveLength(1);
  const op = edits[0]?.ops[0];
  if (op === undefined) throw new Error("no op");
  expect(edits[0]?.ops).toHaveLength(1);
  return op;
}

function setOf(edits: InspectorEdit[]) {
  const op = onlyOp(edits);
  if (op.op !== "patchNode") throw new Error(`unexpected ${op.op}`);
  return op.set;
}

function paste(input: HTMLInputElement, text: string) {
  fireEvent.paste(input, {
    clipboardData: { getData: () => text },
  });
}

const withProps = (node: Node, props: Node["props"]): Node => ({
  ...node,
  props: { ...node.props, ...props },
});

const color = (value: string) => ({ kind: "color" as const, value });

/** The billing card with a plain yellow fill instead of a token. */
const yellowCard = withProps(fixtureNodes.card, { fill: color("#ffda61") });

describe("color fields", () => {
  it("takes a pasted code with an extra #, replacing the field", () => {
    const { edits } = setup([yellowCard]);
    const fill = textbox("Fill");
    expect(fill.value).toBe("#ffda61");
    fireEvent.focus(fill);
    paste(fill, "##4F46E5");
    expect(setOf(edits)).toEqual({ fill: color("#4f46e5") });
  });

  it("takes a code pasted after the # already in the field", () => {
    const { edits } = setup([yellowCard]);
    const fill = textbox("Fill");
    fireEvent.change(fill, { target: { value: "#" } });
    fill.setSelectionRange(1, 1);
    paste(fill, "4f46e5");
    expect(setOf(edits)).toEqual({ fill: color("#4f46e5") });
  });

  it("takes a whole pasted code even with the caret after the #", () => {
    const { edits } = setup([yellowCard]);
    const fill = textbox("Fill");
    fireEvent.focus(fill);
    fill.setSelectionRange(fill.value.length, fill.value.length);
    paste(fill, "#abc");
    expect(setOf(edits)).toEqual({ fill: color("#aabbcc") });
  });

  it("reads typed codes without # and in rgb()", () => {
    const first = setup([yellowCard]);
    fireEvent.change(textbox("Fill"), { target: { value: "ABC" } });
    fireEvent.keyDown(textbox("Fill"), { key: "Enter" });
    expect(setOf(first.edits)).toEqual({ fill: color("#aabbcc") });
  });

  it("reads rgb() and keeps the field's opacity", () => {
    const { edits } = setup([
      withProps(fixtureNodes.card, { fill: color("#ffda6180") }),
    ]);
    expect(textbox("Fill").value).toBe("#ffda61");
    expect(textbox("Fill opacity").value).toBe("50%");
    fireEvent.change(textbox("Fill"), {
      target: { value: "rgb(79, 70, 229)" },
    });
    fireEvent.blur(textbox("Fill"));
    expect(setOf(edits)).toEqual({ fill: color("#4f46e580") });
  });

  it("puts the old value back when the text isn't a color", () => {
    const { edits } = setup([yellowCard]);
    const fill = textbox("Fill");
    fireEvent.change(fill, { target: { value: "not a color" } });
    fireEvent.blur(fill);
    expect(edits).toHaveLength(0);
    expect(fill.value).toBe("#ffda61");
  });

  it("sets opacity as a percentage beside the code", () => {
    const { edits } = setup([yellowCard]);
    const alpha = textbox("Fill opacity");
    expect(alpha.value).toBe("100%");
    fireEvent.change(alpha, { target: { value: "40" } });
    fireEvent.keyDown(alpha, { key: "Enter" });
    expect(setOf(edits)).toEqual({ fill: color("#ffda6166") });
  });

  it("changes the opacity of differing fills and keeps each color", () => {
    const other = withProps(
      { ...fixtureNodes.card, id: "n_card0002" as Node["id"] },
      { fill: color("#4f46e5") },
    );
    const { edits } = setup([yellowCard, other]);
    const alpha = textbox("Fill opacity");
    expect(alpha.placeholder).toBe("Mixed");
    fireEvent.change(alpha, { target: { value: "50%" } });
    fireEvent.keyDown(alpha, { key: "Enter" });
    expect(edits).toHaveLength(1);
    expect(
      edits[0]?.ops.map((op) => (op.op === "patchNode" ? op.set : op)),
    ).toEqual([{ fill: color("#ffda6180") }, { fill: color("#4f46e580") }]);
  });

  it("keeps each layer's opacity when a code is typed over differing fills", () => {
    const other = withProps(
      { ...fixtureNodes.card, id: "n_card0002" as Node["id"] },
      { fill: color("#4f46e5") },
    );
    const { edits } = setup([
      withProps(yellowCard, { fill: color("#ffda6180") }),
      other,
    ]);
    const fill = textbox("Fill");
    fireEvent.change(fill, { target: { value: "00ff00" } });
    fireEvent.keyDown(fill, { key: "Enter" });
    expect(edits).toHaveLength(1);
    expect(
      edits[0]?.ops.map((op) => (op.op === "patchNode" ? op.set : op)),
    ).toEqual([{ fill: color("#00ff0080") }, { fill: color("#00ff00") }]);
  });

  it("changes only the opacity from the picker's opacity slider", () => {
    const { edits } = setup([
      withProps(yellowCard, { fill: color("oklch(0.7 0.15 90)") }),
    ]);
    fireEvent.click(screen.getByRole("button", { name: "Pick fill" }));
    const picker = screen.getByRole("group", { name: "Fill picker" });
    // Base UI's range input is clipped out of view, so find it directly.
    const opacity = picker.querySelector<HTMLInputElement>(
      'input[type="range"][aria-label="Opacity"]',
    );
    if (opacity === null) throw new Error("no opacity slider");
    fireEvent.keyDown(opacity, { key: "PageDown" });
    expect(setOf(edits)).toEqual({
      fill: color("oklch(0.7 0.15 90 / 0.9)"),
    });
  });

  it("drops a picker drag the browser cancels", () => {
    const { edits } = setup([yellowCard]);
    fireEvent.click(screen.getByRole("button", { name: "Pick fill" }));
    const area = screen.getByRole("slider", {
      name: "Saturation and brightness",
    });
    fireEvent.pointerDown(area, { button: 0, clientX: 5, clientY: 5 });
    fireEvent.pointerMove(area, { clientX: 6, clientY: 6 });
    expect(textbox("Fill").value).toBe("#ffffff");
    fireEvent.pointerCancel(area);
    expect(edits).toHaveLength(0);
    expect(textbox("Fill").value).toBe("#ffda61");
  });

  it("forgets a cancelled drag over differing fills", () => {
    const other = withProps(
      { ...fixtureNodes.card, id: "n_card0002" as Node["id"] },
      { fill: color("#4f46e5") },
    );
    const { edits } = setup([yellowCard, other]);
    fireEvent.click(screen.getByRole("button", { name: "Pick fill" }));
    const picker = screen.getByRole("group", { name: "Fill picker" });
    const area = within(picker).getByRole("slider", {
      name: "Saturation and brightness",
    });
    // Give the area a size so the drag lands on red, not the start's white.
    area.getBoundingClientRect = () =>
      ({ left: 0, top: 0, width: 100, height: 100 }) as DOMRect;
    fireEvent.pointerDown(area, { button: 0, clientX: 100, clientY: 0 });
    expect(textbox("Fill").value).toBe("#ff0000");
    fireEvent.pointerCancel(area);
    expect(textbox("Fill").placeholder).toBe("Mixed");
    const opacity = picker.querySelector<HTMLInputElement>(
      'input[type="range"][aria-label="Opacity"]',
    );
    if (opacity === null) throw new Error("no opacity slider");
    fireEvent.keyDown(opacity, { key: "PageDown" });
    for (const op of edits.flatMap((edit) => edit.ops)) {
      expect(op.op === "patchNode" ? op.set : op).not.toEqual({
        fill: color("#ff0000e6"),
      });
    }
  });

  it("opens the picker from the swatch and sends one edit per change", () => {
    const { edits } = setup([yellowCard]);
    fireEvent.click(screen.getByRole("button", { name: "Pick fill" }));
    const picker = screen.getByRole("group", { name: "Fill picker" });
    const area = within(picker).getByRole("slider", {
      name: "Saturation and brightness",
    });
    fireEvent.keyDown(area, { key: "ArrowDown", shiftKey: true });
    expect(edits).toHaveLength(1);
    const set = setOf(edits);
    expect(set.fill).toMatchObject({ kind: "color" });
    expect(set.fill).not.toEqual(color("#ffda61"));
  });

  it("shows a picker drag in the field and sends it once, on release", () => {
    const { edits } = setup([yellowCard]);
    fireEvent.click(screen.getByRole("button", { name: "Pick fill" }));
    const area = screen.getByRole("slider", {
      name: "Saturation and brightness",
    });
    // jsdom lays nothing out, so every point reads as the top-left: white.
    fireEvent.pointerDown(area, { button: 0, clientX: 5, clientY: 5 });
    fireEvent.pointerMove(area, { clientX: 6, clientY: 6 });
    expect(edits).toHaveLength(0);
    expect(textbox("Fill").value).toBe("#ffffff");
    fireEvent.pointerUp(area, { clientX: 6, clientY: 6 });
    expect(setOf(edits)).toEqual({ fill: color("#ffffff") });
  });

  it("offers tokens in the picker and binds the one picked", () => {
    const { edits } = setup([yellowCard]);
    fireEvent.click(screen.getByRole("button", { name: "Pick fill" }));
    fireEvent.click(screen.getByRole("tab", { name: "Tokens" }));
    const list = screen.getByRole("list", { name: "Tokens for fill" });
    fireEvent.click(within(list).getByText("action.primary"));
    expect(setOf(edits)).toEqual({
      fill: { kind: "token", variableId: "var_actionprimary" },
    });
  });

  it("picks shadow colors the same way", () => {
    const { edits } = setup([
      withProps(yellowCard, {
        shadow: {
          kind: "shadows",
          value: [
            { x: 0, y: 1, blur: 2, spread: 0, color: "#000000", inset: false },
          ],
        },
      }),
    ]);
    const shadow = textbox("Shadow color 1");
    fireEvent.focus(shadow);
    paste(shadow, "#ff0000");
    expect(setOf(edits)).toMatchObject({
      shadow: { kind: "shadows", value: [{ color: "#ff0000" }] },
    });
  });
});

describe("number fields", () => {
  it("does sums typed into a field", () => {
    const { edits } = setup([fixtureNodes.card]);
    fireEvent.change(textbox("Gap"), { target: { value: "12*2" } });
    fireEvent.keyDown(textbox("Gap"), { key: "Enter" });
    expect(setOf(edits)).toEqual({
      gap: { kind: "number", value: 24, unit: "px" },
    });
  });

  it("applies each arrow press at once, with Shift for ten", () => {
    const { edits } = setup([fixtureNodes.card]);
    fireEvent.keyDown(textbox("Gap"), { key: "ArrowUp" });
    fireEvent.keyDown(textbox("Gap"), { key: "ArrowDown", shiftKey: true });
    expect(edits.map((edit) => edit.ops[0])).toMatchObject([
      { set: { gap: { value: 17 } } },
      { set: { gap: { value: 6 } } },
    ]);
  });

  it("keeps Escape in the field so the selection stays", () => {
    const onWindowKey = vi.fn();
    window.addEventListener("keydown", onWindowKey);
    setup([fixtureNodes.card]);
    fireEvent.change(textbox("Gap"), { target: { value: "99" } });
    fireEvent.keyDown(textbox("Gap"), { key: "Escape" });
    window.removeEventListener("keydown", onWindowKey);
    expect(onWindowKey).not.toHaveBeenCalled();
    expect(textbox("Gap").value).toBe("16");
  });

  it("selects the whole value when a field gets focus", () => {
    setup([fixtureNodes.card]);
    const gap = textbox("Gap");
    fireEvent.focus(gap);
    expect(gap.selectionStart).toBe(0);
    expect(gap.selectionEnd).toBe(gap.value.length);
  });

  it("shows opacity as a percentage and stores 0 to 1", () => {
    const { edits } = setup([
      withProps(fixtureNodes.card, {
        opacity: { kind: "number", value: 0.5, unit: "none" },
      }),
    ]);
    const opacity = textbox("Opacity");
    expect(opacity.value).toBe("50%");
    fireEvent.change(opacity, { target: { value: "75" } });
    fireEvent.keyDown(opacity, { key: "Enter" });
    expect(setOf(edits)).toEqual({
      opacity: { kind: "number", value: 0.75, unit: "none" },
    });
  });

  it("starts an unset opacity from 100% and never goes past it", () => {
    const { edits } = setup([fixtureNodes.card]);
    const opacity = textbox("Opacity");
    expect(opacity.placeholder).toBe("100%");
    fireEvent.keyDown(opacity, { key: "ArrowUp" });
    expect(edits).toHaveLength(0);
    fireEvent.keyDown(opacity, { key: "ArrowDown" });
    expect(setOf(edits)).toEqual({
      opacity: { kind: "number", value: 0.99, unit: "none" },
    });
  });

  it("applies a typed value even when an arrow can't move it further", () => {
    const { edits } = setup([fixtureNodes.card]);
    const opacity = textbox("Opacity");
    fireEvent.change(opacity, { target: { value: "100" } });
    fireEvent.keyDown(opacity, { key: "ArrowUp" });
    expect(setOf(edits)).toEqual({
      opacity: { kind: "number", value: 1, unit: "none" },
    });
  });

  it("nudges layers whose values differ by the same amount", () => {
    const other = withProps(
      { ...fixtureNodes.card, id: "n_card0002" as Node["id"] },
      { gap: { kind: "number", value: 10, unit: "px" } },
    );
    const { edits } = setup([fixtureNodes.card, other]);
    const gap = textbox("Gap");
    expect(gap.placeholder).toBe("Mixed");
    fireEvent.keyDown(gap, { key: "ArrowUp" });
    expect(edits).toHaveLength(1);
    expect(
      edits[0]?.ops.map((op) => (op.op === "patchNode" ? op.set : op)),
    ).toEqual([
      { gap: { kind: "number", value: 17, unit: "px" } },
      { gap: { kind: "number", value: 11, unit: "px" } },
    ]);
  });

  it("scrubs layers whose values differ as one relative edit", () => {
    const other = withProps(
      { ...fixtureNodes.card, id: "n_card0002" as Node["id"] },
      { gap: { kind: "number", value: 10, unit: "px" } },
    );
    const { edits } = setup([fixtureNodes.card, other]);
    const gap = textbox("Gap");
    const handle = document.querySelector(
      `label[for="${gap.id}"][data-scrub-handle]`,
    );
    if (handle === null) throw new Error("no scrub handle");
    fireEvent.pointerDown(handle, { button: 0, clientX: 100, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientX: 104, pointerId: 1 });
    expect(gap.value).toBe("+4");
    fireEvent.pointerUp(handle, { clientX: 105, pointerId: 1 });
    expect(edits).toHaveLength(1);
    expect(
      edits[0]?.ops.map((op) => (op.op === "patchNode" ? op.set : op)),
    ).toEqual([
      { gap: { kind: "number", value: 21, unit: "px" } },
      { gap: { kind: "number", value: 15, unit: "px" } },
    ]);
  });
});
