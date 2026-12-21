// The editor in a 480px agent browser pane: both panels are drawers, one
// open at a time, and the selection stays in sight through inspecting,
// changing a variant, Preview and resizing the pane. Every step is done
// from the keyboard where a shortcut exists.

import { expect, type Page, test } from "@playwright/test";
import { Agent } from "../support/mcp";
import { DelightServer } from "../support/server";
import {
  ATOM,
  buttonLink,
  expectBarInWindow,
  expectInSight,
  expectNoSidewaysScroll,
  modKey,
  selected,
  variantField,
  variantOf,
} from "./support";

test.use({ viewport: { width: 480, height: 800 } });

let server: DelightServer;

test.beforeEach(async () => {
  server = await DelightServer.start();
});

test.afterEach(async () => {
  await server.stop();
});

const drawer = (page: Page, name: "Layers" | "Inspector") =>
  page.getByRole("complementary", { name, includeHidden: true });

/** Moves focus back to the canvas, the way the skip link does. */
async function focusCanvas(page: Page): Promise<void> {
  await page.locator("#canvas").focus();
}

test("inspect, change a variant, Preview and back at 480px", async ({
  page,
}) => {
  const agent = await Agent.pair(server, "Layout Checker");
  await page.goto(server.baseUrl + buttonLink());

  await expect(page.locator("[data-layout]")).toHaveAttribute(
    "data-layout",
    "pane",
  );
  await expect(selected(page)).toBeVisible();
  await expectInSight(page);
  await expectNoSidewaysScroll(page);
  await expectBarInWindow(page);

  // Both drawers start closed.
  await expect(drawer(page, "Layers")).toHaveAttribute("inert", "");
  await expect(drawer(page, "Inspector")).toHaveAttribute("inert", "");

  // Inspect the instance: Alt+8 opens the inspector drawer.
  await focusCanvas(page);
  await page.keyboard.press("Alt+Digit8");
  await expect(drawer(page, "Inspector")).not.toHaveAttribute("inert", "");
  await expectInSight(page, [drawer(page, "Inspector")]);
  await expectNoSidewaysScroll(page);

  // Change its variant from the inspector.
  const variant = variantField(drawer(page, "Inspector"));
  await expect(variant).toHaveValue("default");
  await variant.focus();
  await expect(variant).toBeFocused();
  await variant.selectOption("secondary");
  await expect(variant).toHaveValue("secondary");
  await expect
    .poll(async () => {
      const { nodes } = await agent.readNodes(ATOM.project, ATOM.profile);
      return variantOf(nodes);
    })
    .toBe("secondary");
  await expectInSight(page, [drawer(page, "Inspector")]);

  // One drawer at a time: Alt+1 swaps the inspector for layers.
  await focusCanvas(page);
  await page.keyboard.press("Alt+Digit1");
  await expect(drawer(page, "Layers")).not.toHaveAttribute("inert", "");
  await expect(drawer(page, "Inspector")).toHaveAttribute("inert", "");
  await expectInSight(page, [drawer(page, "Layers")]);

  // Esc closes the drawer and keeps the selection.
  await page.keyboard.press("Escape");
  await expect(drawer(page, "Layers")).toHaveAttribute("inert", "");
  await expectInSight(page);

  // Preview and back, in the same window.
  const previewToggle = page
    .locator("[data-pane-bar]")
    .getByRole("button", { name: "Preview" });
  await page.keyboard.press("Shift+KeyP");
  await expect(previewToggle).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByRole("region", { name: "Preview", exact: true })).toBeVisible();
  await expectNoSidewaysScroll(page);
  await page.keyboard.press("Shift+KeyP");
  await expect(previewToggle).toHaveAttribute("aria-pressed", "false");
  await expect(selected(page)).toBeVisible();
  await expectInSight(page);
  expect(page.url()).toContain(`node=${ATOM.button}`);
});

test("selection and zoom survive resizing the pane", async ({ page }) => {
  await page.goto(server.baseUrl + buttonLink());
  await expect(selected(page)).toBeVisible();
  await expectInSight(page);

  const zoom = page.getByRole("button", { name: /^Zoom, / }).first();
  const before = await zoom.getAttribute("aria-label");

  for (const width of [420, 640, 480, 900, 480]) {
    await page.setViewportSize({ width, height: 800 });
    await expect(page.locator("[data-layout]")).toHaveAttribute(
      "data-layout",
      "pane",
    );
    await expectInSight(page);
    await expectNoSidewaysScroll(page);
    await expectBarInWindow(page);
  }

  expect(await zoom.getAttribute("aria-label")).toBe(before);
  expect(page.url()).toContain(`node=${ATOM.button}`);
});

test("copy a reference, open Issues and follow without a second window", async ({
  page,
  context,
}) => {
  await context.grantPermissions(["clipboard-read", "clipboard-write"], {
    origin: server.baseUrl,
  });
  const agent = await Agent.pair(server, "Layout Checker");
  await agent.context(ATOM.project);
  await page.goto(server.baseUrl + buttonLink());
  await expect(selected(page)).toBeVisible();

  // Copy selection reference: Alt+Shift+C puts a design link on the clipboard.
  await focusCanvas(page);
  await page.keyboard.press("Alt+Shift+KeyC");
  await expect(page.getByText(/^Copied a reference to /)).toBeVisible();
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  expect(copied).toContain(`/p/${ATOM.project}`);
  expect(copied).toContain(`node=${ATOM.button}`);

  // Issues: Alt+0 opens them in the inspector drawer.
  await page.keyboard.press("Alt+Digit0");
  await expect(drawer(page, "Inspector")).not.toHaveAttribute("inert", "");
  await expect(
    drawer(page, "Inspector").getByRole("tab", {
      name: /Issues/,
      selected: true,
    }),
  ).toBeVisible();
  await page.keyboard.press("Escape");

  // Follow an agent from the command menu.
  await focusCanvas(page);
  await page.keyboard.press(`${await modKey(page)}+KeyK`);
  const search = page.getByLabel("Search commands and layers");
  await expect(search).toBeVisible();
  await search.fill("Follow Layout Checker");
  await expect(
    page.getByRole("option", { name: /Follow Layout Checker/ }),
  ).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(
    page.getByText("Following Layout Checker", { exact: true }),
  ).toBeVisible();
  await expectNoSidewaysScroll(page);
  await page.keyboard.press("Escape");
  await expect(
    page.getByText("Following Layout Checker", { exact: true }),
  ).toBeHidden();
});
