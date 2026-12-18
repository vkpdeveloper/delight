import type { ComponentDefinition } from "@delight/protocol";
import { describe, expect, it } from "vitest";
import {
  breakingChanges,
  buildMigration,
  describeChange,
  emptyMigrationInputs,
  problemPlace,
  unansweredChanges,
  validateDefinition,
} from "./breaking";
import { BUTTON, fixtureLibrary } from "./fixtures";

function button(): ComponentDefinition {
  const found = fixtureLibrary().components.find((c) => c.id === BUTTON);
  if (!found) {
    throw new Error("fixture Button missing");
  }
  return found;
}

describe("breakingChanges", () => {
  it("finds nothing for a cosmetic edit", () => {
    const after = button();
    after.description = "Starts an action.";
    after.baseClasses += " shadow-xs";
    expect(breakingChanges(button(), after)).toEqual([]);
  });

  it("flags a removed variant option with the options left", () => {
    const after = button();
    const axis = after.variants[0];
    if (axis) {
      axis.options = axis.options.filter((option) => option.name !== "ghost");
    }
    expect(breakingChanges(button(), after)).toEqual([
      {
        kind: "variantOptionRemoved",
        axis: "variant",
        option: "ghost",
        remaining: ["primary", "secondary", "destructive"],
      },
    ]);
  });

  it("flags a removed axis and a property that became required", () => {
    const after = button();
    after.variants = after.variants.filter((axis) => axis.name !== "size");
    const loading = after.properties.find((p) => p.name === "loading");
    if (loading) {
      loading.required = true;
    }
    const kinds = breakingChanges(button(), after).map((change) => change.kind);
    expect(kinds).toEqual(["variantAxisRemoved", "requiredPropertyAdded"]);
  });

  it("flags a required property whose type changes or that is removed", () => {
    const changed = button();
    const label = changed.properties[0];
    if (label) {
      label.type = "number";
    }
    const change = breakingChanges(button(), changed)[0];
    expect(change).toMatchObject({
      kind: "requiredPropertyChanged",
      was: "text",
    });
    if (change) {
      expect(describeChange(change)).toBe(
        "The required property label changes from text. Give existing instances a new value.",
      );
    }
    const removed = button();
    removed.properties = removed.properties.slice(1);
    expect(breakingChanges(button(), removed)).toEqual([
      { kind: "requiredPropertyRemoved", name: "label" },
    ]);
  });
});

describe("migrations", () => {
  it("needs an answer for each removed option and new required value", () => {
    const after = button();
    const axis = after.variants[0];
    if (axis) {
      axis.options = axis.options.filter((option) => option.name !== "ghost");
    }
    const loading = after.properties.find((p) => p.name === "loading");
    if (loading) {
      loading.required = true;
    }
    const changes = breakingChanges(button(), after);
    const inputs = emptyMigrationInputs();
    expect(unansweredChanges(changes, inputs)).toEqual([
      "variant:variant:ghost",
      "property:loading",
    ]);

    inputs.variantOptions = { variant: { ghost: "secondary" } };
    inputs.propertyValues = { loading: "maybe" };
    expect(unansweredChanges(changes, inputs)).toEqual(["property:loading"]);

    inputs.propertyValues = { loading: "false" };
    expect(unansweredChanges(changes, inputs)).toEqual([]);
    expect(buildMigration(changes, inputs)).toEqual({
      variantOptions: { variant: { ghost: "secondary" } },
      propertyValues: { loading: false },
    });
  });

  it("sends no migration when nothing needs an answer", () => {
    const after = button();
    after.variants = after.variants.filter((axis) => axis.name !== "size");
    const changes = breakingChanges(button(), after);
    expect(buildMigration(changes, emptyMigrationInputs())).toBeUndefined();
  });
});

describe("validateDefinition", () => {
  it("accepts the fixture components", () => {
    for (const component of fixtureLibrary().components) {
      expect(validateDefinition(component)).toEqual([]);
    }
  });

  it("names the offending path", () => {
    const draft = button();
    draft.name = "button";
    const size = draft.variants[1];
    if (size) {
      size.defaultOption = "xl";
    }
    const label = draft.properties[0];
    if (label) {
      draft.properties.push({ ...label });
    }
    expect(validateDefinition(draft).map((problem) => problem.path)).toEqual([
      "name",
      "properties.label",
      "variants.size.defaultOption",
    ]);
  });
});

describe("problemPlace", () => {
  it("names where a problem is in the editor's words", () => {
    expect(problemPlace("name")).toBe("Component name");
    expect(problemPlace("properties.label.name")).toBe("Property “label”");
    expect(problemPlace("properties.2.options")).toBe("Property 3");
    expect(problemPlace("variants.size.defaultOption")).toBe("Variant “size”");
  });
});
