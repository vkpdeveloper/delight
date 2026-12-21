// Keyboard paths through the editor: the Tab order and where it lands,
// visible focus that nothing covers, activating controls with Enter and
// Space, and dismissing every menu and dialog with Esc with focus put back
// where it came from.

import { expect, type Locator, type Page, test } from "@playwright/test";
import { DelightServer } from "../support/server";
import { ensureTwoPages, screensRow, VIEWPORTS } from "./screens";
import {
  describeStop,
  focusCanvas,
  focused,
  focusIsVisible,
  modKey,
  openEditor,
  regionOrder,
  type Stop,
  settle,
  THEME_NAMES,
  THEMES,
  tabTo,
  walkTabOrder,
} from "./support";

let server: DelightServer;

test.beforeAll(async () => {
  server = await DelightServer.start();
});

test.afterAll(async () => {
  await server.stop();
});

const island = (page: Page, name: "Layers" | "Inspector") =>
  page.getByRole("complementary", { name, exact: true });

/** True when focus is on `target` or inside it. */
async function hasFocus(target: Locator): Promise<boolean> {
  return target
    .evaluate(
      (el) =>
        document.activeElement !== null &&
        (el === document.activeElement || el.contains(document.activeElement)),
    )
    .catch(() => false);
}

async function expectFocusOn(target: Locator, what: string): Promise<void> {
  await expect.poll(() => hasFocus(target), { message: what }).toBe(true);
}

/**
 * Checks that focus is inside `container` once it settles. A modal's focus
 * guards hold focus for a frame before sending it back inside, so this
 * polls briefly, then names where focus went if it never came back.
 */
async function expectStillInside(
  page: Page,
  container: Locator,
  what: string,
): Promise<void> {
  const inside = await expect
    .poll(() => hasFocus(container), { timeout: 1000 })
    .toBe(true)
    .then(
      () => true,
      () => false,
    );
  expect(
    inside,
    `${what}; focus went to ${describeStop(await focused(page))}`,
  ).toBe(true);
}

/**
 * Esc closes the innermost layer first. A button that shows its tooltip
 * on keyboard focus takes the first Esc for that tooltip (WCAG 1.4.13), so
 * this closes such a tooltip, and checks that it closed, before the Esc
 * that the test is about. An open menu is left alone.
 */
async function dismissFocusTooltip(page: Page): Promise<void> {
  const tooltipOpen = () =>
    page.evaluate(() => {
      const active = document.activeElement;
      // A menu button shows its tooltip too; its menu is shut while
      // aria-expanded isn't "true", so an open popup then is the tooltip.
      return (
        active?.hasAttribute("data-popup-open") === true &&
        active.getAttribute("aria-expanded") !== "true"
      );
    });
  // Past the tooltip's delay, so one that is coming has opened.
  await page.waitForTimeout(600);
  if (!(await tooltipOpen())) return;
  await page.keyboard.press("Escape");
  await expect
    .poll(tooltipOpen, { message: "Esc closes the focused button's tooltip" })
    .toBe(false);
}

/** Tabs `times` times and checks focus never leaves `container`. */
async function expectFocusContained(
  page: Page,
  container: Locator,
  what: string,
  times = 12,
): Promise<void> {
  for (let i = 0; i < times; i++) {
    await page.keyboard.press("Tab");
    await expectStillInside(
      page,
      container,
      `${what}: Tab ${i + 1} stayed inside`,
    );
  }
  for (let i = 0; i < 3; i++) {
    await page.keyboard.press("Shift+Tab");
    await expectStillInside(
      page,
      container,
      `${what}: Shift+Tab ${i + 1} stayed inside`,
    );
  }
}

test.describe("normal window", () => {
  test.use(VIEWPORTS.full);

  test("the Tab order covers the editor in reading order and comes back round", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openEditor(page, server);
    const { stops, wrapped } = await walkTabOrder(page);
    const listing = stops.map(describeStop).join("\n");

    expect(wrapped, `Tab came back round (no keyboard trap):\n${listing}`).toBe(
      true,
    );
    expect(stops[0]?.name, "the first stop").toBe("Skip to canvas");

    const misplaced = stops
      .filter((stop) => stop.problems.length > 0)
      .map((stop) => `${describeStop(stop)}: ${stop.problems.join(", ")}`);
    expect(
      misplaced,
      "stops that land somewhere a person can't see or reach",
    ).toEqual([]);

    // Each part of the editor is reached once, left to right: the layers
    // island, the canvas, the inspector, then the tool dock.
    const order = regionOrder(stops);
    for (const region of ["Layers", "Canvas", "Inspector", "Tools"]) {
      expect(order, `Tab reaches the ${region}:\n${listing}`).toContain(region);
    }
    const main = order.filter((region) =>
      ["Layers", "Canvas", "Inspector", "Tools"].includes(region),
    );
    expect(
      main,
      `each part is visited once, in reading order:\n${listing}`,
    ).toEqual(["Layers", "Canvas", "Inspector", "Tools"]);
  });

  for (const theme of THEMES) {
    test(`every Tab stop shows visible focus in ${THEME_NAMES[theme]}`, async ({
      page,
    }) => {
      // Reduced motion: the focus ring appears in the frame focus moves.
      await page.emulateMedia({ reducedMotion: "reduce" });
      await openEditor(page, server, { theme });
      await page.mouse.move(1, 1);
      const invisible: string[] = [];
      const { wrapped } = await walkTabOrder(page, {
        onStop: async (stop: Stop) => {
          if (!(await focusIsVisible(page, stop)))
            invisible.push(describeStop(stop));
        },
      });
      expect(wrapped).toBe(true);
      expect(
        invisible,
        "stops with no visible focus indicator (WCAG 2.4.7)",
      ).toEqual([]);
    });
  }

  test("the skip link moves focus to the canvas", async ({ page }) => {
    await openEditor(page, server);
    const skip = page.getByRole("link", { name: "Skip to canvas" });
    await tabTo(page, skip);
    await expect(skip).toBeVisible();
    await page.keyboard.press("Enter");
    await expectFocusOn(
      page.getByRole("main", { name: "Canvas" }),
      "focus on the canvas",
    );
  });

  test("Enter and Space work the controls", async ({ page, context }) => {
    await context.grantPermissions(["clipboard-read", "clipboard-write"], {
      origin: server.baseUrl,
    });
    await openEditor(page, server);

    // A panel tab: arrows move between tabs, Enter picks one.
    const layersTab = island(page, "Layers").getByRole("tab", {
      name: "Layers",
      exact: true,
    });
    const libraryTab = island(page, "Layers").getByRole("tab", {
      name: "Library",
      exact: true,
    });
    await tabTo(page, layersTab);
    await page.keyboard.press("ArrowRight");
    await expectFocusOn(libraryTab, "arrow moves to the Library tab");
    await page.keyboard.press("Enter");
    await expect(libraryTab).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("Space");
    await expect(layersTab).toHaveAttribute("aria-selected", "true");

    // A toggle button: Space opens Preview, which takes the keyboard for
    // the prototype; Esc closes it and focus comes back to the toggle.
    const preview = island(page, "Inspector").getByRole("button", {
      name: "Preview",
    });
    await tabTo(page, preview);
    await page.keyboard.press("Space");
    await expect(preview).toHaveAttribute("aria-pressed", "true");
    await expect(
      page.getByRole("region", { name: "Preview", exact: true }),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(preview).toHaveAttribute("aria-pressed", "false");
    await expectFocusOn(preview, "focus comes back to Preview");

    // A plain button: Enter on Share copies the link and says so.
    const share = island(page, "Inspector").getByRole("button", {
      name: "Share",
    });
    await tabTo(page, share);
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("status").filter({ hasText: "Link copied" }),
    ).toBeVisible();

    // A tool in the dock: arrows move along the tools, Space picks one.
    const tools = page.locator('[aria-label="Tools"]');
    const select = tools.getByRole("button", { name: "Select", exact: true });
    const pan = tools.getByRole("button", { name: "Pan", exact: true });
    await tabTo(page, tools);
    await expectFocusOn(select, "Tab enters the tools at the current tool");
    await page.keyboard.press("ArrowRight");
    await expectFocusOn(pan, "arrow moves to Pan");
    await page.keyboard.press("Space");
    await expect(pan).toHaveAttribute("aria-pressed", "true");
    // Esc from the canvas goes back to Select.
    await focusCanvas(page);
    await page.keyboard.press("Escape");
    await page.keyboard.press("Escape");
    await expect(select).toHaveAttribute("aria-pressed", "true");
  });

  test("menus open from the keyboard and Esc puts focus back on their button", async ({
    page,
  }) => {
    await openEditor(page, server);

    for (const trigger of [
      page.getByRole("button", { name: "Delight menu" }),
      page.getByRole("button", { name: /^Zoom, / }).first(),
    ]) {
      const label = (await trigger.getAttribute("aria-label")) ?? "menu";
      await tabTo(page, trigger);
      await page.keyboard.press("Enter");
      const menu = page.getByRole("menu");
      await expect(menu, `${label} opens`).toBeVisible();
      await expectFocusOn(menu, `${label}: focus moves into the menu`);
      await page.keyboard.press("ArrowDown");
      await expectFocusOn(menu, `${label}: arrows stay in the menu`);
      await page.keyboard.press("Escape");
      await expect(menu, `${label} closes on Esc`).toBeHidden();
      await expectFocusOn(trigger, `${label}: focus back on its button`);
    }
  });

  test("dialogs keep focus inside, close on Esc and give focus back", async ({
    page,
  }) => {
    await openEditor(page, server);
    const mod = await modKey(page);
    const canvas = page.getByRole("main", { name: "Canvas" });

    // Command menu from the canvas.
    await focusCanvas(page);
    await page.keyboard.press(`${mod}+KeyK`);
    const command = page.getByRole("dialog", { name: "Command menu" });
    await expect(command).toBeVisible();
    await expectFocusOn(
      page.getByLabel("Search commands and layers"),
      "search has focus",
    );
    await expectFocusContained(page, command, "command menu");
    await page.keyboard.press("Escape");
    await expect(command).toBeHidden();
    await expectFocusOn(canvas, "command menu: focus back on the canvas");

    // Keyboard shortcuts from the canvas.
    await page.keyboard.press("Shift+Slash");
    const shortcuts = page.getByRole("dialog", { name: "Keyboard shortcuts" });
    await expect(shortcuts).toBeVisible();
    await expectFocusOn(shortcuts, "focus moves into the shortcuts dialog");
    await expectFocusContained(page, shortcuts, "keyboard shortcuts");
    await page.keyboard.press("Escape");
    await expect(shortcuts).toBeHidden();
    await expectFocusOn(canvas, "keyboard shortcuts: focus back on the canvas");

    // Version history from its button.
    const historyButton = island(page, "Inspector").getByRole("button", {
      name: "Version history",
    });
    await tabTo(page, historyButton);
    await page.keyboard.press("Enter");
    const history = page.getByRole("dialog", { name: /Version history/ });
    await expect(history).toBeVisible();
    await expectFocusOn(history, "focus moves into version history");
    await expectFocusContained(page, history, "version history");
    await dismissFocusTooltip(page);
    const onEsc = describeStop(await focused(page));
    await page.keyboard.press("Escape");
    await expect(
      history,
      `version history: Esc closes it (focus was on ${onEsc})`,
    ).toBeHidden();
    await expectFocusOn(
      historyButton,
      "version history: focus back on its button",
    );

    // Keyboard shortcuts from a menu item: focus goes back to the menu's
    // button, not to the page.
    const menuButton = page.getByRole("button", { name: "Delight menu" });
    await tabTo(page, menuButton);
    await page.keyboard.press("Enter");
    const item = page.getByRole("menuitem", { name: /Keyboard shortcuts/ });
    await expect(item).toBeVisible();
    await tabTo(page, item, { key: "ArrowDown", max: 20 });
    await page.keyboard.press("Enter");
    await expect(shortcuts).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(shortcuts).toBeHidden();
    await expectFocusOn(
      menuButton,
      "shortcuts from the menu: focus back on the menu button",
    );
  });

  test("the page menu and delete dialog work from the keyboard", async ({
    page,
  }) => {
    await openEditor(page, server);
    // The last page can't be deleted: add one from the keyboard first.
    const addPage = page.getByRole("button", { name: "Add page" });
    await tabTo(page, addPage);
    await page.keyboard.press("Enter");
    const name = page.getByRole("textbox", { name: "Page name" });
    await expectFocusOn(name, "the new page's name field has focus");
    await page.keyboard.press("Escape");
    await ensureTwoPages(page);
    const row = screensRow(page);
    await tabTo(page, row);

    // Shift+F10 opens the page's actions; Esc closes them.
    await page.keyboard.press("Shift+F10");
    const actions = page.getByLabel("Page actions");
    await expect(actions).toBeVisible();
    await expectFocusOn(actions, "focus moves into the page actions");
    await page.keyboard.press("ArrowDown");
    await expectFocusOn(actions, "arrows stay in the page actions");
    await page.keyboard.press("Escape");
    await expect(actions).toBeHidden();
    await expectFocusOn(row, "page actions: focus back on the page");

    // Delete asks first, keeps focus in the dialog, and Esc cancels.
    await page.keyboard.press("Delete");
    const confirm = page.getByRole("alertdialog");
    await expect(confirm).toBeVisible();
    await expectFocusOn(
      confirm.getByRole("button", { name: /Cancel|Keep/ }),
      "the safe choice has focus",
    );
    await expectFocusContained(page, confirm, "delete page dialog", 4);
    await page.keyboard.press("Escape");
    await expect(confirm).toBeHidden();
    await expectFocusOn(row, "delete dialog: focus back on the page");
    await expect(row).toBeVisible();
  });

  test("present, hide panels and Preview each have a key and Esc steps back", async ({
    page,
  }) => {
    await openEditor(page, server);
    const mod = await modKey(page);
    await focusCanvas(page);

    await page.keyboard.press(`${mod}+Alt+Enter`);
    await expect(page.getByText(/to stop presenting/)).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(page.getByText(/to stop presenting/)).toBeHidden();

    await page.keyboard.press(`${mod}+Backslash`);
    await expect(island(page, "Layers")).toHaveAttribute("inert", "");
    await page.keyboard.press(`${mod}+Backslash`);
    await expect(island(page, "Layers")).not.toHaveAttribute("inert", "");

    const preview = island(page, "Inspector").getByRole("button", {
      name: "Preview",
    });
    await page.keyboard.press("Shift+KeyP");
    await expect(preview).toHaveAttribute("aria-pressed", "true");
    await focusCanvas(page);
    await page.keyboard.press("Escape");
    await expect(preview).toHaveAttribute("aria-pressed", "false");
  });
});

test.describe("agent pane", () => {
  test.use(VIEWPORTS.pane);

  test("drawers take focus, keep it, and give it back on Esc", async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openEditor(page, server);
    const canvas = page.getByRole("main", { name: "Canvas" });

    for (const [keys, name] of [
      ["Alt+Digit1", "Layers"],
      ["Alt+Digit8", "Inspector"],
    ] as const) {
      await focusCanvas(page);
      await page.keyboard.press(keys);
      const drawer = island(page, name);
      await expect(drawer).not.toHaveAttribute("inert", "");
      await settle(page);
      await expectFocusOn(drawer, `${name} drawer takes focus`);
      // Tab moves through the drawer, never into the inert one behind.
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press("Tab");
        const inInert = await page.evaluate(
          () =>
            document.activeElement?.closest("[inert]") !== null &&
            document.activeElement !== document.body,
        );
        expect(
          inInert,
          `${name} drawer: Tab ${i + 1} not in a closed drawer`,
        ).toBe(false);
      }
      // Esc closes it and hands focus back to the canvas.
      await dismissFocusTooltip(page);
      await page.keyboard.press("Escape");
      await expect(drawer).toHaveAttribute("inert", "");
      await expectFocusOn(canvas, `${name} drawer: focus back on the canvas`);
      // Opening it again takes focus again.
      await page.keyboard.press(keys);
      await expect(drawer).not.toHaveAttribute("inert", "");
      await expectFocusOn(drawer, `${name} drawer takes focus again`);
      await dismissFocusTooltip(page);
      const onEsc = describeStop(await focused(page));
      await page.keyboard.press("Escape");
      await expect(
        drawer,
        `${name} drawer: the second Esc closes it (focus was on ${onEsc})`,
      ).toHaveAttribute("inert", "");
      await expectFocusOn(canvas, `${name} drawer: focus back again`);
    }
  });

  test("the top bar's Tab order reaches every action", async ({ page }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openEditor(page, server);
    const { stops, wrapped } = await walkTabOrder(page);
    const listing = stops.map(describeStop).join("\n");
    expect(wrapped, `Tab came back round:\n${listing}`).toBe(true);
    const misplaced = stops
      .filter((stop) => stop.problems.length > 0)
      .map((stop) => `${describeStop(stop)}: ${stop.problems.join(", ")}`);
    expect(misplaced, "stops in closed drawers or out of sight").toEqual([]);
    const names = stops.map((stop) => stop.name);
    for (const name of [/Layers/, /Inspector/, /Preview/]) {
      expect(
        names.some((n) => name.test(n)),
        `the top bar's ${name.source} button is a Tab stop:\n${listing}`,
      ).toBe(true);
    }
  });
});
