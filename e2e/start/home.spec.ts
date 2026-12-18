// The projects home on the built binary, as people use it: each card draws
// its project's cover artboard with the same renderer as the canvas and
// draws it again when an agent changes the project; search, sort and the
// arrow keys find a project; both themes pass axe at WCAG 2.2 AA; and the
// page fits a phone. Screenshots of each are attached to the report.

import { readdirSync } from "node:fs";
import {
  expect,
  type Locator,
  type Page,
  type TestInfo,
  test,
} from "@playwright/test";
import { VIEWPORTS } from "../a11y/screens";
import {
  AMBER,
  declareAgent,
  expectNoAxeViolations,
  expectTheme,
  ProfileWriter,
  settle,
  THEMES,
  useTheme,
} from "../a11y/support";
import { DelightServer } from "../support/server";

let server: DelightServer;
let seeded: string;

test.beforeEach(async () => {
  server = await DelightServer.start();
  const file = readdirSync(server.projectsDir).find((name) =>
    name.endsWith(".delight"),
  );
  if (!file) throw new Error("The seed step wrote no .delight file.");
  seeded = file;
});

test.afterEach(async () => {
  await server.stop();
});

const allProjects = (page: Page) =>
  page.getByRole("list", { name: "All projects" });

const cardOf = (page: Page, fileName: string): Locator =>
  allProjects(page).locator(`[data-file="${fileName}"]`);

/** A cover whose drawing is in: styles built and the frame faded in. */
const drawnCover = (card: Locator): Locator =>
  card.locator('[data-artboard-thumbnail][data-styles="ready"]');

async function attachShot(
  page: Page,
  info: TestInfo,
  name: string,
): Promise<void> {
  await settle(page);
  await info.attach(name, {
    body: await page.screenshot(),
    contentType: "image/png",
  });
}

for (const theme of THEMES) {
  test(`cards draw each project's cover in the ${theme} theme`, async ({
    page,
  }, info) => {
    await page.setViewportSize(VIEWPORTS.full.viewport);
    await useTheme(page, theme);
    await page.goto(`${server.baseUrl}/`);
    await expectTheme(page, theme);

    const atom = cardOf(page, seeded);
    await expect(atom.locator("[data-opener]")).toHaveText("Atom");
    const cover = drawnCover(atom);
    await expect(cover).toBeVisible();
    // The cover is the Profile artboard, drawn into its own frame.
    await expect(cover).toHaveAttribute(
      "data-artboard-thumbnail",
      "ab_profile0001",
    );
    const box = await cover.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThan(100);
    const frame = cover.frameLocator("iframe");
    await expect(frame.locator("body *").first()).toBeAttached();
    // Decorative: no focus, no pointer, nothing read out.
    await expect(cover).toHaveAttribute("aria-hidden", "true");
    await expect(cover.locator("iframe")).toHaveAttribute("tabindex", "-1");

    await expectNoAxeViolations(page, `the projects home in ${theme}`);
    await attachShot(page, info, `projects-home-${theme}.png`);
  });
}

test("a card draws its cover again after an agent changes the project", async ({
  page,
}) => {
  await page.goto(`${server.baseUrl}/`);
  const atom = cardOf(page, seeded);
  await expect(drawnCover(atom)).toBeVisible();

  const amber = await declareAgent(server, AMBER);
  const writer = new ProfileWriter(amber.context);
  await writer.addText(amber, "Fresh from Amber", "Add a greeting");

  // Coming back to the page reads the list again.
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(atom).toContainText("Amber Falcon");
  // While the new drawing comes in the old one stays under it, so look in
  // the newest.
  await expect(
    drawnCover(atom)
      .last()
      .frameLocator("iframe")
      .getByText("Fresh from Amber"),
  ).toBeVisible();
});

test("search, sort, layout and the arrow keys find a project", async ({
  page,
}, info) => {
  await page.goto(`${server.baseUrl}/`);
  await expect(cardOf(page, seeded)).toBeVisible();

  // ⌘K or Ctrl+K goes to search; a word that matches nothing says so.
  await page.keyboard.press("ControlOrMeta+k");
  const search = page.getByRole("searchbox", { name: "Search projects" });
  await expect(search).toBeFocused();
  await search.fill("no such project");
  await expect(
    page.getByRole("heading", { name: /No projects match/ }),
  ).toBeVisible();
  await search.fill("atom");
  const results = page.getByRole("list", { name: "Search results" });
  await expect(results.locator(`[data-file="${seeded}"]`)).toBeVisible();
  await search.press("Escape");
  await expect(search).toHaveValue("");

  // Make a second project so there is somewhere to move to.
  await page.getByRole("button", { name: "New project" }).click();
  await page.getByLabel("Project name").fill("Billing");
  await page.getByRole("button", { name: "Create" }).click();
  await page.waitForURL(/\/p\/prj_/);
  await page.goto(`${server.baseUrl}/`);
  await page.getByRole("button", { name: /All projects/ }).click();

  await page.getByRole("button", { name: /^Sort by/ }).click();
  await page.getByRole("menuitemradio", { name: "Name" }).click();
  const openers = allProjects(page).locator("[data-opener]");
  await expect(openers.filter({ hasText: "Billing" })).toHaveCount(1);
  const names = await openers.allTextContents();
  expect(names).toEqual(
    [...names].sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true, sensitivity: "base" }),
    ),
  );

  // One Tab stop for the grid; the arrow keys move between cards.
  await openers.first().focus();
  await page.keyboard.press("ArrowRight");
  await expect(openers.nth(1)).toBeFocused();
  await expect(openers.nth(1)).toHaveAttribute("tabindex", "0");
  await expect(openers.first()).toHaveAttribute("tabindex", "-1");
  await page.keyboard.press("Home");
  await expect(openers.first()).toBeFocused();

  // Shift+F10 opens the focused card's menu; Esc puts focus back.
  await page.keyboard.press("Shift+F10");
  await expect(page.getByRole("menuitem", { name: "Rename…" })).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("menuitem", { name: "Rename…" })).toHaveCount(
    0,
  );

  // The list layout is remembered.
  await page.getByRole("button", { name: "List", exact: true }).click();
  await expect(allProjects(page)).toHaveAttribute("data-layout", "list");
  await page.reload();
  await page.getByRole("button", { name: /All projects/ }).click();
  await expect(allProjects(page)).toHaveAttribute("data-layout", "list");
  expect(await openers.allTextContents()).toEqual(names);
  await attachShot(page, info, "projects-home-list.png");
});

test("the projects home fits a phone", async ({ browser }, info) => {
  const phone = await browser.newContext(VIEWPORTS.phone);
  const page = await phone.newPage();
  try {
    await page.goto(`${server.baseUrl}/`);
    const atom = cardOf(page, seeded);
    await expect(drawnCover(atom)).toBeVisible();
    // Nothing scrolls sideways.
    const overflow = await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    );
    expect(overflow).toBeLessThanOrEqual(0);
    // The card spans the width, with the page's padding on each side.
    const box = await atom.boundingBox();
    expect(box?.width ?? 0).toBeGreaterThan(300);
    await expect(
      page.getByRole("button", { name: "New project" }),
    ).toBeInViewport();
    await expectNoAxeViolations(page, "the projects home on a phone");
    await attachShot(page, info, "projects-home-phone.png");
  } finally {
    await phone.close();
  }
});
