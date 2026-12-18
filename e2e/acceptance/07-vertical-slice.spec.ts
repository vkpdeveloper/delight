// Scenario 7, the vertical slice: a Codex agent (driven by agent-sim) adds
// a Button to Billing while the person watches; the person changes the
// shared radius in the token editor and the agent sees the same value; the
// person closes the browser and agents keep editing; the server crashes and
// comes back with every acknowledged edit; restoring the first checkpoint
// brings the earlier version back whole.

import { expect, test } from "@playwright/test";
import {
  collectionNamed,
  McpAgent,
  type NodeRecord,
  newId,
  tester,
  variableNamed,
} from "./support/agent";
import { guardSuite, mustHold } from "./support/blockers";
import { contentOf, insertOp, labelOf, textNode } from "./support/design";
import { Instance } from "./support/server";
import { runSim, type SimAgent, simButtons } from "./support/sim";
import { ATOM, focusCanvas, openEditor } from "./support/ui";

guardSuite();

const CODEX_SIM: SimAgent = {
  client: "codex-mcp-client",
  clientVersion: "0.98.0",
  model: "gpt-6.3-astra",
  reasoningEffort: "high",
  artboard: ATOM.billing,
  parent: ATOM.billingMain,
};

/** What Billing holds, layer by layer, for comparing before and after. */
function snapshot(nodes: NodeRecord[]): Map<string, string> {
  return new Map(
    nodes.map((node) => [
      node.id,
      JSON.stringify({
        name: node.name,
        parent: node.parentId,
        label: labelOf(node),
        content: contentOf(node),
      }),
    ]),
  );
}

test("7 vertical slice: agent and person edit, the browser closes, the server crashes, a restore brings it back", async ({
  browser,
}) => {
  // Two agent runs, a crash and a restart: more than the default budget.
  test.setTimeout(8 * 60_000);
  const server = await Instance.start();
  try {
    const project = ATOM.project;
    let agent = await McpAgent.pair(server, tester("Slice Watcher"));
    await agent.context(project);
    let library = await agent.tokens(project);
    const radius = variableNamed(library, "radius");
    const comfortable = collectionNamed(
      library,
      library.collections.find((c) => c.id === radius.collectionId)?.name ??
        "Density",
    ).mode("Comfortable");
    const radiusBefore = radius.values[comfortable];
    const billingBefore = snapshot(await agent.readNodes(project, ATOM.billing));
    const first = await agent.saveCheckpoint(project, "Before the slice");

    // The person watches Billing while a Codex agent adds a Button.
    const context = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const page = await context.newPage();
    await openEditor(page, server, { pageId: ATOM.page, artboardId: ATOM.billing });
    const run = runSim(server, {
      name: "slice-watched",
      project,
      maxWrites: 4,
      agents: [CODEX_SIM],
    });
    await expect(
      page.locator('[data-artboard-id] [data-node-id^="n_sim"]').first(),
      "the person sees the agent's Button arrive",
    ).toBeVisible({ timeout: 60_000 });
    const watched = await run;
    expect(watched.report.failures).toBe(0);
    expect(watched.report.committed).toBeGreaterThan(0);

    // The person changes the shared radius in the token editor.
    await focusCanvas(page);
    await page.keyboard.press("Alt+Digit2");
    await page.getByRole("button", { name: "Open tokens", exact: true }).click();
    const collections = page.locator('[aria-label="Collections"]');
    await expect(collections).toBeVisible();
    const density = collections.getByRole("button", { name: /^Density/ });
    await density.click();
    await expect(density).toHaveAttribute("aria-current", "true");
    await page
      .getByRole("button", { name: /^Edit radius in Comfortable/ })
      .click();
    await page.getByLabel("Size", { exact: true }).fill("1");
    await page.getByLabel("Unit", { exact: true }).selectOption("rem");
    await page.getByRole("button", { name: "Preview impact", exact: true }).click();
    await page.getByRole("button", { name: "Apply change", exact: true }).click();

    // The agent reads the same value at the same library revision.
    await expect
      .poll(async () => {
        library = await agent.tokens(project);
        return variableNamed(library, "radius").values[comfortable];
      })
      .toMatchObject({ kind: "dimension", value: 1, unit: "rem" });
    // Both sides now read the same library revision.
    const seen = (await agent.context(project)).project.libraryRevision;
    await page.reload();
    await expect(page.locator(`[data-artboard-id="${ATOM.billing}"]`).first()).toBeVisible();
    expect((await agent.context(project)).project.libraryRevision).toBe(seen);

    // The person closes the browser; agents keep editing.
    await context.close();
    const unattended = await runSim(server, {
      name: "slice-unattended",
      project,
      maxWrites: 3,
      agents: [CODEX_SIM],
    });
    expect(unattended.report.failures).toBe(0);
    const noteId = newId("n");
    const acknowledged = await agent.commit(
      project,
      { artboards: [ATOM.billing] },
      [insertOp(ATOM.billing, ATOM.billingMain, [textNode(noteId, "Agent note", "Written while nobody watched.")])],
      "Leave a note while nobody watches",
    );
    expect(acknowledged.artboards[ATOM.billing]).toBeGreaterThan(0);
    const beforeCrash = snapshot(await agent.readNodes(project, ATOM.billing));
    expect(simButtons(await agent.readNodes(project, ATOM.billing)).length).toBeGreaterThan(0);

    // The server crashes and comes back on the same files.
    await server.restart();
    agent = await McpAgent.pair(server, tester("Slice Watcher"));
    await agent.context(project);
    const afterCrash = snapshot(await agent.readNodes(project, ATOM.billing));
    for (const [id, state] of beforeCrash) {
      mustHold(
        afterCrash.get(id) === state,
        "lost acknowledged edit",
        `Layer ${id} on Billing was ${state} before the crash and ${afterCrash.get(id) ?? "missing"} after it.`,
      );
    }
    library = await agent.tokens(project);
    const radiusNow = variableNamed(library, "radius").values[comfortable] as {
      value?: number;
      unit?: string;
    };
    mustHold(
      radiusNow?.value === 1 && radiusNow?.unit === "rem",
      "lost acknowledged edit",
      `The person's radius change is gone after the crash: ${JSON.stringify(radiusNow)}.`,
    );

    // Restoring the first checkpoint brings the earlier version back whole.
    await agent.restore(project, first);
    await agent.connect();
    await agent.context(project);
    const restored = snapshot(await agent.readNodes(project, ATOM.billing));
    expect([...restored.keys()].sort()).toEqual([...billingBefore.keys()].sort());
    for (const [id, state] of billingBefore) expect(restored.get(id)).toBe(state);
    library = await agent.tokens(project);
    expect(variableNamed(library, "radius").values[comfortable]).toEqual(
      radiusBefore,
    );

    // The person reopens and sees the earlier Billing, with no agent Button.
    const again = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const reopened = await again.newPage();
    await openEditor(reopened, server, { pageId: ATOM.page, artboardId: ATOM.billing });
    await expect(
      reopened.locator('[data-artboard-id] [data-node-id^="n_sim"]'),
    ).toHaveCount(0);
    await expect(
      reopened.locator(`[data-artboard-id] [data-node-id="${noteId}"]`),
    ).toHaveCount(0);
    await again.close();
  } finally {
    await server.stop();
  }
});
