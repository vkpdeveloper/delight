// A link to a layer that was deleted opens its nearest surviving parent
// and says why; without any memory of the layer it opens the artboard.

import { expect, test } from "@playwright/test";
import {
  canvasNode,
  editorPath,
  firstArtboard,
  textNode,
} from "../support/editor";
import { Agent, newId, px, str } from "../support/mcp";
import { DelightServer } from "../support/server";

test("a deleted layer's link opens its parent with an explanation", async ({
  page,
  browser,
}) => {
  const server = await DelightServer.start();
  try {
    const agent = await Agent.pair(server, "Link Checker");
    const projectId = await agent.firstProjectId();
    const context = await agent.context(projectId);
    const { pageId, artboardId, revision } = firstArtboard(context);
    const generation = context.project.generation;
    const cardId = newId("n");
    const titleId = newId("n");

    const added = await agent.write(
      projectId,
      { generation, artboards: { [artboardId]: revision } },
      [
        {
          op: "insertNodes",
          parent: { artboardId },
          position: { kind: "end" },
          nodes: [
            {
              id: cardId,
              kind: "frame",
              name: "Card",
              props: {
                position: str("absolute"),
                x: px(40),
                y: px(40),
                width: px(240),
                height: px(120),
              },
            },
          ],
        },
        {
          op: "insertNodes",
          parent: { artboardId, nodeId: cardId },
          position: { kind: "end" },
          nodes: [textNode(titleId, "Title", "Card title")],
        },
      ],
      "Add a card",
    );

    // The editor watches the page while the title is deleted.
    await page.goto(
      server.baseUrl + editorPath(projectId, { pageId, artboardId }),
    );
    await expect(canvasNode(page, titleId)).toHaveText("Card title");
    await agent.write(
      projectId,
      {
        generation,
        artboards: { [artboardId]: added.artboards[artboardId] ?? revision },
      },
      [{ op: "deleteNodes", nodeIds: [titleId] }],
      "Remove the title",
    );
    await expect(canvasNode(page, titleId)).toHaveCount(0);

    const link = editorPath(projectId, {
      pageId,
      artboardId,
      nodeIds: [titleId],
    });

    // This editor saw the title go, so the link opens the card.
    await page.goto(server.baseUrl + link);
    const note = page.getByTestId("link-note");
    await expect(note).toContainText("“Title” was deleted");
    await expect(note).toContainText("its parent, “Card”");
    await expect(page).toHaveURL(new RegExp(`node=${cardId}`));
    await expect(canvasNode(page, cardId)).toBeVisible();

    // A browser that never saw the title falls back to its artboard.
    const fresh = await browser.newContext();
    try {
      const other = await fresh.newPage();
      await other.goto(server.baseUrl + link);
      const otherNote = other.getByTestId("link-note");
      await expect(otherNote).toContainText("was deleted");
      await expect(otherNote).toContainText("its artboard");
      await expect(other).toHaveURL(new RegExp(`artboard=${artboardId}`));
      await expect(other).not.toHaveURL(/node=/);
    } finally {
      await fresh.close();
    }
  } finally {
    await server.stop();
  }
});
