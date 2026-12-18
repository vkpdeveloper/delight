// Scenario 2, editor: in a narrow pane the person finds the Button,
// inspects it, changes its variant, enters Preview and comes back. The
// selection stays in sight, the page never scrolls sideways, and every
// step has a keyboard route.

import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  expectBarInWindow,
  expectInSight,
  expectNoSidewaysScroll,
} from "../layouts/support";
import { McpAgent, tester } from "./support/agent";
import { guardSuite } from "./support/blockers";
import { Instance } from "./support/server";
import {
  ATOM,
  canvasNode,
  focusCanvas,
  openEditor,
  previewNode,
  selectFromKeyboard,
} from "./support/ui";

guardSuite();

test.use({ viewport: { width: 480, height: 800 } });

const drawer = (page: Page, name: "Layers" | "Inspector") =>
  page.getByRole("complementary", { name, includeHidden: true });

/** Presses Tab until `target` has focus, so the control is keyboard-reachable. */
async function tabTo(page: Page, target: Locator, most = 60): Promise<void> {
  for (let presses = 0; presses < most; presses += 1) {
    if (await target.evaluate((el) => el === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  await expect(target, "reachable with Tab").toBeFocused();
}

test("2 editor: narrow pane, inspect, change a variant, Preview and back by keyboard", async ({
  page,
}) => {
  const server = await Instance.start();
  try {
    const agent = await McpAgent.pair(server, tester("Layout Checker"));
    await agent.context(ATOM.project);

    // The editor opens on Profile with nothing selected.
    await openEditor(page, server, {
      pageId: ATOM.page,
      artboardId: ATOM.profile,
    });
    await expect(page.locator("[data-layout]")).toHaveAttribute(
      "data-layout",
      "pane",
    );
    await expectNoSidewaysScroll(page);
    await expectBarInWindow(page);
    await expect(drawer(page, "Layers")).toHaveAttribute("inert", "");
    await expect(drawer(page, "Inspector")).toHaveAttribute("inert", "");

    // Find the Button from the keyboard.
    await selectFromKeyboard(page, "Upgrade plan");
    await expect(page).toHaveURL(new RegExp(`node=${ATOM.profileButton}`));
    await expect(canvasNode(page, ATOM.profileButton)).toBeVisible();
    await expectInSight(page);
    await expectNoSidewaysScroll(page);

    // Inspect it: Alt+8 opens the inspector drawer.
    await focusCanvas(page);
    await page.keyboard.press("Alt+Digit8");
    const inspector = drawer(page, "Inspector");
    await expect(inspector).not.toHaveAttribute("inert", "");
    await expectInSight(page, [inspector]);
    await expectNoSidewaysScroll(page);

    // Change its variant with the keyboard: Tab to the field, pick an option.
    const variant = inspector.getByRole("combobox", { name: "variant" });
    await expect(variant).toHaveValue("default");
    await tabTo(page, variant);
    await variant.selectOption("secondary");
    await expect(variant).toHaveValue("secondary");
    await expect
      .poll(
        async () =>
          (await agent.node(ATOM.project, ATOM.profile, ATOM.profileButton))
            ?.instance?.variants?.variant,
        { message: "the runtime has the new variant" },
      )
      .toBe("secondary");
    await expectInSight(page, [inspector]);
    await expectNoSidewaysScroll(page);

    // Escape closes the drawer and keeps the selection.
    await page.keyboard.press("Escape");
    await expect(inspector).toHaveAttribute("inert", "");
    await expectInSight(page);

    // Preview from the keyboard: the Button is working UI, still selected.
    const toggle = page
      .locator("[data-pane-bar]")
      .getByRole("button", { name: "Preview" });
    await focusCanvas(page);
    await page.keyboard.press("Shift+KeyP");
    await expect(toggle).toHaveAttribute("aria-pressed", "true");
    await expect(previewNode(page, "Profile", ATOM.profileButton)).toBeVisible();
    await expectNoSidewaysScroll(page);

    // And back.
    await page.keyboard.press("Shift+KeyP");
    await expect(toggle).toHaveAttribute("aria-pressed", "false");
    await expect(canvasNode(page, ATOM.profileButton)).toBeVisible();
    await expectInSight(page);
    await expectNoSidewaysScroll(page);
    expect(page.url()).toContain(`node=${ATOM.profileButton}`);

    // The layers drawer is a keyboard step too, and closes the same way.
    await focusCanvas(page);
    await page.keyboard.press("Alt+Digit1");
    await expect(drawer(page, "Layers")).not.toHaveAttribute("inert", "");
    await expect(
      drawer(page, "Layers").locator(
        `[role="treeitem"][data-layer-id="${ATOM.profileButton}"]`,
      ),
    ).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Escape");
    await expect(drawer(page, "Layers")).toHaveAttribute("inert", "");
    await expectInSight(page);
  } finally {
    await server.stop();
  }
});
