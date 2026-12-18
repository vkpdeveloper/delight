// "Save this as Billing approved. Then try a compact layout, keep the old
// version and let me compare them": an agent does it over MCP, then a
// person does the same in the editor. The version list shows the Codex
// agent's two-word name, its client mark, model and reasoning effort, and
// the comparison draws both versions side by side at one width.

import { expect, test } from "@playwright/test";
import { canvasNode, editorPath } from "../support/editor";
import { DelightServer } from "../support/server";
import {
  billing,
  CODEX,
  checkpoint,
  declare,
  openHistory,
  startFrames,
  tryCompactLayout,
  versionRow,
} from "./agents";

test("save, try a compact layout and compare, by MCP and in the editor", async ({
  page,
}) => {
  const server = await DelightServer.start();
  try {
    const codex = await declare(server, CODEX);
    const { projectId, context, agent } = codex;
    const { pageId, artboardId } = billing(context);

    // Over MCP: save, change, compare.
    const saved = (await checkpoint(agent, {
      action: "create",
      projectId,
      name: "Billing approved",
      note: "Before the compact layout",
    })) as {
      checkpoints: { id: string; author: { displayName: string } }[];
      link: string;
    };
    const approved = saved.checkpoints[0];
    expect(approved?.author.displayName).toBe(CODEX.name);
    expect(saved.link).toContain(`checkpoint=${approved?.id}`);

    const { nodeId } = await tryCompactLayout(agent, projectId, context);
    const compared = (await checkpoint(agent, {
      action: "compare",
      projectId,
      from: { kind: "checkpoint", checkpointId: approved?.id },
      to: { kind: "current" },
    })) as {
      comparison: { artboards: { artboardId: string; change: string }[] };
    };
    expect(compared.comparison.artboards).toContainEqual(
      expect.objectContaining({ artboardId, change: "changed" }),
    );

    // In the editor.
    await page.goto(
      server.baseUrl + editorPath(projectId, { pageId, artboardId }),
    );
    await expect(canvasNode(page, nodeId)).toHaveText("Compact layout");
    const list = await openHistory(page);
    const row = versionRow(list, "Billing approved");
    await expect(row).toBeVisible();
    const badge = row.locator("[data-actor-id]").first();
    await expect(badge).toContainText(CODEX.name);
    await expect(row.locator('[data-client-kind="codex"]')).toHaveCount(1);
    await badge.hover();
    const details = page.getByRole("tooltip").filter({ hasText: CODEX.name });
    await expect(details).toContainText(CODEX.model);
    await expect(details).toContainText(CODEX.reasoningEffort);

    // Compare, timing the move into the side-by-side view.
    const stopFrames = await startFrames(page);
    await row.getByRole("button", { name: "Compare" }).click();
    const compare = page.getByRole("region", {
      name: "Comparing Billing approved with Current",
    });
    await expect(compare).toBeVisible();
    await page.waitForTimeout(400);
    const frames = await stopFrames();
    console.log(`frames, open compare: ${JSON.stringify(frames)}`);
    test.info().annotations.push({
      type: "frames: open compare",
      description: JSON.stringify(frames),
    });
    expect(frames.droppedRatio).toBeLessThan(0.2);

    await expect(compare.getByLabel("What changed")).toContainText("Billing");
    const sides = compare.locator("[data-compare-side] figure");
    await expect(sides).toHaveCount(2);
    const widths = await sides.evaluateAll((figures) =>
      figures.map((f) => f.querySelector("iframe")?.style.width ?? ""),
    );
    expect(new Set(widths).size).toBe(1);
    // The old version has no compact row; the current one does.
    const oldFrame = compare
      .locator('[data-compare-side="from"] iframe')
      .contentFrame();
    const newFrame = compare
      .locator('[data-compare-side="to"] iframe')
      .contentFrame();
    await expect(newFrame.getByText("Compact layout")).toBeVisible();
    await expect(oldFrame.getByText("Compact layout")).toHaveCount(0);

    // Back to the live design, which kept going underneath.
    const stopBack = await startFrames(page);
    await compare.getByRole("button", { name: "Back to current" }).click();
    await expect(compare).toHaveCount(0);
    await page.waitForTimeout(300);
    const back = await stopBack();
    test.info().annotations.push({
      type: "frames: back to current",
      description: JSON.stringify(back),
    });
    await expect(canvasNode(page, nodeId)).toBeVisible();

    // A person saves a version from the editor, and agents see who made it.
    const sheet = await openHistory(page);
    await page
      .getByRole("textbox", { name: "Version name" })
      .fill("Compact layout");
    await page.getByRole("button", { name: "Save version" }).click();
    await expect(versionRow(sheet, "Compact layout")).toBeVisible();
    const listed = (await checkpoint(agent, { action: "list", projectId })) as {
      checkpoints: { name: string; author: { kind: string } }[];
    };
    expect(
      listed.checkpoints.find((c) => c.name === "Compact layout")?.author.kind,
    ).toBe("person");
  } finally {
    await server.stop();
  }
});
