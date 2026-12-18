import { describe, expect, it } from "vitest";
import {
  billingLibrary,
  COLOR,
  COMPACT,
  DARK,
  DENSITY,
  LIGHT,
} from "./fixtures";
import {
  effectiveModes,
  resolveVariable,
  safeCssValue,
  tailwindThemeCss,
  themeKey,
  tokenCss,
} from "./tokens";

describe("effectiveModes", () => {
  it("prefers a preview override, then the saved mode, then the default", () => {
    const library = billingLibrary();
    expect(effectiveModes(library, {}, {})).toEqual({
      [COLOR]: LIGHT,
      [DENSITY]: "mode_comfort01",
    });
    expect(effectiveModes(library, { [COLOR]: DARK }, {})[COLOR]).toBe(DARK);
    expect(
      effectiveModes(library, { [COLOR]: DARK }, { [COLOR]: LIGHT })[COLOR],
    ).toBe(LIGHT);
  });

  it("ignores a mode the collection does not have", () => {
    const library = billingLibrary();
    expect(effectiveModes(library, {}, { [COLOR]: COMPACT })[COLOR]).toBe(
      LIGHT,
    );
  });
});

describe("resolveVariable", () => {
  it("follows aliases in the chosen mode", () => {
    const library = billingLibrary();
    expect(
      resolveVariable(library, "var_primary01", { [COLOR]: LIGHT }),
    ).toEqual({ kind: "color", value: "#4F46E5" });
    expect(
      resolveVariable(library, "var_primary01", { [COLOR]: DARK }),
    ).toEqual({ kind: "color", value: "#A5B4FC" });
  });

  it("returns nothing for an alias cycle", () => {
    const library = billingLibrary();
    const primary = library.variables.find(
      (item) => item.id === "var_indigo600",
    );
    if (!primary) throw new Error("fixture");
    primary.values[LIGHT] = { kind: "alias", variableId: "var_primary01" };
    expect(
      resolveVariable(library, "var_primary01", { [COLOR]: LIGHT }),
    ).toBeUndefined();
  });
});

describe("tokenCss", () => {
  it("writes every token for the modes shown", () => {
    const library = billingLibrary();
    const light = tokenCss(library, effectiveModes(library, {}, {}));
    expect(light).toContain("--primary: #4F46E5;");
    expect(light).toContain("--space-card: 24px;");
    const compactDark = tokenCss(
      library,
      effectiveModes(library, {}, { [COLOR]: DARK, [DENSITY]: COMPACT }),
    );
    expect(compactDark).toContain("--primary: #A5B4FC;");
    expect(compactDark).toContain("--space-card: 12px;");
  });

  it("drops values that could break out of the declaration", () => {
    expect(safeCssValue("red; } body { color: blue")).toBeUndefined();
    expect(safeCssValue("</style>")).toBeUndefined();
    expect(safeCssValue("#4F46E5")).toBe("#4F46E5");
  });
});

describe("tailwindThemeCss", () => {
  it("exposes project colors to Tailwind's color utilities", () => {
    const library = billingLibrary();
    const css = tailwindThemeCss(library);
    expect(css).toContain("@theme inline {");
    expect(css).toContain("--color-primary: var(--primary);");
    expect(css).not.toContain("space-card");
    expect(css).not.toContain("--radius-md");
  });

  it("derives the rounded scale from a project radius, as the export does", () => {
    const library = billingLibrary();
    const space = library.variables.find(
      (item) => item.id === "var_spacecard",
    );
    if (!space) throw new Error("fixture");
    library.variables.push({
      ...space,
      id: "var_radius01",
      cssName: "--radius",
    });
    const css = tailwindThemeCss(library);
    expect(css).toContain("--radius-sm: calc(var(--radius) - 4px);");
    expect(css).toContain("--radius-md: calc(var(--radius) - 2px);");
    expect(css).toContain("--radius-lg: var(--radius);");
    expect(css).toContain("--radius-xl: calc(var(--radius) + 4px);");
  });

  it("strips a namespace the name already carries", () => {
    const library = billingLibrary();
    const primary = library.variables.find(
      (item) => item.id === "var_primary01",
    );
    if (!primary) throw new Error("fixture");
    expect(themeKey(primary)).toBe("primary");
    expect(themeKey({ ...primary, cssName: "--color-brand" })).toBe("brand");
  });
});
