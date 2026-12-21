// Scenario 1, model: one agent moves Billing to a new page while another
// agent edits Profile. Both changes land, the old Billing link still opens
// Billing on its new page, and a duplicate of Billing keeps its Button
// linked to the same component while the two labels change independently.

import { expect, test } from "@playwright/test";
import { McpAgent, newId, pageOf, tester } from "./support/agent";
import { guardSuite, mustHold } from "./support/blockers";
import { labelOf, relabelOp } from "./support/design";
import { Instance } from "./support/server";
import {
  ATOM,
  artboardOnCanvas,
  canvasNode,
  openEditor,
  previewNode,
  showPreview,
} from "./support/ui";

guardSuite();

test("1 model: move Billing during an edit to Profile; link and duplicate hold", async ({
  page,
}) => {
  const server = await Instance.start();
  try {
    const project = ATOM.project;
    const mover = await McpAgent.pair(server, tester("Page Mover"));
    const writer = await McpAgent.pair(server, tester("Profile Writer"));
    await mover.context(project);

    // The person has the Billing link open on the Screens page.
    const oldLink = { pageId: ATOM.page, artboardId: ATOM.billing };
    await openEditor(page, server, oldLink);

    // The Profile edit reads its revision before the move starts.
    const profileExpect = await writer.expect(project, {
      artboards: [ATOM.profile],
    });
    const newPage = newId("pg");
    const [moved, edited] = await Promise.allSettled([
      mover.canvas(
        project,
        [
          {
            op: "createPage",
            id: newPage,
            name: "Billing flow",
            position: { kind: "end" },
          },
          {
            op: "moveArtboard",
            artboardId: ATOM.billing,
            pageId: newPage,
            position: { kind: "end" },
          },
        ],
        "Give Billing its own page",
      ),
      writer.write(
        project,
        profileExpect,
        [relabelOp(ATOM.profileButton, "Upgrade to Pro")],
        "Reword the Profile button",
      ),
    ]);
    expect(moved.status, `the move: ${String((moved as PromiseRejectedResult).reason ?? "")}`).toBe(
      "fulfilled",
    );
    expect(
      edited.status,
      `the Profile edit: ${String((edited as PromiseRejectedResult).reason ?? "")}`,
    ).toBe("fulfilled");

    // Both acknowledged changes are in the project.
    const after = await mover.context(project);
    expect(pageOf(after, ATOM.billing)).toBe(newPage);
    expect(pageOf(after, ATOM.profile)).toBe(ATOM.page);
    const profileButton = await mover.node(
      project,
      ATOM.profile,
      ATOM.profileButton,
    );
    mustHold(
      labelOf(profileButton) === "Upgrade to Pro",
      "lost acknowledged edit",
      `Profile's button reads ${JSON.stringify(labelOf(profileButton))} after the move.`,
    );

    // The open editor sees Billing leave the Screens page.
    await expect(artboardOnCanvas(page, ATOM.billing)).toHaveCount(0);
    await expect(artboardOnCanvas(page, ATOM.profile)).toBeVisible();

    // The old link still opens Billing, now on its own page.
    await openEditor(page, server, oldLink);
    await expect(page).toHaveURL(new RegExp(`page=${newPage}`));
    await expect(artboardOnCanvas(page, ATOM.billing)).toBeVisible();
    await expect(artboardOnCanvas(page, ATOM.profile)).toHaveCount(0);
    await expect(page.getByTestId("link-note")).toHaveCount(0);

    // A link to the Button itself opens it selected.
    await openEditor(page, server, {
      pageId: ATOM.page,
      artboardId: ATOM.billing,
      nodeIds: [ATOM.billingButton],
    });
    await expect(page).toHaveURL(new RegExp(`page=${newPage}`));
    await expect(canvasNode(page, ATOM.billingButton)).toBeVisible();
    expect(page.url()).toContain(`node=${ATOM.billingButton}`);

    // Duplicate Billing: the copy's Button links to the same component.
    const copyId = newId("ab");
    await mover.canvas(
      project,
      [
        {
          op: "duplicateArtboard",
          artboardId: ATOM.billing,
          id: copyId,
          pageId: newPage,
          name: "Billing copy",
          x: 480,
          y: 0,
        },
      ],
      "Duplicate Billing",
    );
    const original = await mover.node(project, ATOM.billing, ATOM.billingButton);
    const copyNodes = await mover.readNodes(project, copyId);
    const copyButton = copyNodes.find(
      (node) =>
        node.instance?.componentId === original?.instance?.componentId &&
        node.instance !== undefined,
    );
    expect(copyButton, "the copy has a linked Button").toBeDefined();
    if (!copyButton || !original?.instance) throw new Error("unreachable");
    expect(copyButton.id).not.toBe(ATOM.billingButton);
    expect(copyButton.instance?.componentId).toBe(original.instance.componentId);
    expect(labelOf(copyButton)).toBe(labelOf(original));

    const usages = (await mover.call("components", {
      action: "usages",
      projectId: project,
      componentId: original.instance.componentId,
    })) as { usages: { nodeId: string }[] };
    const using = usages.usages.map((usage) => usage.nodeId);
    expect(using).toContain(ATOM.billingButton);
    expect(using).toContain(copyButton.id);

    // Labels change independently, in both directions.
    await mover.commit(
      project,
      { artboards: [copyId] },
      [relabelOp(copyButton.id, "Pay now")],
      "Reword the copy's button",
    );
    expect(labelOf(await mover.node(project, ATOM.billing, ATOM.billingButton))).toBe(
      "Update card",
    );
    await mover.commit(
      project,
      { artboards: [ATOM.billing] },
      [relabelOp(ATOM.billingButton, "Change card")],
      "Reword Billing's button",
    );
    expect(labelOf(await mover.node(project, copyId, copyButton.id))).toBe(
      "Pay now",
    );

    // The person sees both labels as working UI.
    await openEditor(page, server, {
      pageId: newPage,
      artboardId: copyId,
      nodeIds: [copyButton.id],
    });
    await showPreview(page, "Billing copy");
    await expect(previewNode(page, "Billing copy", copyButton.id)).toContainText(
      "Pay now",
    );
    await openEditor(page, server, {
      pageId: newPage,
      artboardId: ATOM.billing,
      nodeIds: [ATOM.billingButton],
    });
    await showPreview(page, "Billing");
    await expect(previewNode(page, "Billing", ATOM.billingButton)).toContainText(
      "Change card",
    );
  } finally {
    await server.stop();
  }
});
