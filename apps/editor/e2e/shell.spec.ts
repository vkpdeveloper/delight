import AxeBuilder from "@axe-core/playwright";
import { expect, type Page, test } from "@playwright/test";

const WIDTHS = [
  { name: "phone", width: 390, height: 844 },
  { name: "agent pane", width: 800, height: 900 },
  { name: "laptop", width: 1280, height: 800 },
  { name: "desktop", width: 1440, height: 900 },
] as const;

async function open(page: Page, theme: "light" | "dark") {
  await page.addInitScript((value) => {
    window.localStorage.setItem("delight.editor-theme", value);
  }, theme);
  await page.goto("/stand-in");
  await expect(page.getByRole("main", { name: "Canvas" })).toBeVisible();
}

for (const theme of ["light", "dark"] as const) {
  for (const size of WIDTHS) {
    test(`${size.name} in the ${theme} theme has no horizontal scroll and passes axe`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: size.width, height: size.height });
      await open(page, theme);

      const overflow = await page.evaluate(() => ({
        page: document.documentElement.scrollWidth - window.innerWidth,
        body: document.body.scrollWidth - window.innerWidth,
      }));
      expect(overflow.page).toBeLessThanOrEqual(0);
      expect(overflow.body).toBeLessThanOrEqual(0);

      const results = await new AxeBuilder({ page })
        .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"])
        .analyze();
      expect(results.violations).toEqual([]);
    });
  }
}

test("switching the editor theme leaves the artboards as they were", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, "light");
  const artboard = page.locator(".delight-artboard").first();
  const before = await artboard.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  );
  await page.keyboard.press("Control+Alt+KeyT");
  await expect(page.locator("html")).toHaveClass(/dark/);
  const after = await artboard.evaluate(
    (element) => getComputedStyle(element).backgroundColor,
  );
  expect(after).toBe(before);
});

test("the agent pane keeps selection and zoom while it is resized", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, "light");
  await page.locator('[data-node-id="billing-title"]').click();
  await expect(page.locator('[data-node-id="billing-title"]')).toHaveAttribute(
    "data-selected",
    "",
  );
  const zoom = page.getByRole("button", { name: /^Zoom, / });
  const label = await zoom.getAttribute("aria-label");

  await page.setViewportSize({ width: 800, height: 900 });
  await expect(page.locator('[data-node-id="billing-title"]')).toHaveAttribute(
    "data-selected",
    "",
  );
  await expect(zoom).toHaveAttribute("aria-label", label ?? "");

  await page.getByRole("button", { name: "Layers", exact: true }).click();
  await expect(
    page.getByRole("complementary", { name: "Layers", exact: true }),
  ).not.toHaveAttribute("inert");
  await page.getByRole("button", { name: "Inspector", exact: true }).click();
  await expect(
    page.getByRole("complementary", { name: "Layers", exact: true }),
  ).toHaveAttribute("inert");
});

test("reduced motion turns off the agent animations", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, "light");
  const animations = await page.evaluate(
    () =>
      document
        .getAnimations()
        .filter(
          (animation) =>
            animation instanceof CSSAnimation &&
            animation.animationName.startsWith("agent"),
        ).length,
  );
  expect(animations).toBe(0);
});
