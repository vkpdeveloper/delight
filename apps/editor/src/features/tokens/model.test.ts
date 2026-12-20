import { describe, expect, it } from "vitest";
import {
  COLOR,
  DARK,
  fixtureArtboards,
  fixtureLibrary,
  LIGHT,
} from "@/features/library/fixtures";
import { fixtureUsages } from "./fixtures";
import {
  aliasCandidates,
  allDependents,
  artboardsByMode,
  groupVariables,
  indexLibrary,
  parseColor,
  parseDimension,
  planRename,
  referencesOf,
  referencesTo,
  resolve,
  shadowFallbackColor,
  validateName,
  validateValue,
} from "./model";

const index = indexLibrary(fixtureLibrary());
const get = (id: string) => {
  const variable = index.variables.get(id);
  if (!variable) {
    throw new Error(`missing fixture ${id}`);
  }
  return variable;
};

describe("resolve", () => {
  it("follows the chain from a component token to a primitive per mode", () => {
    const dark = resolve(index, "var_buttonprimaryfill", DARK);
    expect(dark.ok).toBe(true);
    expect(dark.chain.map((step) => step.variable.name)).toEqual([
      "button.primary.fill",
      "action.primary",
      "indigo.400",
    ]);
    expect(dark.ok && dark.value).toEqual({ kind: "color", value: "#818cf8" });

    const light = resolve(index, "var_buttonprimaryfill", LIGHT);
    expect(light.ok && light.value).toEqual({
      kind: "color",
      value: "#4f46e5",
    });
  });

  it("reads a single-mode collection through its default mode", () => {
    const result = resolve(index, "var_actionprimary", DARK);
    expect(result.chain[1]?.modeId).toBe("mode_valuemode");
  });
});

describe("dependents and alias candidates", () => {
  it("finds every token that depends on a token", () => {
    expect(allDependents(index, "var_indigo600").map((v) => v.name)).toEqual([
      "action.primary",
      "button.primary.fill",
    ]);
  });

  it("never offers a token that would make a loop or has another type", () => {
    const names = aliasCandidates(index, get("var_actionprimary")).map(
      (v) => v.name,
    );
    expect(names).not.toContain("action.primary");
    expect(names).not.toContain("button.primary.fill");
    expect(names).not.toContain("space.2");
    expect(names).toContain("indigo.300");
    // Primitives come before semantic tokens.
    expect(names.indexOf("indigo.300")).toBeLessThan(
      names.indexOf("surface.default"),
    );
  });
});

describe("validateValue", () => {
  it("rejects an alias that makes a loop and shows the path", () => {
    const problem = validateValue(index, get("var_actionprimary"), DARK, {
      kind: "alias",
      variableId: "var_buttonprimaryfill",
    });
    expect(problem?.code).toBe("token_cycle");
    expect(problem?.path).toBe(
      "action.primary → button.primary.fill → action.primary",
    );
  });

  it("rejects an alias to another type", () => {
    const problem = validateValue(index, get("var_actionprimary"), DARK, {
      kind: "alias",
      variableId: "var_space2",
    });
    expect(problem?.code).toBe("type_mismatch");
    expect(problem?.path).toBe("action.primary (Dark) → space.2");
  });

  it("rejects an alias to a token that doesn't exist", () => {
    const problem = validateValue(index, get("var_actionprimary"), LIGHT, {
      kind: "alias",
      variableId: "var_doesnotexist",
    });
    expect(problem?.code).toBe("unresolved_alias");
  });

  it("checks token references inside type styles", () => {
    const body = get("var_typebody");
    const value = body.values.mode_foundation;
    if (value?.kind !== "typography") {
      throw new Error("fixture type.body is a type style");
    }
    const problem = validateValue(index, body, "mode_foundation", {
      ...value,
      fontSize: { kind: "token", variableId: "var_actionprimary" },
    });
    expect(problem?.code).toBe("type_mismatch");
    expect(problem?.path).toBe("type.body.fontSize → action.primary");
  });

  it("checks color tokens inside shadows", () => {
    const raised = get("var_shadowraised");
    const value = raised.values.mode_foundation;
    if (value?.kind !== "shadow") {
      throw new Error("fixture shadow.raised is a shadow");
    }
    const [layer] = value.value;
    if (!layer) {
      throw new Error("fixture shadow.raised has a layer");
    }
    const wrongType = validateValue(index, raised, "mode_foundation", {
      kind: "shadow",
      value: [{ ...layer, colorToken: { variableId: "var_space2" } }],
    });
    expect(wrongType?.code).toBe("type_mismatch");
    expect(wrongType?.path).toBe("shadow.raised.shadows[0].color → space.2");

    const bound = {
      kind: "shadow" as const,
      value: [
        {
          ...layer,
          color: "#4f46e5",
          colorToken: { variableId: "var_actionprimary" },
        },
      ],
    };
    expect(
      validateValue(index, raised, "mode_foundation", bound),
    ).toBeUndefined();
    expect(referencesOf(bound)).toEqual(["var_actionprimary"]);
  });

  it("keeps a token-colored shadow's fallback at the default mode value", () => {
    expect(shadowFallbackColor(index, "var_actionprimary")).toBe("#4f46e5");
    expect(shadowFallbackColor(index, "var_space2")).toBeUndefined();
  });

  it("accepts a plain new color", () => {
    expect(
      validateValue(index, get("var_actionprimary"), DARK, {
        kind: "color",
        value: "#6366f1",
      }),
    ).toBeUndefined();
  });
});

describe("names", () => {
  it("validates dot paths and clashes in the collection", () => {
    expect(validateName(index, "action.brand", COLOR)).toBeUndefined();
    expect(validateName(index, "Action.Brand", COLOR)).toMatch(/lowercase/);
    expect(validateName(index, "action..brand", COLOR)).toMatch(/two dots/);
    expect(validateName(index, "action.primary", COLOR)).toMatch(/already/);
    expect(
      validateName(index, "action.primary", COLOR, "var_actionprimary"),
    ).toBeUndefined();
  });

  it("flags the CSS name change on rename and keeps custom CSS names", () => {
    const plan = planRename(get("var_actionprimary"), "action.brand");
    expect(plan).toMatchObject({
      name: "action.brand",
      cssName: "--action-brand",
      cssChanged: true,
    });
    const kept = planRename(get("var_actionprimary"), "action.brand", {
      changeCssName: false,
    });
    expect(kept.cssChanged).toBe(false);
    const custom = planRename(get("var_surfacedefault"), "surface.base");
    expect(custom).toMatchObject({
      cssName: "--background",
      cssChanged: false,
    });
  });
});

describe("references and impact", () => {
  it("lists token and layer paths that use a token", () => {
    const refs = referencesTo(
      index,
      get("var_actionprimary"),
      fixtureUsages.var_actionprimary ?? [],
    );
    expect(refs.tokenPaths).toEqual([
      "button.primary.fill → action.primary (Light, Dark)",
    ]);
    expect(refs.layerPaths).toEqual(["Settings › Save link › Text color"]);
  });

  it("groups affected artboards by the mode they show", () => {
    const color = index.collections.get(COLOR);
    if (!color) {
      throw new Error("fixture Color collection");
    }
    const groups = artboardsByMode(color, fixtureArtboards, [
      "ab_checkoutlight",
      "ab_checkoutdark",
      "ab_settingspage",
    ]);
    expect(
      groups.map((g) => [g.modeName, g.artboards.map((a) => a.name)]),
    ).toEqual([
      ["Light", ["Checkout / Light", "Settings"]],
      ["Dark", ["Checkout / Dark"]],
    ]);
  });

  it("groups tokens by their dot path", () => {
    const groups = groupVariables(
      index.library.variables.filter((v) => v.collectionId === COLOR),
    );
    expect(groups.map((g) => g.path)).toEqual([
      "action",
      "button.primary",
      "surface",
    ]);
  });
});

describe("parsing", () => {
  it("normalizes colors and rejects other text", () => {
    expect(parseColor("#ABC")).toEqual({ ok: true, value: "#aabbcc" });
    expect(parseColor("oklch(0.55 0.2 277 / 0.9)").ok).toBe(true);
    expect(parseColor("##ffda61")).toEqual({ ok: true, value: "#ffda61" });
    expect(parseColor("ffda61")).toEqual({ ok: true, value: "#ffda61" });
    expect(parseColor("rgb(255, 218, 97)")).toEqual({
      ok: true,
      value: "#ffda61",
    });
    expect(parseColor("blue")).toEqual({ ok: true, value: "#0000ff" });
    expect(parseColor("wide").ok).toBe(false);
  });

  it("reads sizes with units", () => {
    expect(parseDimension("1.5rem", "px")).toEqual({
      ok: true,
      value: { value: 1.5, unit: "rem" },
    });
    expect(parseDimension("50%", "px")).toEqual({
      ok: true,
      value: { value: 50, unit: "percent" },
    });
    expect(parseDimension("12", "px")).toEqual({
      ok: true,
      value: { value: 12, unit: "px" },
    });
    expect(parseDimension("12pt", "px").ok).toBe(false);
  });
});
