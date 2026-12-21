// The editor on a 390px phone: open a link, pan and pinch, inspect the
// Button instance in the bottom sheet, change its variant, review the
// artboard in Preview and come back, read findings and version history.

import {
  type CDPSession,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";
import { Agent } from "../support/mcp";
import { DelightServer } from "../support/server";
import {
  ATOM,
  buttonLink,
  expectInSight,
  expectNoSidewaysScroll,
  selected,
  variantField,
  variantOf,
} from "./support";

test.use({
  viewport: { width: 390, height: 844 },
  deviceScaleFactor: 3,
  isMobile: true,
  hasTouch: true,
});

let server: DelightServer;

test.beforeEach(async () => {
  server = await DelightServer.start();
});

test.afterEach(async () => {
  await server.stop();
});

const sheet = (page: Page) => page.getByRole("region", { name: "Panels" });

type Point = { x: number; y: number };

/** Moves one or two fingers from `from` to `to` in small steps. */
async function touchMove(
  cdp: CDPSession,
  from: Point[],
  to: Point[],
  steps = 12,
): Promise<void> {
  const at = (t: number) =>
    from.map((start, id) => {
      const end = to[id] ?? start;
      return {
        x: start.x + (end.x - start.x) * t,
        y: start.y + (end.y - start.y) * t,
        id,
      };
    });
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: at(0),
  });
  for (let step = 1; step <= steps; step += 1) {
    await cdp.send("Input.dispatchTouchEvent", {
      type: "touchMove",
      touchPoints: at(step / steps),
    });
  }
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchEnd",
    touchPoints: [],
  });
}

async function boxOf(target: Locator) {
  const box = await target.boundingBox();
  if (!box) throw new Error("not on screen");
  return box;
}

test("open a link, pan and pinch zoom on a phone", async ({ page }) => {
  await page.goto(server.baseUrl + buttonLink());
  await expect(page.locator("[data-layout]")).toHaveAttribute(
    "data-layout",
    "phone",
  );
  await expect(selected(page)).toBeVisible();
  await expectInSight(page, [sheet(page)]);
  await expectNoSidewaysScroll(page);

  const cdp = await page.context().newCDPSession(page);
  const start = await boxOf(selected(page));

  // One finger pans.
  await touchMove(cdp, [{ x: 195, y: 360 }], [{ x: 155, y: 300 }]);
  await expect
    .poll(async () => {
      const box = await boxOf(selected(page));
      return Math.round(box.x - start.x);
    })
    .toBeLessThan(-20);
  const panned = await boxOf(selected(page));
  expect(Math.round(panned.width)).toBe(Math.round(start.width));

  // Two fingers spreading apart zoom in around them.
  await touchMove(
    cdp,
    [
      { x: 160, y: 340 },
      { x: 230, y: 340 },
    ],
    [
      { x: 100, y: 340 },
      { x: 290, y: 340 },
    ],
  );
  await expect
    .poll(async () => (await boxOf(selected(page))).width / panned.width)
    .toBeGreaterThan(1.5);
  await expectNoSidewaysScroll(page);
});

test("inspect and change a variant in the sheet, Preview and back", async ({
  page,
}) => {
  const agent = await Agent.pair(server, "Layout Checker");
  await page.goto(server.baseUrl + buttonLink());
  await expect(selected(page)).toBeVisible();

  // Details in the bottom sheet: Alt+8 opens it on Design.
  await page.locator("#canvas").focus();
  await page.keyboard.press("Alt+Digit8");
  await expect(
    sheet(page).getByRole("tab", { name: "Design", selected: true }),
  ).toBeVisible();
  await expect(
    sheet(page).getByRole("button", { name: "Expand panel" }),
  ).toBeVisible();
  await expectInSight(page, [sheet(page)]);
  await expectNoSidewaysScroll(page);

  const variant = variantField(sheet(page));
  await expect(variant).toHaveValue("default");
  await variant.selectOption("outline");
  await expect(variant).toHaveValue("outline");
  await expect
    .poll(async () => {
      const { nodes } = await agent.readNodes(ATOM.project, ATOM.profile);
      return variantOf(nodes);
    })
    .toBe("outline");
  await expectInSight(page, [sheet(page)]);
  await expectNoSidewaysScroll(page);

  // Review the artboard in Preview from the top bar, then return.
  const previewToggle = page
    .locator("[data-pane-bar]")
    .getByRole("button", { name: "Preview" });
  await previewToggle.tap();
  await expect(previewToggle).toHaveAttribute("aria-pressed", "true");
  const stage = page.getByRole("region", { name: "Preview", exact: true });
  await expect(stage).toBeVisible();
  await expectNoSidewaysScroll(page);

  // Preview devices: a laptop scaled to fit, then the design's own size.
  await stage.getByRole("combobox", { name: "Device" }).tap();
  await page.getByRole("option", { name: "Laptop" }).tap();
  await expect(stage.locator('[data-device-frame="browser"]')).toBeVisible();
  await expectNoSidewaysScroll(page);
  await stage.getByRole("combobox", { name: "Device" }).tap();
  await page.getByRole("option", { name: "Design size" }).tap();
  await expectNoSidewaysScroll(page);

  await stage.getByRole("button", { name: "Close preview" }).tap();
  await expect(previewToggle).toHaveAttribute("aria-pressed", "false");
  await expect(selected(page)).toBeVisible();
  await expectInSight(page, [sheet(page)]);
  expect(page.url()).toContain(`node=${ATOM.button}`);
});

test("read findings and version history on a phone", async ({ page }) => {
  await page.goto(server.baseUrl + buttonLink());
  await expect(selected(page)).toBeVisible();

  // Findings: Alt+0 opens Issues in the sheet.
  await page.locator("#canvas").focus();
  await page.keyboard.press("Alt+Digit0");
  await expect(
    sheet(page).getByRole("tab", { name: /Issues/, selected: true }),
  ).toBeVisible();
  await expectNoSidewaysScroll(page);

  // The sheet's handle steps through its heights.
  await sheet(page).getByRole("button", { name: "Expand panel" }).tap();
  await expect(
    sheet(page).getByRole("button", { name: "Collapse panel" }),
  ).toBeVisible();
  await sheet(page).getByRole("button", { name: "Collapse panel" }).tap();
  await expect(
    sheet(page).getByRole("button", { name: "Show panel" }),
  ).toBeVisible();
  await expectInSight(page, [sheet(page)]);

  // Version history rises from the bottom edge, inside the window.
  await page.getByRole("button", { name: "Delight menu" }).tap();
  await page.getByRole("menuitem", { name: "Version history" }).tap();
  const history = page.getByRole("dialog", { name: "Version history" });
  await expect(history).toBeVisible();
  const box = await boxOf(history);
  expect(box.x).toBeGreaterThanOrEqual(0);
  expect(box.x + box.width).toBeLessThanOrEqual(390.5);
  expect(box.y).toBeGreaterThan(844 * 0.2);
  await expectNoSidewaysScroll(page);
  await page.keyboard.press("Escape");
  await expect(history).toBeHidden();
});
