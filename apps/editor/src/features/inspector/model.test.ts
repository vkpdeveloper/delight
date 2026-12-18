import { describe, expect, it } from "vitest";
import { fixtureArtboard, fixtureLibrary, fixtureNodes } from "./fixtures";
import {
  compatibleComponents,
  componentOf,
  overrideBlock,
  slotFills,
} from "./model/instance";
import { editLabel, patchOps, setInstanceOp } from "./model/ops";
import { keyAt, propsAtBreakpoint, readField } from "./model/props";
import {
  compatibleVariables,
  resolveVariable,
  valuesByMode,
} from "./model/tokens";
import {
  formatNumberValue,
  parseColorInput,
  parseNumberInput,
  valuesEqual,
} from "./model/values";

const button = fixtureLibrary.components[0];
if (button === undefined) throw new Error("fixture has no Button");

describe("values", () => {
  it("reads numbers with and without units", () => {
    expect(parseNumberInput("16", "px")).toEqual({ value: 16, unit: "px" });
    expect(parseNumberInput("1.5rem", "px")).toEqual({
      value: 1.5,
      unit: "rem",
    });
    expect(parseNumberInput("50%", "px")).toEqual({
      value: 50,
      unit: "percent",
    });
    expect(parseNumberInput("wide", "px")).toBeUndefined();
    expect(parseNumberInput("12*2", "px")).toEqual({ value: 24, unit: "px" });
    expect(parseNumberInput("100/3", "px")).toEqual({
      value: 33.3333,
      unit: "px",
    });
    expect(parseNumberInput("1rem*2", "px")).toEqual({ value: 2, unit: "rem" });
    expect(parseNumberInput("1rem+2px", "px")).toBeUndefined();
    expect(formatNumberValue({ value: 0.1 + 0.2, unit: "none" })).toBe("0.3");
  });

  it("reads colors and widens short hex", () => {
    expect(parseColorInput("#ABC")).toBe("#aabbcc");
    expect(parseColorInput("#4F46E5")).toBe("#4f46e5");
    expect(parseColorInput("oklch(0.6 0.2 270)")).toBe("oklch(0.6 0.2 270)");
    expect(parseColorInput("blue")).toBeUndefined();
  });

  it("compares values deeply", () => {
    expect(valuesEqual({ a: [1, { b: 2 }] }, { a: [1, { b: 2 }] })).toBe(true);
    expect(valuesEqual({ a: 1 }, { a: 2 })).toBe(false);
  });
});

describe("breakpoints", () => {
  it("prefixes responsive keys only", () => {
    expect(keyAt("gap", "base")).toBe("gap");
    expect(keyAt("gap", "md")).toBe("md:gap");
    expect(keyAt("clip", "md")).toBe("clip");
  });

  it("reads the narrowest value that applies and says where it comes from", () => {
    const card = fixtureNodes.card;
    expect(readField([card], "gap", "sm")).toMatchObject({
      state: "same",
      value: { value: 16 },
      inheritedFrom: "base",
      setHere: false,
    });
    expect(readField([card], "gap", "lg")).toMatchObject({
      value: { value: 24 },
      inheritedFrom: "md",
    });
    expect(readField([card], "gap", "md")).toMatchObject({
      value: { value: 24 },
      setHere: true,
    });
    expect(Object.keys(propsAtBreakpoint(card, "md"))).toEqual(["gap"]);
  });

  it("reports a mixed selection", () => {
    expect(
      readField([fixtureNodes.card, fixtureNodes.avatar], "width", "base")
        .state,
    ).toBe("mixed");
  });
});

describe("tokens", () => {
  it("follows aliases to a literal in the artboard's mode", () => {
    const resolution = resolveVariable(
      fixtureLibrary,
      "var_buttonprimaryfill",
      fixtureArtboard,
    );
    expect(resolution.chain.map((variable) => variable.name)).toEqual([
      "button.primary.fill",
      "action.primary",
      "indigo.600",
    ]);
    expect(resolution.value).toEqual({ kind: "color", value: "#4f46e5" });
  });

  it("resolves every mode of the collection", () => {
    const variable = fixtureLibrary.variables.find(
      (entry) => entry.name === "action.primary",
    );
    if (variable === undefined) throw new Error("no action.primary");
    const modes = valuesByMode(fixtureLibrary, variable, fixtureArtboard);
    expect(
      modes.map((entry) => [
        entry.mode.name,
        entry.resolution.value,
        entry.current,
      ]),
    ).toEqual([
      ["Light", { kind: "color", value: "#4f46e5" }, true],
      ["Dark", { kind: "color", value: "#a5b4fc" }, false],
    ]);
  });

  it("reports an alias loop instead of hanging", () => {
    const library = structuredClone(fixtureLibrary);
    const indigo = library.variables.find(
      (entry) => entry.id === "var_indigo600",
    );
    if (indigo === undefined) throw new Error("no indigo");
    indigo.values.mode_primitive = {
      kind: "alias",
      variableId: "var_actionprimary",
    };
    expect(
      resolveVariable(library, "var_actionprimary", fixtureArtboard).problem,
    ).toBe("cycle");
  });

  it("offers only variables of an accepted type, semantic first", () => {
    const names = compatibleVariables(fixtureLibrary, "fill").map(
      (variable) => variable.name,
    );
    expect(names[0]).toBe("action.primary");
    expect(names).not.toContain("space.4");
    const sizes = compatibleVariables(fixtureLibrary, "gap").map(
      (variable) => variable.name,
    );
    expect(sizes).toEqual(["radius.md", "space.4"]);
  });
});

describe("instances", () => {
  it("finds the definition and its override rules", () => {
    expect(componentOf(fixtureLibrary, fixtureNodes.upgrade)?.name).toBe(
      "Button",
    );
    expect(overrideBlock(button, "width")).toBeUndefined();
    expect(overrideBlock(button, "md:width")).toBeUndefined();
    expect(overrideBlock(button, "fill")).toBe("reserved");
    expect(overrideBlock(button, "gap")).toBe("notAllowed");
  });

  it("swaps only to components whose required props and filled slots match", () => {
    const names = compatibleComponents(fixtureLibrary, button, [
      "leadingIcon",
    ]).map((component) => component.name);
    expect(names).toEqual(["Link button"]);
  });

  it("groups children by slot", () => {
    const fills = slotFills(button, [fixtureNodes.icon]);
    expect(fills.map((fill) => [fill.slot.name, fill.nodes.length])).toEqual([
      ["leadingIcon", 1],
    ]);
  });
});

describe("ops", () => {
  it("builds one patch per node and labels multiple selections", () => {
    const ops = patchOps([fixtureNodes.card, fixtureNodes.avatar], {
      opacity: { kind: "number", value: 0.5, unit: "none" },
    });
    expect(ops).toHaveLength(2);
    expect(editLabel("Set", "opacity", 2)).toBe("Set opacity on 2 layers");
  });

  it("leaves componentId out of setInstance unless swapping", () => {
    expect(setInstanceOp("n_upgrade1", { reset: ["width"] })).toEqual({
      op: "setInstance",
      nodeId: "n_upgrade1",
      variants: {},
      props: {},
      reset: ["width"],
      resetAll: false,
    });
  });
});
