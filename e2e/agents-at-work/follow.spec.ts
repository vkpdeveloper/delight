// Following an agent keeps its work in view, and any pan, zoom or selection
// of the person's own ends it; after that the agent's work no longer moves
// their view.

import { expect, type Page, test } from "@playwright/test";
import { DelightServer } from "../support/server";
import {
  ATOM,
  BILLING_PATH,
  CODEX,
  newId,
  WorkingAgent,
} from "./support/agent";

const PROFILE = "ab_profile0001";
const SETTINGS = "ab_settings001";

const worldTransform = (page: Page) =>
  page.evaluate(
    () =>
      (document.querySelector(".dl-world") as HTMLElement | null)?.style
        .transform ?? "",
  );

/** The world transform once the camera has stopped moving. */
async function settledTransform(page: Page): Promise<string> {
  let last = await worldTransform(page);
  for (let tries = 0; tries < 20; tries += 1) {
    await page.waitForTimeout(150);
    const next = await worldTransform(page);
    if (next === last) return next;
    last = next;
  }
  return last;
}

/**
 * Starts following an agent from its avatar in the top bar's Here now list.
 * Matched on the agent's name anywhere in the button's name, so wording
 * around it ("Follow …, Codex") can change.
 */
async function follow(page: Page, name: string): Promise<void> {
  await page
    .getByRole("list", { name: "Here now" })
    .getByRole("button", { name: new RegExp(`\\b${name}\\b`) })
    .click();
}

/** Whether a layer's box is inside the canvas's visible area. */
async function inView(page: Page, nodeId: string): Promise<boolean> {
  return page.evaluate((id) => {
    const layer = document.querySelector(
      `[data-artboard-id] [data-node-id="${id}"]`,
    );
    const canvas = document.querySelector(".dl-canvas");
    if (!layer || !canvas) return false;
    const a = layer.getBoundingClientRect();
    const b = canvas.getBoundingClientRect();
    return (
      a.left >= b.left &&
      a.right <= b.right &&
      a.top >= b.top &&
      a.bottom <= b.bottom
    );
  }, nodeId);
}

test("follow keeps an agent's work in view until the person moves", async ({
  page,
}) => {
  const server = await DelightServer.start();
  try {
    const agent = await WorkingAgent.join(server, CODEX);
    const first = await agent.addText(ATOM.billing, newId("n"), "start");
    const actorId = first.actorId ?? "";
    await page.goto(server.baseUrl + BILLING_PATH);
    const canvas = page.locator(".dl-canvas");
    const pill = page.getByText(/^Following /);

    // Zoom in close, so the agent's next places are off screen.
    const box = await canvas.boundingBox();
    if (box === null) throw new Error("The canvas is not on screen.");
    await canvas.focus();
    for (let step = 0; step < 4; step += 1) await page.keyboard.press("+");

    // Follow from the agent's cursor. Zoomed in, its label is off screen,
    // so the click goes to the label itself rather than to a screen point.
    const cursor = page.getByTestId(`presence-cursor-${actorId}`);
    const label = cursor.locator("button");
    const name =
      (await label.locator("span span").first().textContent())?.trim() ?? "";
    await label.dispatchEvent("click");
    await expect(pill).toBeVisible();

    const far = newId("n");
    await agent.addText(SETTINGS, far, "over here", { x: 200, y: 600 });
    await expect.poll(() => inView(page, far), { timeout: 5_000 }).toBe(true);

    // A keyboard zoom ends following...
    await canvas.focus();
    await page.keyboard.press("-");
    await expect(pill).toBeHidden();
    // The zoom out glides; wait for it to finish before taking the view.
    const left = await settledTransform(page);

    // ...and the agent's next write elsewhere leaves the view alone.
    const elsewhere = newId("n");
    await agent.addText(PROFILE, elsewhere, "and here", { x: 40, y: 320 });
    await page.waitForTimeout(1_000);
    expect(await worldTransform(page)).toBe(left);

    // A pan ends following too, and so does a selection.
    await follow(page, name);
    await expect(pill).toBeVisible();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 240);
    await expect(pill).toBeHidden();

    await follow(page, name);
    await expect(pill).toBeVisible();
    await expect
      .poll(() => inView(page, elsewhere), { timeout: 5_000 })
      .toBe(true);
    await page
      .locator(`[data-artboard-id] [data-node-id="${elsewhere}"]`)
      .click({ force: true });
    await expect(pill).toBeHidden();
  } finally {
    await server.stop();
  }
});
