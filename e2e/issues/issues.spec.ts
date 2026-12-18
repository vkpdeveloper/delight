// The issues panel against a real runtime: findings an agent's edits cause
// are recorded after each commit, a fix applied in the canvas and one
// applied through MCP both leave the list once the runtime checks again,
// an exception reopens when its layer changes, and a finding on a Codex
// agent's change names that agent and filters to it.

import { expect, test } from "@playwright/test";
import { canvasNode, editorPath } from "../support/editor";
import { DelightServer } from "../support/server";
import {
  artboardRevision,
  CODEX_CLIENT,
  colorTokens,
  firstArtboard,
  IssuesAgent,
  issueRow,
  newId,
  noOpenFinding,
  openFinding,
  openIssues,
  px,
  rawColorFrame,
} from "./support";

// Colors no starter token has, so each matches only the token a spec adds
// and its finding has one safe fix.
const TEAL = "#13a5b9";
const PLUM = "#8b41fd";

/**
 * Adds the spec's tokens, then one raw-colored frame per entry of
 * `frames`, written by `agent`.
 */
async function seed(
  agent: IssuesAgent,
  frames: { id: string; name: string; fill: string }[],
) {
  const projectId = await agent.firstProjectId();
  const context = await agent.context(projectId);
  const { pageId, artboardId, revision } = firstArtboard(context);
  const generation = context.project.generation;
  const tokens = colorTokens({ "check teal": TEAL, "check plum": PLUM });
  await agent.write(
    projectId,
    { generation, library: context.project.libraryRevision },
    tokens.ops,
    "Add check colors",
  );
  const added = await agent.write(
    projectId,
    { generation, artboards: { [artboardId]: revision } },
    [
      {
        op: "insertNodes",
        parent: { artboardId },
        position: { kind: "end" },
        nodes: frames.map((frame, index) =>
          rawColorFrame(frame.id, frame.name, frame.fill, 40 + index * 200),
        ),
      },
    ],
    "Add colored cards",
  );
  return { projectId, pageId, artboardId, generation, added, tokens };
}

test("a fix in the canvas and a fix through MCP both leave the list", async ({
  page,
}) => {
  const server = await DelightServer.start();
  try {
    const agent = await IssuesAgent.pair(server, "Token Keeper");
    const tealId = newId("n");
    const plumId = newId("n");
    const { projectId, pageId, artboardId, generation } = await seed(agent, [
      { id: tealId, name: "Teal card", fill: TEAL },
      { id: plumId, name: "Plum card", fill: PLUM },
    ]);
    const teal = await openFinding(agent, projectId, tealId);
    const plum = await openFinding(agent, projectId, plumId);
    expect(teal.suggestions[0]?.description).toContain("check-teal");

    await page.goto(
      server.baseUrl + editorPath(projectId, { pageId, artboardId }),
    );
    await expect(canvasNode(page, tealId)).toBeVisible();
    const panel = await openIssues(page);
    const tealRow = issueRow(panel, teal.id);
    const plumRow = issueRow(panel, plum.id);
    await expect(tealRow).toBeVisible();
    await expect(plumRow).toBeVisible();

    // In the canvas: preview the fix, then apply it.
    await tealRow.getByRole("button", { name: "Preview fix" }).click();
    const preview = tealRow.getByRole("group", { name: /^Fix for / });
    await expect(preview).toBeVisible();
    await preview.getByRole("button", { name: "Apply fix" }).click();
    await expect(tealRow).toHaveCount(0);
    await noOpenFinding(agent, projectId, tealId);

    // Through MCP: the agent applies the other finding's fix.
    const revision = await artboardRevision(agent, projectId, artboardId);
    await agent.applyFix(projectId, plum.id, {
      generation,
      artboards: { [artboardId]: revision },
    });
    await noOpenFinding(agent, projectId, plumId);
    await expect(plumRow).toHaveCount(0);
    await expect(issueRow(panel, teal.id)).toHaveCount(0);
  } finally {
    await server.stop();
  }
});

test("an exception reopens when an edit changes its layer", async ({
  page,
}) => {
  const server = await DelightServer.start();
  try {
    const agent = await IssuesAgent.pair(server, "Token Keeper");
    const cardId = newId("n");
    const { projectId, pageId, artboardId, generation } = await seed(agent, [
      { id: cardId, name: "Promo card", fill: TEAL },
    ]);
    const finding = await openFinding(agent, projectId, cardId);

    await page.goto(
      server.baseUrl + editorPath(projectId, { pageId, artboardId }),
    );
    const panel = await openIssues(page);
    const row = issueRow(panel, finding.id);
    await row.getByRole("button", { name: "Record exception" }).click();
    const form = row.getByRole("form", { name: /^Exception for / });
    await form
      .getByLabel("Why this is fine here")
      .fill("The promo card keeps the campaign color.");
    await form.getByRole("button", { name: "Save exception" }).click();
    await expect(row).toHaveCount(0);
    await expect
      .poll(async () =>
        (await agent.findings(projectId, { status: "excepted" })).some(
          (excepted) => excepted.nodeId === cardId,
        ),
      )
      .toBe(true);
    await panel.getByRole("button", { name: /^Excepted/ }).click();
    await expect(issueRow(panel, finding.id)).toBeVisible();

    // Resizing the card is an edit the exception did not see.
    const revision = await artboardRevision(agent, projectId, artboardId);
    await agent.write(
      projectId,
      { generation, artboards: { [artboardId]: revision } },
      [{ op: "patchNode", nodeId: cardId, set: { width: px(220) } }],
      "Widen the promo card",
    );
    const reopened = await openFinding(agent, projectId, cardId);
    await expect(issueRow(panel, reopened.id)).toHaveCount(0);
    await panel.getByRole("button", { name: /^To fix/ }).click();
    await expect(issueRow(panel, reopened.id)).toBeVisible();
  } finally {
    await server.stop();
  }
});

test("a finding on a Codex agent's change names it and filters to it", async ({
  page,
}) => {
  const server = await DelightServer.start();
  try {
    const codex = await IssuesAgent.pair(server, "Amber Falcon", CODEX_CLIENT);
    const other = await IssuesAgent.pair(server, "Cobalt Heron");
    const codexCard = newId("n");
    const otherCard = newId("n");
    const { projectId, pageId, artboardId, generation, added } = await seed(
      codex,
      [{ id: codexCard, name: "Codex card", fill: TEAL }],
    );
    await other.context(projectId);
    const written = await other.write(
      projectId,
      {
        generation,
        artboards: { [artboardId]: added.artboards[artboardId] ?? 0 },
      },
      [
        {
          op: "insertNodes",
          parent: { artboardId },
          position: { kind: "end" },
          nodes: [rawColorFrame(otherCard, "Other card", PLUM, 440)],
        },
      ],
      "Add another card",
    );
    const codexId = added.actorId;
    expect(written.actorId).not.toBe(codexId);
    const codexFinding = await openFinding(codex, projectId, codexCard);
    const otherFinding = await openFinding(codex, projectId, otherCard);
    expect(codexFinding.changeAuthor).toBe(codexId);
    expect(otherFinding.changeAuthor).toBe(written.actorId);

    await page.goto(
      server.baseUrl + editorPath(projectId, { pageId, artboardId }),
    );
    const panel = await openIssues(page);
    const row = issueRow(panel, codexFinding.id);
    const author = row.locator(`[data-change-author="${codexId}"]`);
    await expect(author).toContainText("Amber Falcon");
    await expect(author.locator('[data-client-kind="codex"]')).toHaveCount(1);
    await expect(issueRow(panel, otherFinding.id)).toBeVisible();

    // Filtering by the Codex agent leaves only its findings.
    await panel.locator(`[data-author-filter="${codexId}"]`).click();
    await expect(issueRow(panel, otherFinding.id)).toHaveCount(0);
    await expect(row).toBeVisible();
    const rows = panel.locator("[data-issue-id]");
    const shown = await rows.count();
    expect(shown).toBeGreaterThan(0);
    for (let index = 0; index < shown; index += 1) {
      await expect(
        rows.nth(index).locator(`[data-change-author="${codexId}"]`),
      ).toHaveCount(1);
    }

    // The agent sees the same thing through MCP.
    const own = await codex.findings(projectId, {
      status: "open",
      actorId: codexId,
    });
    expect(own.map((finding) => finding.nodeId)).toContain(codexCard);
    expect(own.every((finding) => finding.changeAuthor === codexId)).toBe(true);
  } finally {
    await server.stop();
  }
});
