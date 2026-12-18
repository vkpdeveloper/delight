// Scenario 4, components: the person inserts a Button from the library and
// an agent inserts one through MCP. There is one Button definition, a new
// shared radius reaches both, and a text change on one leaves the other.

import { expect, test } from "@playwright/test";
import {
  collectionNamed,
  McpAgent,
  newId,
  tester,
  variableNamed,
} from "./support/agent";
import { guardSuite } from "./support/blockers";
import {
  buttonComponent,
  buttonNode,
  componentsNamed,
  insertOp,
  labelOf,
} from "./support/design";
import { Instance } from "./support/server";
import {
  ATOM,
  canvasNode,
  focusCanvas,
  openEditor,
  previewNode,
  propertyField,
  radiusOf,
  showPreview,
} from "./support/ui";

guardSuite();

test("4 components: a Button inserted by hand and through MCP share one definition", async ({
  page,
}) => {
  const server = await Instance.start();
  try {
    const project = ATOM.project;
    const agent = await McpAgent.pair(server, tester("Component Builder"));
    await agent.context(project);
    const componentId = await buttonComponent(agent, project);
    const before = new Set(
      (await agent.readNodes(project, ATOM.billing)).map((node) => node.id),
    );

    // By hand: select Billing's main frame, open the library, insert a Button.
    await openEditor(page, server, {
      pageId: ATOM.page,
      artboardId: ATOM.billing,
      nodeIds: [ATOM.billingMain],
    });
    await focusCanvas(page);
    await page.keyboard.press("Alt+Digit2");
    const library = page.getByRole("region", { name: "Components" });
    await expect(library).toBeVisible();
    await library.getByRole("button", { name: "Insert Button", exact: true }).click();
    let manualId = "";
    await expect
      .poll(
        async () => {
          const nodes = await agent.readNodes(project, ATOM.billing);
          const added = nodes.find(
            (node) =>
              !before.has(node.id) && node.instance?.componentId === componentId,
          );
          manualId = added?.id ?? "";
          return manualId;
        },
        { message: "the Button inserted by hand reaches the runtime" },
      )
      .not.toBe("");
    await expect(canvasNode(page, manualId)).toBeVisible();

    // Through MCP: the agent inserts its own Button.
    const agentId = newId("n");
    await agent.commit(
      project,
      { artboards: [ATOM.billing] },
      [
        insertOp(ATOM.billing, ATOM.billingMain, [
          buttonNode(agentId, componentId, "Agent button"),
        ]),
      ],
      "Add a Button",
    );
    await expect(canvasNode(page, agentId)).toBeVisible();

    // One definition: both instances point at it, and nothing was copied.
    expect(await componentsNamed(agent, project, "Button")).toHaveLength(1);
    const manual = await agent.node(project, ATOM.billing, manualId);
    const mcp = await agent.node(project, ATOM.billing, agentId);
    expect(manual?.instance?.componentId).toBe(componentId);
    expect(mcp?.instance?.componentId).toBe(componentId);
    const usages = (await agent.componentUsages(project, componentId)).map(
      (usage) => usage.nodeId,
    );
    expect(usages).toEqual(expect.arrayContaining([manualId, agentId]));

    // A new shared radius reaches both Buttons.
    await showPreview(page, "Billing");
    const manualView = previewNode(page, "Billing", manualId);
    const agentView = previewNode(page, "Billing", agentId);
    await expect(manualView).toBeVisible();
    await expect(agentView).toBeVisible();
    const radiusBefore = await radiusOf(manualView);
    expect(await radiusOf(agentView)).toBe(radiusBefore);

    const tokens = await agent.tokens(project);
    const radius = variableNamed(tokens, "radius");
    const density = collectionNamed(tokens, "Density");
    await agent.commit(
      project,
      { library: true },
      [
        {
          op: "updateVariable",
          variableId: radius.id,
          values: {
            [density.mode("Comfortable")]: {
              kind: "dimension",
              value: 1.5,
              unit: "rem",
            },
          },
        },
      ],
      "Rounder corners everywhere",
    );
    await expect.poll(() => radiusOf(manualView)).not.toBe(radiusBefore);
    const radiusAfter = await radiusOf(manualView);
    await expect.poll(() => radiusOf(agentView)).toBe(radiusAfter);

    // A text change on one leaves its sibling alone.
    const agentLabel = labelOf(await agent.node(project, ATOM.billing, agentId));
    await openEditor(page, server, {
      pageId: ATOM.page,
      artboardId: ATOM.billing,
      nodeIds: [manualId],
    });
    await focusCanvas(page);
    await page.keyboard.press("Alt+Digit8");
    const label = propertyField(page, "label");
    await label.fill("Pay invoice");
    await label.press("Enter");
    await expect
      .poll(async () => labelOf(await agent.node(project, ATOM.billing, manualId)))
      .toBe("Pay invoice");
    expect(labelOf(await agent.node(project, ATOM.billing, agentId))).toBe(
      agentLabel,
    );
    await showPreview(page, "Billing");
    await expect(previewNode(page, "Billing", manualId)).toContainText(
      "Pay invoice",
    );
    await expect(previewNode(page, "Billing", agentId)).toContainText(
      "Agent button",
    );
  } finally {
    await server.stop();
  }
});
