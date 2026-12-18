// Restoring an old design while newer agents are connected: the
// confirmation lists both agents by name and client mark, every open
// editor switches to the restored design, an agent's write against the
// old generation is refused with stale_generation, and one artboard can
// still be brought back from the automatic version the restore saved.

import { expect, test } from "@playwright/test";
import { canvasNode, editorPath } from "../support/editor";
import { DelightServer } from "../support/server";
import {
  agentField,
  billing,
  CLAUDE_CODE,
  CODEX,
  checkpoint,
  declare,
  errorCode,
  openHistory,
  startFrames,
  tryCompactLayout,
  versionRow,
} from "./agents";

test("restore with agents connected, then recover one artboard", async ({
  page,
  browser,
}) => {
  const server = await DelightServer.start();
  try {
    const codex = await declare(server, CODEX);
    const claude = await declare(server, CLAUDE_CODE);
    const { projectId, context } = codex;
    const { pageId, artboardId } = billing(context);

    await checkpoint(codex.agent, {
      action: "create",
      projectId,
      name: "Billing approved",
    });
    const { nodeId, result } = await tryCompactLayout(
      codex.agent,
      projectId,
      context,
    );
    const newer = (await claude.agent.call("context", {
      projectId,
      agent: agentField(CLAUDE_CODE),
    })) as unknown as {
      project: { generation: number };
    };

    // Two people have the project open.
    const path = editorPath(projectId, { pageId, artboardId });
    await page.goto(server.baseUrl + path);
    const other = await (await browser.newContext()).newPage();
    await other.goto(server.baseUrl + path);
    for (const view of [page, other]) {
      await expect(canvasNode(view, nodeId)).toHaveText("Compact layout");
    }

    const list = await openHistory(page);
    await versionRow(list, "Billing approved")
      .getByRole("button", { name: "Restore…" })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Restore Billing approved?",
    });
    const working = dialog.getByRole("list", { name: "Working now" });
    await expect(working).toContainText(CODEX.name);
    await expect(working).toContainText(CLAUDE_CODE.name);
    await expect(working.locator('[data-client-kind="codex"]')).toHaveCount(1);
    await expect(
      working.locator('[data-client-kind="claudeCode"]'),
    ).toHaveCount(1);
    await expect(
      dialog.getByRole("list", { name: "Artboards that change" }),
    ).toContainText("Billing");

    const stopFrames = await startFrames(page);
    await dialog
      .getByRole("button", { name: "Restore Billing approved" })
      .click();
    await expect(dialog).toHaveCount(0);
    // Every connected view refreshes to the restored design.
    for (const view of [page, other]) {
      await expect(canvasNode(view, nodeId)).toHaveCount(0);
    }
    const frames = await stopFrames();
    console.log(`frames, restore: ${JSON.stringify(frames)}`);
    test.info().annotations.push({
      type: "frames: restore",
      description: JSON.stringify(frames),
    });

    // Agents that still hold the old generation are told to re-read.
    const stale = await claude.agent
      .write(
        projectId,
        {
          generation: newer.project.generation,
          artboards: { [artboardId]: result.artboards[artboardId] ?? 1 },
        },
        [{ op: "deleteNodes", nodeIds: [nodeId] }],
        "Tidy the compact rows",
      )
      .then(
        () => undefined,
        (error: unknown) => error,
      );
    expect(errorCode(stale), `the old agent's write: ${String(stale)}`).toBe(
      "stale_generation",
    );

    // The design before the restore was saved automatically.
    const listed = (await checkpoint(codex.agent, {
      action: "list",
      projectId,
    })) as {
      checkpoints: { id: string; name: string; automatic: boolean }[];
    };
    const automatic = listed.checkpoints.find((c) => c.automatic);
    expect(automatic).toBeDefined();

    // Bring the compact Billing back as a copy, looking as it did.
    const sheet = await openHistory(page);
    const autoRow = versionRow(sheet, automatic?.name ?? "");
    await autoRow.getByRole("button", { name: /^More for/ }).click();
    await page
      .getByRole("menuitem", { name: "Bring back one artboard…" })
      .click();
    const recover = page.getByRole("dialog", {
      name: /^Bring back an artboard/,
    });
    await recover
      .getByRole("combobox", { name: "Artboard to bring back" })
      .click();
    await page.getByRole("option", { name: "Billing" }).click();
    await recover.getByLabel("Preserve appearance").check();
    await recover.getByRole("button", { name: "Bring it back" }).click();
    await expect(recover).toHaveCount(0);
    const after = (await codex.agent.call("context", {
      projectId,
      agent: agentField(CODEX),
    })) as unknown as {
      pages: { artboards: { name: string }[] }[];
    };
    const billings = after.pages
      .flatMap((p) => p.artboards)
      .filter((a) => a.name.startsWith("Billing"));
    expect(billings.length).toBe(2);
  } finally {
    await server.stop();
  }
});
