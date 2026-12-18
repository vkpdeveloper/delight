// Scenario 10, the release decision: a team (the person, a Codex agent and
// a Claude Code agent) designs a Checkout screen, proves which library
// decisions it uses, and saves it. After further changes, the project is
// exported as a file with its history and opened on a second instance
// (another server on another port and directory, standing in for a second
// machine), where the saved version is reopened and another agent carries on.

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import {
  CLAUDE_CODE,
  CODEX,
  McpAgent,
  newId,
  px,
  str,
  tester,
  token,
  variableNamed,
} from "./support/agent";
import { guardSuite, mustHold } from "./support/blockers";
import {
  buttonComponent,
  buttonNode,
  insertOp,
  labelOf,
  textNode,
} from "./support/design";
import { exportBytes } from "./support/export-app";
import { Instance } from "./support/server";
import { runSim } from "./support/sim";
import { ATOM, artboardOnCanvas, canvasNode, focusCanvas, openEditor } from "./support/ui";

guardSuite();

test("10 release decision: a team designs Checkout, proves its library use, and reopens the saved version elsewhere", async ({
  page,
  browser,
}) => {
  // Two servers, an export and an agent run: more than the default budget.
  test.setTimeout(8 * 60_000);
  const first = await Instance.start({ label: "first" });
  let second: Instance | undefined;
  const carried = mkdtempSync(join(tmpdir(), "delight-carried-"));
  try {
    const project = ATOM.project;
    const codex = await McpAgent.pair(first, CODEX);
    const claude = await McpAgent.pair(first, CLAUDE_CODE);
    await codex.context(project);
    await claude.context(project);
    const componentId = await buttonComponent(codex, project);
    const library = await codex.tokens(project);
    const background = variableNamed(library, "background");

    // Codex lays out the screen on a token-bound surface.
    const checkout = newId("ab");
    const mainId = newId("n");
    const titleId = newId("n");
    await codex.canvas(
      project,
      [
        {
          op: "createArtboard",
          id: checkout,
          pageId: ATOM.page,
          name: "Checkout",
          x: 0,
          y: 3600,
          width: 1440,
          height: 900,
        },
      ],
      "Add a Checkout screen",
    );
    await codex.commit(
      project,
      { artboards: [checkout] },
      [
        insertOp(checkout, undefined, [
          {
            id: mainId,
            kind: "frame",
            name: "Checkout main",
            props: {
              layout: str("flex"),
              direction: str("column"),
              gap: px(16),
              width: px(1440),
              height: px(900),
              fill: token(background.id),
            },
          },
        ]),
        insertOp(checkout, mainId, [textNode(titleId, "Title", "Checkout")]),
      ],
      "Lay out Checkout",
    );

    // Claude Code adds the order Button; the person adds a second one.
    const orderId = newId("n");
    await claude.commit(
      project,
      { artboards: [checkout] },
      [insertOp(checkout, mainId, [buttonNode(orderId, componentId, "Place order")])],
      "Add the order Button",
    );
    await openEditor(page, first, {
      pageId: ATOM.page,
      artboardId: checkout,
      nodeIds: [mainId],
    });
    await focusCanvas(page);
    await page.keyboard.press("Alt+Digit2");
    await page
      .getByRole("region", { name: "Components" })
      .getByRole("button", { name: "Insert Button", exact: true })
      .click();
    let personId = "";
    await expect
      .poll(async () => {
        const nodes = await codex.readNodes(project, checkout);
        personId =
          nodes.find(
            (n) => n.instance?.componentId === componentId && n.id !== orderId,
          )?.id ?? "";
        return personId;
      })
      .not.toBe("");

    // Proof of the library decisions: one Button definition for both, the
    // surface bound to the background token, and the export lists them.
    const usages = await codex.componentUsages(project, componentId);
    const onCheckout = usages.filter((u) => u.artboardId === checkout);
    expect(onCheckout.map((u) => u.nodeId).sort()).toEqual(
      [orderId, personId].sort(),
    );
    const bound = (await codex.call("tokens", {
      action: "usages",
      projectId: project,
      variableId: background.id,
    })) as { usages: { nodeId?: string; artboardId?: string; key?: string }[] };
    expect(bound.usages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ nodeId: mainId, artboardId: checkout, key: "fill" }),
      ]),
    );
    const reactOut = await codex.exportProject({
      projectId: project,
      kind: "react",
      artboardId: checkout,
    });
    expect(reactOut.manifest.components).toContain("Button");
    expect(reactOut.manifest.nodeRefs.map((r) => r.nodeId)).toEqual(
      expect.arrayContaining([orderId, personId, mainId]),
    );

    // The team saves version 1, then keeps going.
    const v1 = await claude.saveCheckpoint(project, "Checkout v1");
    await claude.commit(
      project,
      { artboards: [checkout] },
      [{ op: "setInstance", nodeId: orderId, props: { label: "Buy now" } }],
      "Rename the order Button",
    );
    expect(labelOf(await claude.node(project, checkout, orderId))).toBe("Buy now");

    // The project leaves as a file, history and all, and opens on a second
    // instance, where version 1 is reopened and the work carries on.
    const out = await codex.exportProject({
      projectId: project,
      kind: "delight",
    });
    const files = await exportBytes(first, out);
    const file = [...files].find(([path]) => path.endsWith(".delight"));
    expect(file, "the export is a project file").toBeDefined();
    const fileName = (file?.[0] ?? "checkout.delight").split("/").pop() ?? "";
    writeFileSync(join(carried, fileName), file?.[1] ?? Buffer.alloc(0));
    second = await Instance.start({ from: carried, label: "second" });
    expect(second.port).not.toBe(first.port);
    expect(second.projectsDir).not.toBe(first.projectsDir);

    const host = await McpAgent.pair(second, tester("Second Machine"));
    const listed = (await host.call("project", { action: "list" })) as {
      projects: { project: { id: string }; fileName: string }[];
    };
    const reopened = listed.projects.find((p) => p.fileName === fileName);
    expect(reopened, `${fileName} is listed on the second instance`).toBeDefined();
    const there = reopened?.project.id ?? "";
    await host.context(there);
    const carriedV1 = (await host.checkpoints(there)).find((c) => c.id === v1);
    mustHold(
      carriedV1 !== undefined,
      "broken historical dependency",
      "Checkout v1 did not travel with the project file to the second instance.",
    );
    await host.restore(there, v1);
    const order = await host.node(there, checkout, orderId);
    mustHold(
      order !== undefined && labelOf(order) === "Place order",
      "broken historical dependency",
      `Checkout v1 reopened without its order Button as saved (${JSON.stringify(labelOf(order))}).`,
    );
    expect((await host.readNodes(there, checkout)).map((n) => n.id)).toEqual(
      expect.arrayContaining([mainId, titleId, personId]),
    );
    // Reopening the old version elsewhere leaves the first machine as it was.
    expect(labelOf(await claude.node(project, checkout, orderId))).toBe("Buy now");

    // The person opens it on the second instance and sees version 1.
    const elsewhere = await browser.newContext({
      viewport: { width: 1440, height: 900 },
    });
    const view = await elsewhere.newPage();
    await openEditor(view, second, { pageId: ATOM.page, artboardId: checkout }, there);
    await expect(artboardOnCanvas(view, checkout)).toBeVisible();
    await expect(canvasNode(view, orderId)).toContainText("Place order");

    // Another agent continues the work there.
    const sim = await runSim(second, {
      name: "release-continue",
      project: there,
      maxWrites: 3,
      agents: [
        {
          client: "claude-code",
          clientVersion: "2.3.1",
          model: "claude-sonnet-4-5",
          reasoningEffort: "medium",
          artboard: checkout,
          parent: mainId,
        },
      ],
    });
    expect(sim.report.failures).toBe(0);
    expect(sim.report.committed).toBeGreaterThan(0);
    await expect(
      view.locator(`[data-artboard-id="${checkout}"] [data-node-id^="n_sim"]`).first(),
    ).toBeVisible();
    const history = await host.history(there);
    expect(
      history.some((h) => h.actor.agent?.client?.name === "claude-code"),
      "the second instance's history shows the agent that carried on",
    ).toBe(true);
    await elsewhere.close();
  } finally {
    await second?.stop();
    await first.stop();
    rmSync(carried, { recursive: true, force: true });
  }
});
