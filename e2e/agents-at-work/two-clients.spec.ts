// A Codex agent and a Claude Code agent edit Billing at the same time: each
// cursor shows its own two-word name, client mark and color, their labels
// keep apart, and hovering each shows its tool and model, never the
// reasoning effort or the client's version.

import { expect, type Page, test } from "@playwright/test";
import { DelightServer } from "../support/server";
import {
  ATOM,
  BILLING_PATH,
  CLAUDE_CODE,
  type ClientIdentity,
  CODEX,
  newId,
  WorkingAgent,
} from "./support/agent";

interface Seen {
  actorId: string;
  identity: ClientIdentity;
  kind: string;
}

async function labelBox(page: Page, actorId: string) {
  const box = await page
    .getByTestId(`presence-cursor-${actorId}`)
    .locator("button")
    .boundingBox();
  if (box === null) throw new Error(`${actorId} has no label on screen.`);
  return box;
}

test("Codex and Claude Code agents in one artboard stay distinguishable", async ({
  page,
}) => {
  const server = await DelightServer.start();
  try {
    const codex = await WorkingAgent.join(server, CODEX);
    const claude = await WorkingAgent.join(server, CLAUDE_CODE);
    const codexNote = newId("n");
    const claudeNote = newId("n");
    const [fromCodex, fromClaude] = await Promise.all([
      codex.addText(ATOM.billing, codexNote, "codex note", { x: 40, y: 600 }),
      claude.addText(ATOM.billing, claudeNote, "claude note", {
        x: 64,
        y: 616,
      }),
    ]);
    const agents: Seen[] = [
      { actorId: fromCodex.actorId ?? "", identity: CODEX, kind: "codex" },
      {
        actorId: fromClaude.actorId ?? "",
        identity: CLAUDE_CODE,
        kind: "claudeCode",
      },
    ];

    await page.goto(server.baseUrl + BILLING_PATH);

    // Both keep working at once while the person watches.
    for (let round = 0; round < 3; round += 1) {
      await Promise.all([
        codex.setText(ATOM.billing, codexNote, `codex ${round}`),
        claude.setText(ATOM.billing, claudeNote, `claude ${round}`),
      ]);
    }

    const colors = new Set<string>();
    const names = new Set<string>();
    for (const { actorId, identity, kind } of agents) {
      const cursor = page.getByTestId(`presence-cursor-${actorId}`);
      await expect(cursor).toBeVisible();
      await expect(cursor.locator(`[data-client-kind="${kind}"]`)).toHaveCount(
        1,
      );
      const name =
        (await cursor.locator("[data-cursor-name]").textContent()) ?? "";
      expect(name.trim()).toMatch(/^\p{Lu}\p{Ll}+ \p{Lu}\p{Ll}+$/u);
      names.add(name.trim());
      colors.add((await cursor.getAttribute("data-color")) ?? "");

      await cursor.locator("button").hover();
      const details = page.locator(
        `[role="tooltip"][data-actor-id="${actorId}"]`,
      );
      await expect(details).toBeVisible();
      await expect(details).toContainText(identity.modelName);
      await expect(details).not.toContainText(/reasoning|effort/i);
      await expect(details).not.toContainText(identity.clientVersion);
      await page.mouse.move(4, 4);
      await expect(details).toBeHidden();
    }
    expect(names.size, "each agent has its own name").toBe(2);
    expect(colors.size, "each agent has its own color").toBe(2);

    // The two labels sit close together on the canvas but never overlap.
    const [first, second] = await Promise.all(
      agents.map(({ actorId }) => labelBox(page, actorId)),
    );
    if (first === undefined || second === undefined) {
      throw new Error("Both labels should be on screen.");
    }
    const apart =
      first.x + first.width <= second.x ||
      second.x + second.width <= first.x ||
      first.y + first.height <= second.y ||
      second.y + second.height <= first.y;
    expect(apart, "the two labels do not overlap").toBe(true);
  } finally {
    await server.stop();
  }
});
