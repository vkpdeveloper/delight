import { describe, expect, it } from "vitest";
import { billingLibrary } from "./fixtures";
import { createTailwindCompiler, tailwindCompiler } from "./tailwind";
import { loadTailwindFromDisk } from "./test-tailwind";
import { tailwindThemeCss } from "./tokens";

describe("tailwind compiler", () => {
  it("builds CSS for arbitrary values, breakpoints and project tokens", async () => {
    const sources = await loadTailwindFromDisk();
    const compiler = await createTailwindCompiler(
      sources,
      tailwindThemeCss(billingLibrary()),
    );
    const css = compiler.build([
      "pt-[32px]",
      "md:pl-[64px]",
      "bg-primary",
      "gap-(--space-card)",
    ]);
    expect(css).toContain("padding-top: 32px");
    expect(css).toMatch(/@media[^{]*48rem/);
    expect(css).toContain("padding-left: 64px");
    expect(css).toContain("var(--primary)");
    expect(css).toContain("gap: var(--space-card)");
  });

  it("shares one compiler per loader and theme", async () => {
    const theme = tailwindThemeCss(billingLibrary());
    const first = tailwindCompiler(loadTailwindFromDisk, theme);
    const second = tailwindCompiler(loadTailwindFromDisk, theme);
    expect(first).toBe(second);
    await first;
  });
});
