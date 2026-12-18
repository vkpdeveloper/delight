import type {
  ComponentDefinition,
  ComponentMigration,
  ComponentProperty,
  ScalarValue,
} from "@delight/protocol";

/** A definition change that existing instances can't follow on their own. */
export type BreakingChange =
  | {
      kind: "variantOptionRemoved";
      axis: string;
      option: string;
      /** Options the axis still has, to move instances onto. */
      remaining: string[];
    }
  | { kind: "variantAxisRemoved"; axis: string }
  | { kind: "requiredPropertyAdded"; property: ComponentProperty }
  | {
      kind: "requiredPropertyChanged";
      property: ComponentProperty;
      was: string;
    }
  | { kind: "requiredPropertyRemoved"; name: string };

/** A stable key for one breaking change, used for form fields and lists. */
export function changeKey(change: BreakingChange): string {
  switch (change.kind) {
    case "variantOptionRemoved":
      return `variant:${change.axis}:${change.option}`;
    case "variantAxisRemoved":
      return `axis:${change.axis}`;
    case "requiredPropertyAdded":
    case "requiredPropertyChanged":
      return `property:${change.property.name}`;
    case "requiredPropertyRemoved":
      return `removed:${change.name}`;
  }
}

/** One sentence that says what changed and what instances need. */
export function describeChange(change: BreakingChange): string {
  switch (change.kind) {
    case "variantOptionRemoved":
      return `The ${change.option} option of ${change.axis} is removed. Pick the option its instances move to.`;
    case "variantAxisRemoved":
      return `The ${change.axis} variant is removed, so instances lose their ${change.axis} choice.`;
    case "requiredPropertyAdded":
      return `${change.property.name} is now a required property. Give existing instances a value.`;
    case "requiredPropertyChanged":
      return `The required property ${change.property.name} changes from ${change.was}. Give existing instances a new value.`;
    case "requiredPropertyRemoved":
      return `The required property ${change.name} is removed, so instances drop their value for it.`;
  }
}

/** A property's type as the component editor names it, such as "Choice". */
function propertySignature(property: ComponentProperty): string {
  switch (property.type) {
    case "enum":
      return `a choice of ${property.options.join(", ")}`;
    case "boolean":
      return "true or false";
    case "number":
      return "a number";
    default:
      return "text";
  }
}

/** Compares a published definition with a draft and lists breaking changes. */
export function breakingChanges(
  before: ComponentDefinition,
  after: ComponentDefinition,
): BreakingChange[] {
  const changes: BreakingChange[] = [];
  for (const axis of before.variants) {
    const next = after.variants.find(
      (candidate) => candidate.name === axis.name,
    );
    if (!next) {
      changes.push({ kind: "variantAxisRemoved", axis: axis.name });
      continue;
    }
    const remaining = next.options.map((option) => option.name);
    for (const option of axis.options) {
      if (!remaining.includes(option.name)) {
        changes.push({
          kind: "variantOptionRemoved",
          axis: axis.name,
          option: option.name,
          remaining,
        });
      }
    }
  }
  for (const property of after.properties) {
    if (!property.required) {
      continue;
    }
    const old = before.properties.find(
      (candidate) => candidate.name === property.name,
    );
    if (!old?.required) {
      changes.push({ kind: "requiredPropertyAdded", property });
    } else if (propertySignature(old) !== propertySignature(property)) {
      changes.push({
        kind: "requiredPropertyChanged",
        property,
        was: propertySignature(old),
      });
    }
  }
  for (const property of before.properties) {
    if (
      property.required &&
      !after.properties.some((candidate) => candidate.name === property.name)
    ) {
      changes.push({ kind: "requiredPropertyRemoved", name: property.name });
    }
  }
  return changes;
}

/** What the person has chosen so far for each change that needs an answer. */
export interface MigrationInputs {
  /** Per axis, removed option to the option it moves to. */
  variantOptions: Record<string, Record<string, string>>;
  /** Per property, the raw text typed for it. */
  propertyValues: Record<string, string>;
}

export const emptyMigrationInputs = (): MigrationInputs => ({
  variantOptions: {},
  propertyValues: {},
});

/** Whether a change needs the person to choose something. */
export function needsAnswer(change: BreakingChange): boolean {
  return (
    change.kind === "variantOptionRemoved" ||
    change.kind === "requiredPropertyAdded" ||
    change.kind === "requiredPropertyChanged"
  );
}

/** Reads typed text as a value of the property's type. */
export function parsePropertyValue(
  property: ComponentProperty,
  text: string,
): ScalarValue | undefined {
  const trimmed = text.trim();
  switch (property.type) {
    case "boolean":
      return trimmed === "true"
        ? true
        : trimmed === "false"
          ? false
          : undefined;
    case "number": {
      if (trimmed === "") {
        return undefined;
      }
      const value = Number(trimmed);
      return Number.isFinite(value) ? value : undefined;
    }
    case "enum":
      return property.options.includes(trimmed) ? trimmed : undefined;
    case "string":
      return trimmed === "" ? undefined : text;
  }
}

/** Changes that still need an answer, by key. */
export function unansweredChanges(
  changes: readonly BreakingChange[],
  inputs: MigrationInputs,
): string[] {
  const missing: string[] = [];
  for (const change of changes) {
    if (change.kind === "variantOptionRemoved") {
      const target = inputs.variantOptions[change.axis]?.[change.option];
      if (!target || !change.remaining.includes(target)) {
        missing.push(changeKey(change));
      }
    } else if (
      change.kind === "requiredPropertyAdded" ||
      change.kind === "requiredPropertyChanged"
    ) {
      const text = inputs.propertyValues[change.property.name] ?? "";
      if (parsePropertyValue(change.property, text) === undefined) {
        missing.push(changeKey(change));
      }
    }
  }
  return missing;
}

/** The migration sent with `updateComponent`, or undefined when none is needed. */
export function buildMigration(
  changes: readonly BreakingChange[],
  inputs: MigrationInputs,
): ComponentMigration | undefined {
  if (!changes.some(needsAnswer)) {
    return undefined;
  }
  const migration: ComponentMigration = {
    variantOptions: {},
    propertyValues: {},
  };
  for (const change of changes) {
    if (change.kind === "variantOptionRemoved") {
      const target = inputs.variantOptions[change.axis]?.[change.option];
      if (target) {
        const axis = migration.variantOptions[change.axis] ?? {};
        axis[change.option] = target;
        migration.variantOptions[change.axis] = axis;
      }
    } else if (
      change.kind === "requiredPropertyAdded" ||
      change.kind === "requiredPropertyChanged"
    ) {
      const value = parsePropertyValue(
        change.property,
        inputs.propertyValues[change.property.name] ?? "",
      );
      if (value !== undefined) {
        migration.propertyValues[change.property.name] = value;
      }
    }
  }
  return migration;
}

/**
 * Where a problem is, in the words the component editor uses: "Component
 * name", "Property “label”" or "Variant “size”".
 */
export function problemPlace(path: string): string {
  const [section, name] = path.split(".");
  const named = (word: string) => {
    if (name === undefined || name === "") return word;
    const index = Number(name);
    return Number.isInteger(index)
      ? `${word} ${index + 1}`
      : `${word} “${name}”`;
  };
  if (section === "properties") return named("Property");
  if (section === "variants") return named("Variant");
  return "Component name";
}

/** A problem in the draft that stops it from being published. */
export interface DefinitionProblem {
  message: string;
  /** Where in the definition, such as `variants.size.defaultOption`. */
  path: string;
}

const JSX_NAME = /^[A-Z][A-Za-z0-9]*$/;
const PROP_NAME = /^[a-z][A-Za-z0-9]*$/;

/** Checks a draft definition before it is previewed or published. */
export function validateDefinition(
  definition: ComponentDefinition,
): DefinitionProblem[] {
  const problems: DefinitionProblem[] = [];
  if (!JSX_NAME.test(definition.name)) {
    problems.push({
      message:
        "Component names start with a capital letter and use only letters and numbers, like Button.",
      path: "name",
    });
  }
  const seenProps = new Set<string>();
  definition.properties.forEach((property, index) => {
    const path = `properties.${property.name || index}`;
    if (!PROP_NAME.test(property.name)) {
      problems.push({
        message: "Property names start with a lowercase letter, like label.",
        path: `${path}.name`,
      });
    } else if (seenProps.has(property.name)) {
      problems.push({ message: `${property.name} is listed twice.`, path });
    }
    seenProps.add(property.name);
    if (property.type === "enum" && property.options.length === 0) {
      problems.push({
        message: "A choice property needs at least one option.",
        path: `${path}.options`,
      });
    }
  });
  const seenAxes = new Set<string>();
  definition.variants.forEach((axis, index) => {
    const path = `variants.${axis.name || index}`;
    if (!PROP_NAME.test(axis.name)) {
      problems.push({
        message: "Variant names start with a lowercase letter, like size.",
        path: `${path}.name`,
      });
    } else if (seenAxes.has(axis.name)) {
      problems.push({ message: `${axis.name} is listed twice.`, path });
    }
    seenAxes.add(axis.name);
    if (axis.options.length === 0) {
      problems.push({ message: "A variant needs at least one option.", path });
    }
    const names = axis.options.map((option) => option.name);
    if (new Set(names).size !== names.length) {
      problems.push({
        message: "Each option needs its own name.",
        path: `${path}.options`,
      });
    }
    if (names.some((name) => name.trim() === "")) {
      problems.push({
        message: "Every option needs a name.",
        path: `${path}.options`,
      });
    }
    if (axis.options.length > 0 && !names.includes(axis.defaultOption)) {
      problems.push({
        message: "The default must be one of the options.",
        path: `${path}.defaultOption`,
      });
    }
  });
  return problems;
}
