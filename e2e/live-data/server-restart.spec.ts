// Killing the runtime while someone types keeps their edit in the tab,
// says it isn't saved, and saves it once the runtime is back.

import { expect, test } from "@playwright/test";
import {
  canvasNode,
  editorPath,
  firstArtboard,
  textNode,
} from "../support/editor";
import { Agent, newId } from "../support/mcp";
import { DelightServer } from "../support/server";

const TYPED = "Typed while the runtime was down";

test("an edit made while the runtime is down is kept and saved after it restarts", async ({
  page,
}) => {
  const server = await DelightServer.start();
  try {
    const agent = await Agent.pair(server, "Restart Watcher");
    const projectId = await agent.firstProjectId();
    const context = await agent.context(projectId);
    const { pageId, artboardId, revision } = firstArtboard(context);
    const nodeId = newId("n");
    await agent.write(
      projectId,
      {
        generation: context.project.generation,
        artboards: { [artboardId]: revision },
      },
      [
        {
          op: "insertNodes",
          parent: { artboardId },
          position: { kind: "end" },
          nodes: [textNode(nodeId, "Greeting", "Before the restart")],
        },
      ],
      "Add a greeting",
    );

    await page.goto(
      server.baseUrl +
        editorPath(projectId, { pageId, artboardId, nodeIds: [nodeId] }),
    );
    const field = page.getByRole("textbox", { name: "Text", exact: true });
    await expect(field).toHaveValue("Before the restart");

    // Typing, then the runtime dies before the edit is applied.
    await field.fill(TYPED);
    await server.kill();
    await expect(page.getByTestId("connection-banner")).toBeVisible();
    await field.press("Enter");

    await expect(page.getByText("Not saved")).toBeVisible();
    await expect(field).toHaveValue(TYPED);
    await expect(canvasNode(page, nodeId)).toHaveText(TYPED);

    // Back up: the edit is sent and the runtime has it.
    await server.restart();
    await expect(page.getByTestId("connection-banner")).toBeHidden({
      timeout: 30_000,
    });
    await expect(page.getByText("Saved", { exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await agent.connect();
    await expect
      .poll(async () => {
        const read = await agent.readNodes(projectId, artboardId);
        return read.nodes.find((node) => node.id === nodeId)?.props.content
          ?.value;
      })
      .toBe(TYPED);

    // A fresh load agrees.
    await page.reload();
    await expect(canvasNode(page, nodeId)).toHaveText(TYPED);
  } finally {
    await server.stop();
  }
});
