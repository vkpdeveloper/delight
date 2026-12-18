// axe at WCAG 2.2 AA on every editor screen, in the Light and the Dark
// editor theme, plus the checks axe leaves to a person: target sizes with
// their spacing exception, visible words inside accessible names, and
// titled frames. Screens open from the keyboard where a key exists.

import { expect, test } from "@playwright/test";
import { DelightServer } from "../support/server";
import {
  FULL_SCREENS,
  PANE_SCREENS,
  PHONE_SCREENS,
  type Screen,
  VIEWPORTS,
} from "./screens";
import {
  expectNoAxeViolations,
  labelNotInName,
  openEditor,
  settle,
  THEME_NAMES,
  THEMES,
  untitledFrames,
  useTheme,
} from "./support";

let server: DelightServer;

test.beforeAll(async () => {
  server = await DelightServer.start();
});

test.afterAll(async () => {
  await server.stop();
});

test.beforeEach(async ({ page }) => {
  // The screen at rest: no scan lands halfway through a fade.
  await page.emulateMedia({ reducedMotion: "reduce" });
});

function screenTests(screens: readonly Screen[]): void {
  for (const screen of screens) {
    for (const theme of THEMES) {
      test(`${screen.name} passes axe in ${THEME_NAMES[theme]}`, async ({
        page,
      }) => {
        await openEditor(page, server, { theme, path: screen.path?.() });
        await screen.open?.(page);
        await expectNoAxeViolations(
          page,
          `${screen.name} (${THEME_NAMES[theme]})`,
        );
      });
    }

    // Target size (WCAG 2.5.8) is axe's target-size rule, part of the scan
    // above: it measures spacing against what's actually under the pointer,
    // so a canvas lying behind the panels doesn't count as a neighbour.
    test(`${screen.name}: names and frames`, async ({ page }) => {
      await openEditor(page, server, { path: screen.path?.() });
      await screen.open?.(page);
      await settle(page);
      expect(
        await labelNotInName(page),
        "visible words missing from the accessible name (WCAG 2.5.3)",
      ).toEqual([]);
      expect(await untitledFrames(page), "frames without a title").toEqual([]);
    });
  }
}

test.describe("normal window", () => {
  test.use(VIEWPORTS.full);
  screenTests(FULL_SCREENS);
});

test.describe("agent pane", () => {
  test.use(VIEWPORTS.pane);
  screenTests(PANE_SCREENS);
});

test.describe("phone", () => {
  test.use(VIEWPORTS.phone);
  screenTests(PHONE_SCREENS);
});

test.describe("starting page", () => {
  test.use(VIEWPORTS.full);
  // What the server shows at its root before a project is open.
  for (const theme of THEMES) {
    test(`the root page passes axe in ${THEME_NAMES[theme]}`, async ({
      page,
    }) => {
      await useTheme(page, theme);
      await page.goto(server.baseUrl);
      await page.waitForLoadState("networkidle");
      await expect(page.locator("body")).not.toBeEmpty();
      await expect(page.locator("h1, h2, main").first()).toBeVisible();
      await expectNoAxeViolations(
        page,
        `the root page (${THEME_NAMES[theme]})`,
      );
    });
  }
});
