import { describe, expect, it } from "vitest";
import { fixtureLibrary, fixtureNodes } from "./fixtures";
import { classEdit } from "./tailwind/bridge";
import { standInTailwind } from "./tailwind/stand-in";

const context = { library: fixtureLibrary };
const { toClasses, fromClasses } = standInTailwind;

describe("Tailwind stand-in", () => {
  it("writes a frame's classes and reads them back", () => {
    const props = fixtureNodes.card.props;
    const classes = toClasses(props, context);
    expect(classes).toBe("flex flex-col gap-4 p-6 w-90 rounded-xl bg-primary");
    const back = fromClasses(classes, context);
    expect(back.problems).toEqual([]);
    expect(back.props.gap).toEqual({ kind: "number", value: 16, unit: "px" });
    expect(back.props.fill).toEqual({
      kind: "token",
      variableId: "var_actionprimary",
    });
  });

  it("names a value off the scale exactly instead of rounding it", () => {
    expect(
      toClasses({ gap: { kind: "number", value: 15, unit: "px" } }, context),
    ).toBe("gap-[15px]");
    expect(fromClasses("gap-[15px]", context).props.gap).toEqual({
      kind: "number",
      value: 15,
      unit: "px",
    });
  });

  it("reads 16 px as gap-4 only because the scale resolves it", () => {
    expect(fromClasses("gap-4", context).props.gap).toEqual({
      kind: "number",
      value: 16,
      unit: "px",
    });
  });

  it("refuses classes it cannot read", () => {
    expect(fromClasses("gap-4 bogus", context).problems).toEqual([
      { className: "bogus", message: "No property matches this class" },
    ]);
    expect(fromClasses("md:gap-4", context).problems).toHaveLength(1);
    expect(fromClasses("gap-4 gap-6", context).problems).toHaveLength(1);
    expect(fromClasses("bg-nothing", context).problems).toHaveLength(1);
  });

  it("asks instead of guessing when a class matches several tokens", () => {
    const library = structuredClone(fixtureLibrary);
    const copy = structuredClone(library.variables[2]);
    if (copy === undefined) throw new Error("no variable");
    copy.id = "var_actioncopy1";
    library.variables.push(copy);
    const read = fromClasses("bg-primary", { library });
    expect(read.problems[0]?.message).toContain("matches 2 tokens");
  });

  it("hides a width that a sizing mode overrides", () => {
    expect(
      toClasses(
        {
          widthMode: { kind: "string", value: "fill" },
          width: { kind: "number", value: 200, unit: "px" },
        },
        context,
      ),
    ).toBe("w-full");
  });
});

describe("classEdit", () => {
  it("changes only what was edited and leaves unexpressed props alone", () => {
    const props = fixtureNodes.card.props;
    const edit = classEdit(
      standInTailwind,
      props,
      "flex flex-col gap-6 p-6 w-90 rounded-xl",
      context,
    );
    expect(edit).toEqual({
      set: { gap: { kind: "number", value: 24, unit: "px" } },
      unset: ["fill"],
      problems: [],
    });
  });

  it("applies nothing while a class has a problem", () => {
    const edit = classEdit(
      standInTailwind,
      fixtureNodes.card.props,
      "flex nope",
      context,
    );
    expect(edit.set).toEqual({});
    expect(edit.unset).toEqual([]);
    expect(edit.problems).toHaveLength(1);
  });
});
