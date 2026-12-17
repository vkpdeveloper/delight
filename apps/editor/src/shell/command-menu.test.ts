import { describe, expect, it, vi } from "vitest";
import { standInData } from "@/data/stand-in";
import { commandMenuGroups } from "@/shell/command-menu";
import type { Command } from "@/shell/commands";
import { defaultEditorState } from "@/shell/editor-store";

const noop = () => {};

const commands: Command[] = [
  { id: "view.fit", label: "Zoom to fit", group: "View", run: noop },
  {
    id: "view.selection",
    label: "Zoom to selection",
    group: "View",
    run: noop,
    when: (state) => state.selection.length > 0,
  },
  {
    id: "panel.issues",
    label: "Show issues",
    group: "Panels",
    keywords: "problems findings",
    run: noop,
  },
  {
    id: "editor.theme",
    label: "Use the Dark editor theme",
    group: "Editor",
    run: noop,
  },
  {
    id: "tool.hidden",
    label: "Zoom secretly",
    group: "Tools",
    hidden: true,
    run: noop,
  },
];

const state = defaultEditorState("page-settings");

describe("commandMenuGroups", () => {
  it("lists every available command, grouped, with no query", () => {
    const groups = commandMenuGroups("", commands, state, standInData, noop);
    expect(groups.map((group) => group.value)).toEqual([
      "View",
      "Panels",
      "Editor",
    ]);
    const ids = groups.flatMap((group) => group.items.map((item) => item.id));
    expect(ids).not.toContain("view.selection");
    expect(ids).not.toContain("tool.hidden");
  });

  it("matches keywords and every word", () => {
    const groups = commandMenuGroups(
      "findings",
      commands,
      state,
      standInData,
      noop,
    );
    expect(groups[0]?.items.map((item) => item.id)).toEqual(["panel.issues"]);
    expect(
      commandMenuGroups("dark theme", commands, state, standInData, noop)[0]
        ?.items[0]?.id,
    ).toBe("editor.theme");
  });

  it("puts labels that start with the query first", () => {
    const groups = commandMenuGroups(
      "zoom",
      commands,
      { ...state, selection: ["billing-title"] },
      standInData,
      noop,
    );
    expect(groups[0]?.items.map((item) => item.id)).toEqual([
      "view.fit",
      "view.selection",
    ]);
  });

  it("finds layers anywhere in the project", () => {
    const focusNode = vi.fn();
    const groups = commandMenuGroups(
      "invoice",
      commands,
      state,
      standInData,
      focusNode,
    );
    const layers = groups.find((group) => group.value === "Layers");
    expect(layers?.items.map((item) => item.label)).toContain("Invoice list");
    const row = layers?.items.find((item) => item.id === "layer.billing-row-1");
    expect(row?.detail).toBe("Billing · Settings");
    row?.run();
    expect(focusNode).toHaveBeenCalledWith("billing-row-1");
  });

  it("names the page for an artboard", () => {
    const groups = commandMenuGroups(
      "specimens",
      commands,
      state,
      standInData,
      noop,
    );
    const layers = groups.find((group) => group.value === "Layers");
    expect(layers?.items[0]?.detail).toBe("Foundation");
  });

  it("returns nothing when nothing matches", () => {
    expect(
      commandMenuGroups("qqqq", commands, state, standInData, noop),
    ).toEqual([]);
  });
});
