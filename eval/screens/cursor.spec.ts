// Watches the editor while the agent works and photographs its cursor:
// the two-word name, the Codex mark, and on hover the model and effort.
// Start it before the agent's first turn; it waits up to ten minutes.

import { expect, test } from "@playwright/test";
import { run } from "./run";

test("the agent's cursor shows its name, client, model and effort", async ({ page }) => {
  await page.goto(`${run.url}/p/${run.projectId}?page=${run.pageId}`);
  const cursor = page.locator('[data-testid^="presence-cursor-"]').filter({ visible: true }).first();
  await expect(cursor).toBeVisible({ timeout: 600_000 });
  const actorId = ((await cursor.getAttribute("data-testid")) ?? "").replace("presence-cursor-", "");

  await expect(cursor.locator('[data-client-kind="codex"]')).toHaveCount(1);
  const name = ((await cursor.locator("button span span").first().textContent()) ?? "").trim();
  console.log(`cursor: ${actorId} "${name}"`);
  expect(name).toMatch(/^\p{Lu}\p{Ll}+ \p{Lu}\p{Ll}+$/u);
  await page.screenshot({ path: run.shot("cursor") });

  await cursor.locator("button").hover();
  const details = page.locator(`[role="tooltip"][data-actor-id="${actorId}"]`);
  await expect(details).toBeVisible();
  await expect(details).toContainText(run.model);
  await expect(details).toContainText(run.effort);
  await page.screenshot({ path: run.shot("cursor-details") });
});
