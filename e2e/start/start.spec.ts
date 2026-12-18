// The projects home on the built binary: it lists the projects folder,
// explains a file from a newer version without changing it, opens a project
// in the editor, remembers it, duplicates it and creates a new one. Frame
// times while the New project dialog opens and closes come from W1-11's
// probe.

import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { DelightServer } from "../support/server";

test("the projects home lists, opens, duplicates and creates projects", async ({
  page,
}, info) => {
  const server = await DelightServer.start();
  try {
    const seeded = readdirSync(server.projectsDir).find((file) =>
      file.endsWith(".delight"),
    );
    if (!seeded) throw new Error("The seed step wrote no .delight file.");

    // A copy that says it comes from a newer version of Delight.
    const newer = join(server.projectsDir, "from-the-future.delight");
    const bytes = readFileSync(join(server.projectsDir, seeded));
    bytes.writeUInt32BE(bytes.readUInt32BE(60) + 1, 60);
    writeFileSync(newer, bytes);

    await page.goto(`${server.baseUrl}/`);
    // Nothing has been opened yet, so the home starts on every project.
    await expect(
      page.getByRole("heading", { level: 1, name: "All projects" }),
    ).toBeVisible();
    const all = page.getByRole("list", { name: "All projects" });
    const atom = all.locator(`[data-file="${seeded}"]`);
    await expect(atom).toBeVisible();

    const future = all.locator('[data-file="from-the-future.delight"]');
    await expect(future).toContainText("newer version of Delight");
    // The card's name is marked aria-disabled but still explains why when
    // pressed, so press it without waiting for it to be enabled.
    await future.locator("[data-opener]").click({ force: true });
    await expect(
      page.getByRole("status").filter({ hasText: "newer version" }),
    ).toBeVisible();
    expect(readFileSync(newer).equals(bytes), "the newer file changed").toBe(
      true,
    );
    expect(readdirSync(server.projectsDir)).not.toContain(
      "from-the-future.delight-wal",
    );

    // Frame times while a dialog opens and closes.
    await page.evaluate(() => window.__delightFrameProbe?.start());
    await page.getByRole("button", { name: "New project" }).click();
    await expect(page.getByLabel("Project name")).toHaveValue("Untitled");
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.getByLabel("Project name")).toHaveCount(0);
    const frames = await page.evaluate(() =>
      window.__delightFrameProbe?.stop(),
    );
    console.log(`start screen frames: ${JSON.stringify(frames, null, 2)}`);
    await info.attach("start-screen-frames.json", {
      body: JSON.stringify(frames ?? null, null, 2),
      contentType: "application/json",
    });
    expect(frames, "the start screen installs the frame probe").toBeTruthy();

    // Open the seeded project: the editor shows its artboards.
    await atom.locator("[data-opener]").click();
    await page.waitForURL(/\/p\/prj_/);
    await expect(page.locator("[data-artboard-id]").first()).toBeVisible();

    // Back home it is a recent project, open right now.
    await page.goto(`${server.baseUrl}/start`);
    const recents = page.getByRole("list", { name: "Recent projects" });
    const recent = recents.locator(`[data-file="${seeded}"]`);
    await expect(recent).toContainText("Open");

    // Duplicate it from the card's menu: a second file with its own project.
    const before = readdirSync(server.projectsDir).filter((file) =>
      file.endsWith(".delight"),
    ).length;
    await recent
      .getByRole("button", { name: /^More actions for / })
      .click();
    await page.getByRole("menuitem", { name: "Duplicate" }).click();
    await expect
      .poll(
        () =>
          readdirSync(server.projectsDir).filter((file) =>
            file.endsWith(".delight"),
          ).length,
      )
      .toBe(before + 1);
    await expect(recents.getByText(/ copy$/).first()).toBeVisible();

    // A new project opens in the editor and is remembered.
    await page.getByRole("button", { name: "New project" }).click();
    await page.getByLabel("Project name").fill("Spec project");
    await page.getByRole("button", { name: "Create" }).click();
    await page.waitForURL(/\/p\/prj_/);
    await page.goto(`${server.baseUrl}/start`);
    await expect(recents.getByText("Spec project").first()).toBeVisible();
  } finally {
    await server.stop();
  }
});
