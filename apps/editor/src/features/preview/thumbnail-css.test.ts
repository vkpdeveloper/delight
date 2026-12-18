import { describe, expect, it } from "vitest";
import {
  billingLibrary,
  COLOR,
  COMFORTABLE,
  DARK,
  DENSITY,
  LIGHT,
} from "./fixtures";
import { createTailwindCompiler } from "./tailwind";
import { loadTailwindFromDisk } from "./test-tailwind";
import {
  hostTokenCss,
  propertyDefaultsCss,
  thumbnailModes,
} from "./thumbnail-css";

describe("propertyDefaultsCss", () => {
  it("turns Tailwind's registered properties into plain defaults", async () => {
    const compiler = await createTailwindCompiler(
      await loadTailwindFromDisk(),
      "",
    );
    const css = compiler.build(["border", "shadow-xs"]);
    expect(css).toContain("@property --tw-border-style");
    const defaults = propertyDefaultsCss(css);
    expect(defaults).toContain("@layer properties");
    expect(defaults).toContain(":host, *, ::before, ::after, ::backdrop");
    expect(defaults).toContain("--tw-border-style: solid;");
    expect(defaults).toContain("--tw-shadow: 0 0 #0000;");
  });

  it("leaves a property without an initial value unset", () => {
    const css =
      '@property --tw-ring-inset { syntax: "*"; inherits: false; }\n@property --tw-ring-inset { syntax: "*"; inherits: false; }';
    const defaults = propertyDefaultsCss(css);
    expect(defaults.match(/--tw-ring-inset: initial;/g)).toHaveLength(1);
  });

  it("adds nothing when the CSS registers no properties", () => {
    expect(propertyDefaultsCss(".a { color: red; }")).toBe("");
  });
});

describe("hostTokenCss", () => {
  it("puts the project's tokens on the shadow host in the chosen modes", () => {
    const library = billingLibrary();
    const dark = hostTokenCss(library, { [COLOR]: DARK });
    expect(dark.startsWith(":host {")).toBe(true);
    expect(dark).toContain("--background: #0B0B10;");
    expect(dark).toContain("--primary: #A5B4FC;");
    const light = hostTokenCss(library, { [COLOR]: LIGHT });
    expect(light).toContain("--background: #FFFFFF;");
  });
});

describe("thumbnailModes", () => {
  it("follows the editor's theme for Light and Dark, defaults elsewhere", () => {
    const library = billingLibrary();
    expect(thumbnailModes(library, "dark")).toEqual({
      [COLOR]: DARK,
      [DENSITY]: COMFORTABLE,
    });
    expect(thumbnailModes(library, "light")).toEqual({
      [COLOR]: LIGHT,
      [DENSITY]: COMFORTABLE,
    });
  });

  it("keeps the default when a collection has no Light and Dark modes", () => {
    const library = billingLibrary();
    const color = library.collections.find((item) => item.id === COLOR);
    if (!color) throw new Error("The fixture has no Color collection.");
    color.modes = color.modes.map((mode) => ({
      ...mode,
      name: mode.id === DARK ? "Night" : "Day",
    }));
    expect(thumbnailModes(library, "dark")[COLOR]).toBe(LIGHT);
  });
});
