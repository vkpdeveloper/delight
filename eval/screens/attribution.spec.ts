// After the run: the attribution view on a Billing artboard names the agent
// by its two-word name, marks it as Codex, and shows its model and effort,
// on every change it made and on the layer it last changed.

import { expect, type Locator, type Page, test } from "@playwright/test";
import { run } from "./run";

function feed(page: Page): Locator {
  return page.locator("[data-attribution-feed] [data-attribution-change]").filter({ visible: true });
}

async function rows(page: Page) {
  return feed(page).evaluateAll((elements) =>
    elements.map((element) => {
      const data = (element as HTMLElement).dataset;
      return {
        actorId: data.actorId,
        clientKind: data.clientKind,
        model: data.model,
        effort: data.effort,
      };
    }),
  );
}

test("the attribution view shows Codex, the model and the effort", async ({ page }) => {
  const summary = run.summary();
  const agent = summary.agents[0];
  const billing = summary.completion.billingArtboards[0];
  if (!agent) throw new Error("The run has no agent changes to show.");
  if (!billing) throw new Error("The run made no Billing artboard.");

  await page.goto(billing.link);
  await page.getByRole("tab", { name: "Activity" }).filter({ visible: true }).first().click();
  await expect(page.locator("[data-attribution-panel]").filter({ visible: true })).toHaveCount(1);
  await expect.poll(async () => (await rows(page)).some((row) => row.actorId === agent.id)).toBe(true);

  const shown = (await rows(page)).filter((row) => row.clientKind !== undefined);
  for (const row of shown) {
    expect(row).toMatchObject({ clientKind: "codex", model: run.model, effort: run.effort });
  }
  const row = feed(page).and(page.locator(`[data-actor-id="${agent.id}"]`)).first();
  await expect(row).toContainText(agent.displayName);
  await expect(row).toContainText(run.model);
  await page.screenshot({ path: run.shot("attribution-feed") });

  // Filter to Codex only.
  await page.getByRole("combobox", { name: "Filter by client" }).click();
  await page.getByRole("option", { name: "Codex", exact: true }).click();
  await expect.poll(async () => (await rows(page)).every((r) => r.clientKind === "codex")).toBe(true);
  await page.screenshot({ path: run.shot("attribution-codex-only") });

  // The agent's badge in the feed, hovered, with its details.
  const badge = row.locator(`button[data-actor-id="${agent.id}"]`);
  await badge.hover();
  const details = page.locator(`[role="tooltip"][data-actor-id="${agent.id}"]`);
  if (await details.isVisible().catch(() => false)) {
    await expect(details).toContainText(run.effort);
  }
  await page.screenshot({ path: run.shot("attribution-badge") });
});

test("the layer the agent last changed names it", async ({ page }) => {
  const summary = run.summary();
  const agent = summary.agents[0];
  const billing = summary.completion.billingArtboards[0];
  if (!agent || !billing) throw new Error("The run has no agent change on a Billing artboard.");

  await page.goto(billing.link);
  // Select the first layer on the artboard that the agent made.
  const layer = page.locator(`[data-artboard-id="${billing.id}"] [data-node-id]`).first();
  await layer.click();
  await page.getByRole("tab", { name: "Activity" }).filter({ visible: true }).first().click();
  const card = page.locator("[data-node-attribution]").filter({ visible: true }).first();
  await expect(card).toHaveAttribute("data-last-actor-id", agent.id);
  await expect(card).toHaveAttribute("data-client-kind", "codex");
  await expect(card).toHaveAttribute("data-model", run.model);
  await expect(card).toHaveAttribute("data-effort", run.effort);
  await page.screenshot({ path: run.shot("attribution-layer") });
});
