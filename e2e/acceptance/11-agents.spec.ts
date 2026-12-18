// Scenario 11, telling agents apart: a Codex agent (`codex-mcp-client`,
// no client kind declared) and a Claude Code agent (`claude-code`) work in
// Billing at once. Each cursor shows its own two-word name, client mark and
// color; hovering shows its model and reasoning effort; and the history,
// the checkpoint list, the Issues panel, the inspector and the layer row's
// last editor show the same name and mark for each change.

import { expect, type Locator, type Page, test } from "@playwright/test";
import {
  type ActorRecord,
  CLAUDE_CODE,
  CODEX,
  type Identity,
  McpAgent,
  newId,
  str,
} from "./support/agent";
import { guardSuite } from "./support/blockers";
import {
  insertOp,
  issueRow,
  openFinding,
  openIssues,
  rawColorFrame,
  textNode,
} from "./support/design";
import { Instance } from "./support/server";
import {
  ATOM,
  actorBadge,
  expectBadge,
  focusCanvas,
  lastEditedBy,
  openEditor,
  TWO_WORDS,
} from "./support/ui";

guardSuite();

interface Seen {
  agent: McpAgent;
  identity: Identity;
  actor: ActorRecord;
  kind: string;
  noteId: string;
}

function who(seen: Seen) {
  return {
    actorId: seen.actor.id,
    displayName: seen.actor.displayName,
    clientKind: seen.kind,
    model: seen.identity.model,
    reasoningEffort: seen.identity.reasoningEffort,
  };
}

/** A badge inside `scope` shows this agent's name and mark. */
async function expectNamed(scope: Locator, seen: Seen): Promise<void> {
  const badge = actorBadge(scope, seen.actor.id);
  await expect(badge).toBeVisible();
  await expect(badge).toContainText(seen.actor.displayName);
  await expect(badge.locator(`[data-client-kind="${seen.kind}"]`)).toHaveCount(1);
}

async function hoverLayer(page: Page, nodeId: string): Promise<Locator> {
  const row = page.locator(`[role="treeitem"][data-layer-id="${nodeId}"]`);
  await row.scrollIntoViewIfNeeded();
  await row.hover();
  return row;
}

test("11 telling agents apart: Codex and Claude Code side by side, the same identity everywhere", async ({
  page,
}) => {
  const server = await Instance.start();
  try {
    const project = ATOM.project;
    const codexAgent = await McpAgent.pair(server, CODEX);
    const claudeAgent = await McpAgent.pair(server, CLAUDE_CODE);
    const agents: Seen[] = [
      {
        agent: codexAgent,
        identity: CODEX,
        actor: await codexAgent.actor(project),
        kind: "codex",
        noteId: newId("n"),
      },
      {
        agent: claudeAgent,
        identity: CLAUDE_CODE,
        actor: await claudeAgent.actor(project),
        kind: "claudeCode",
        noteId: newId("n"),
      },
    ];
    const [codex, claude] = agents as [Seen, Seen];

    // The runtime names each agent with two words, a color and its client.
    for (const seen of agents) {
      expect(seen.actor.kind).toBe("agent");
      expect(seen.actor.displayName).toMatch(TWO_WORDS);
      expect(seen.actor.agent?.clientKind).toBe(seen.kind);
      expect(seen.actor.agent?.model).toBe(seen.identity.model);
      expect(seen.actor.agent?.reasoningEffort).toBe(seen.identity.reasoningEffort);
      expect(seen.actor.agent?.client?.name).toBe(seen.identity.client);
    }
    expect(codex.actor.displayName).not.toBe(claude.actor.displayName);
    expect(codex.actor.color).not.toBe(claude.actor.color);

    // Both add a note to Billing, then keep editing at once while the
    // person watches.
    const operations = new Map<string, Seen>();
    await Promise.all(
      agents.map(async (seen, index) => {
        const done = await seen.agent.commit(
          project,
          { artboards: [ATOM.billing] },
          [insertOp(ATOM.billing, ATOM.billingMain, [textNode(seen.noteId, `${seen.kind} note`, `Note ${index}`)])],
          `Add the ${seen.kind} note`,
        );
        expect(done.actorId).toBe(seen.actor.id);
      }),
    );
    await openEditor(page, server, { pageId: ATOM.page, artboardId: ATOM.billing });
    for (let round = 0; round < 3; round += 1) {
      await Promise.all(
        agents.map(async (seen) => {
          const label = `Edit ${seen.kind} note, round ${round}`;
          await seen.agent.commit(
            project,
            { artboards: [ATOM.billing] },
            [{ op: "patchNode", nodeId: seen.noteId, set: { content: str(`${seen.kind} ${round}`) } }],
            label,
          );
          operations.set(label, seen);
        }),
      );
    }

    // Each cursor: its own name, mark and color, and on hover its model
    // and reasoning effort.
    for (const seen of agents) {
      const cursor = page.getByTestId(`presence-cursor-${seen.actor.id}`);
      await expect(cursor).toBeVisible();
      await expect(cursor).toHaveAttribute("data-color", seen.actor.color);
      await expect(cursor.locator(`[data-client-kind="${seen.kind}"]`)).toHaveCount(1);
      await expect(cursor.locator("button")).toContainText(seen.actor.displayName);
      await cursor.locator("button").hover();
      const details = page.locator(`[role="tooltip"][data-actor-id="${seen.actor.id}"]`);
      await expect(details).toBeVisible();
      await expect(details).toContainText(seen.identity.model);
      await expect(details).toContainText(seen.identity.reasoningEffort);
      await page.mouse.move(4, 4);
    }

    // Codex leaves a raw color; Claude Code saves a checkpoint.
    const stripId = newId("n");
    await codex.agent.commit(
      project,
      { artboards: [ATOM.billing] },
      [insertOp(ATOM.billing, ATOM.billingMain, [rawColorFrame(stripId, "Codex strip", "#c2255c")])],
      "Add a strip",
    );
    const finding = await openFinding(codex.agent, project, stripId);
    const review = await claude.agent.saveCheckpoint(project, "Claude review");

    // Through MCP: history, checkpoints and findings carry the same actors.
    const history = await codex.agent.history(project);
    for (const [label, seen] of operations) {
      const entry = history.find((h) => h.label === label);
      expect(entry, `history has "${label}"`).toBeDefined();
      expect(entry?.actor.id).toBe(seen.actor.id);
      expect(entry?.actor.displayName).toBe(seen.actor.displayName);
      expect(entry?.actor.agent?.clientKind).toBe(seen.kind);
    }
    const checkpoint = (await codex.agent.checkpoints(project)).find((c) => c.id === review);
    expect(checkpoint?.author.id).toBe(claude.actor.id);
    expect(checkpoint?.author.displayName).toBe(claude.actor.displayName);
    expect(finding.changeAuthor).toBe(codex.actor.id);

    // In the editor: the activity feed names each change's agent.
    await focusCanvas(page);
    await page.keyboard.press("Alt+Digit9");
    for (const seen of agents) {
      const row = page
        .locator(`[data-model][data-actor-id="${seen.actor.id}"]`)
        .first();
      await expect(row).toBeVisible();
      await expect(row).toHaveAttribute("data-client-kind", seen.kind);
      await expect(row).toHaveAttribute("data-model", seen.identity.model);
      await expect(row).toHaveAttribute("data-effort", seen.identity.reasoningEffort);
      await expectNamed(row, seen);
    }
    await expectBadge(
      page,
      actorBadge(page.locator(`[data-model][data-actor-id="${codex.actor.id}"]`).first(), codex.actor.id),
      who(codex),
    );

    // The checkpoint list names Claude Code as the author.
    await page.getByRole("button", { name: "Version history" }).first().click();
    const versions = page.getByRole("list", { name: "Versions" });
    await expectNamed(versions.locator('li[aria-label="Claude review"]'), claude);
    await page.keyboard.press("Escape");

    // The Issues panel names Codex as the change behind the finding.
    const panel = await openIssues(page);
    const row = issueRow(panel, finding.id);
    await expect(row.locator(`[data-change-author="${codex.actor.id}"]`)).toBeVisible();
    await expectNamed(row.locator(`[data-change-author="${codex.actor.id}"]`), codex);

    // The inspector and the layer rows name each note's last editor.
    for (const seen of agents) {
      await openEditor(page, server, {
        pageId: ATOM.page,
        artboardId: ATOM.billing,
        nodeIds: [seen.noteId],
      });
      await focusCanvas(page);
      await page.keyboard.press("Alt+Digit8");
      const edited = lastEditedBy(page, seen.actor.id);
      await expect(edited).toBeVisible();
      await expectNamed(edited, seen);
      await focusCanvas(page);
      await page.keyboard.press("Alt+Digit1");
      const layer = await hoverLayer(page, seen.noteId);
      await expectNamed(layer, seen);
    }
  } finally {
    await server.stop();
  }
});
