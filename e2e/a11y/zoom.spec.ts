// Browser zoom at 200%: a 1440×900 and a 1280×800 window zoomed to 200%
// leave 720×450 and 640×400 CSS pixels at twice the pixel density. The
// editor reflows into its narrow layout; nothing scrolls sideways, the
// selection stays in sight, and every control in each drawer and dialog
// fits the window or can be scrolled to.

import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  expectBarInWindow,
  expectInSight,
  expectNoSidewaysScroll,
} from "../layouts/support";
import { DelightServer } from "../support/server";
import {
  expectNoAxeViolations,
  focusCanvas,
  modKey,
  openEditor,
  settle,
  THEME_NAMES,
  THEMES,
} from "./support";

let server: DelightServer;

test.beforeAll(async () => {
  server = await DelightServer.start();
});

test.afterAll(async () => {
  await server.stop();
});

const ZOOMED = [
  { name: "1440×900 at 200%", viewport: { width: 720, height: 450 } },
  { name: "1280×800 at 200%", viewport: { width: 640, height: 400 } },
] as const;

/**
 * Controls inside `scope` that stick out of the window sideways, or that
 * can't be brought into view by scrolling their panel.
 */
async function unreachable(scope: Locator): Promise<string[]> {
  return scope.evaluate((root) => {
    const out: string[] = [];
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const controls = root.querySelectorAll<HTMLElement>(
      'button, a[href], input:not([type=hidden]), select, textarea, [role=tab], [role=button], [role=option], [role=menuitem], [tabindex]:not([tabindex="-1"])',
    );
    for (const control of controls) {
      if (control.closest("[inert]")) continue;
      const before = control.getBoundingClientRect();
      if (before.width <= 1 || before.height <= 1) continue;
      control.scrollIntoView({ block: "nearest", inline: "nearest" });
      const r = control.getBoundingClientRect();
      const name =
        control.getAttribute("aria-label") ||
        (control.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40) ||
        control.tagName.toLowerCase();
      if (r.left < -0.5 || r.right > vw + 0.5) {
        out.push(
          `${name}: x ${Math.round(r.left)}–${Math.round(r.right)} of ${vw}`,
        );
      } else if (r.top < -0.5 || r.bottom > vh + 0.5) {
        out.push(
          `${name}: y ${Math.round(r.top)}–${Math.round(r.bottom)} of ${vh}`,
        );
      }
    }
    return out;
  });
}

async function expectInsideWindow(page: Page, target: Locator, what: string) {
  const box = await target.boundingBox();
  const size = page.viewportSize();
  expect(box, `${what} is on screen`).not.toBeNull();
  if (!box || !size) return;
  expect(box.x, `${what} starts inside the window`).toBeGreaterThanOrEqual(
    -0.5,
  );
  expect(
    box.x + box.width,
    `${what} ends inside the window`,
  ).toBeLessThanOrEqual(size.width + 0.5);
}

for (const zoom of ZOOMED) {
  test.describe(zoom.name, () => {
    test.use({ viewport: zoom.viewport, deviceScaleFactor: 2 });

    test("the editor reflows with the selection in sight and no sideways scroll", async ({
      page,
    }) => {
      await openEditor(page, server);
      await expect(page.locator("[data-layout]")).not.toHaveAttribute(
        "data-layout",
        "full",
      );
      await expectInSight(page);
      await expectNoSidewaysScroll(page);
      await expectBarInWindow(page);
    });

    test("each drawer fits the window and every control in it can be reached", async ({
      page,
    }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await openEditor(page, server);
      for (const [keys, name] of [
        ["Alt+Digit1", "Layers"],
        ["Alt+Digit8", "Inspector"],
      ] as const) {
        await focusCanvas(page);
        await page.keyboard.press(keys);
        const drawer = page.getByRole("complementary", { name, exact: true });
        await expect(drawer).not.toHaveAttribute("inert", "");
        await settle(page);
        await expectInsideWindow(page, drawer, `the ${name} drawer`);
        expect(
          await unreachable(drawer),
          `${name} controls out of reach`,
        ).toEqual([]);
        await expectNoSidewaysScroll(page);
        await page.keyboard.press("Escape");
      }
    });

    test("dialogs and menus fit the window", async ({ page }) => {
      await page.emulateMedia({ reducedMotion: "reduce" });
      await openEditor(page, server);
      const mod = await modKey(page);

      await focusCanvas(page);
      await page.keyboard.press(`${mod}+KeyK`);
      const command = page.getByRole("dialog", { name: "Command menu" });
      await expect(command).toBeVisible();
      await settle(page);
      await expectInsideWindow(page, command, "the command menu");
      expect(await unreachable(command), "command menu out of reach").toEqual(
        [],
      );
      await page.keyboard.press("Escape");

      await focusCanvas(page);
      await page.keyboard.press("Shift+Slash");
      const shortcuts = page.getByRole("dialog", {
        name: "Keyboard shortcuts",
      });
      await expect(shortcuts).toBeVisible();
      await settle(page);
      await expectInsideWindow(page, shortcuts, "the shortcuts dialog");
      expect(await unreachable(shortcuts), "shortcuts out of reach").toEqual(
        [],
      );
      await page.keyboard.press("Escape");

      // At 200% the window is a narrow pane, where the Delight menu lives in
      // the Layers drawer; it is inert until the drawer opens.
      const layers = page.getByRole("complementary", {
        name: "Layers",
        exact: true,
      });
      if ((await layers.getAttribute("inert")) !== null) {
        await focusCanvas(page);
        await page.keyboard.press("Alt+Digit1");
        await expect(layers).not.toHaveAttribute("inert", "");
        await settle(page);
      }
      await layers.getByRole("button", { name: "Delight menu" }).click();
      const menu = page.getByRole("menu");
      await expect(menu).toBeVisible();
      await settle(page);
      await expectInsideWindow(page, menu, "the Delight menu");
      expect(await unreachable(menu), "menu items out of reach").toEqual([]);
      await page.keyboard.press("Escape");
      await expectNoSidewaysScroll(page);
    });

    for (const theme of THEMES) {
      test(`passes axe in ${THEME_NAMES[theme]}`, async ({ page }) => {
        await page.emulateMedia({ reducedMotion: "reduce" });
        await openEditor(page, server, { theme });
        await expectNoAxeViolations(
          page,
          `${zoom.name} (${THEME_NAMES[theme]})`,
        );
        await focusCanvas(page);
        await page.keyboard.press("Alt+Digit8");
        await expect(
          page.getByRole("complementary", { name: "Inspector", exact: true }),
        ).not.toHaveAttribute("inert", "");
        await expectNoAxeViolations(
          page,
          `${zoom.name} with the inspector open (${THEME_NAMES[theme]})`,
        );
      });
    }
  });
}
