// Scenario 6, history integrity: a checkpoint covers an artboard with an
// image, a dark duplicate, a font token, a color token and a component.
// Then every one of those dependencies changes (the image and its file are
// deleted too) and the server restarts. The checkpoint still exports and
// draws exactly as it was saved. A dependency that no longer resolves is a
// broken historical dependency, and fails the whole suite.

import { createHash } from "node:crypto";
import { expect, test } from "@playwright/test";
import {
  collectionNamed,
  type ExportOutput,
  McpAgent,
  newId,
  tester,
  variableNamed,
} from "./support/agent";
import { blocker, guardSuite, mustHold } from "./support/blockers";
import {
  buttonComponent,
  imageNode,
  insertOp,
  LOGO_BYTES,
  swapClass,
  uploadLogo,
} from "./support/design";
import { exportBytes } from "./support/export-app";
import { Instance } from "./support/server";
import { ATOM, artboardOnCanvas, openEditor } from "./support/ui";

guardSuite();

const NEW_PRIMARY = "oklch(0.55 0.2 150)";
const NEW_FONT = "Georgia, serif";

/** The exported Button component's source. */
function buttonSource(files: Map<string, Buffer>): string {
  const found = [...files].find(([path]) => /components\/ui\/button\.tsx$/.test(path));
  if (!found) throw new Error(`No Button in the export: ${[...files.keys()].join(", ")}`);
  return found[1].toString("utf8");
}

function sha(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

test("6 history: a checkpoint keeps its image, modes, tokens and component through changes and a restart", async ({
  page,
}) => {
  // Exports, a restart and a comparison: more than the default budget.
  test.setTimeout(8 * 60_000);
  const server = await Instance.start();
  try {
    const project = ATOM.project;
    let agent = await McpAgent.pair(server, tester("History Keeper"));
    await agent.context(project);

    // Billing gets a logo, and a dark duplicate.
    const assetId = await uploadLogo(agent, project);
    const logoId = newId("n");
    await agent.commit(
      project,
      { artboards: [ATOM.billing], library: true },
      [insertOp(ATOM.billing, ATOM.billingMain, [imageNode(logoId, "Logo", assetId)])],
      "Add the logo to Billing",
    );
    let library = await agent.tokens(project);
    const color = collectionNamed(library, "Color");
    const darkId = newId("ab");
    await agent.canvas(
      project,
      [
        {
          op: "duplicateArtboard",
          artboardId: ATOM.billing,
          id: darkId,
          pageId: ATOM.page,
          name: "Billing dark",
          x: 0,
          y: 2400,
        },
        {
          op: "updateArtboard",
          artboardId: darkId,
          modes: { [color.id]: color.mode("Dark") },
        },
      ],
      "Add a dark Billing",
    );

    const flow = await agent.saveCheckpoint(project, "Billing flow");
    const exportAt = (artboardId: string, checkpointId?: string) =>
      agent.exportProject({
        projectId: project,
        kind: "react",
        artboardId,
        ...(checkpointId ? { checkpointId } : {}),
      });
    const saved = await exportBytes(server, await exportAt(ATOM.billing, flow));
    const savedText = [...saved.values()].map((b) => b.toString("utf8")).join("\n");
    expect(savedText).toContain("ui-sans-serif");
    expect(buttonSource(saved)).toContain("rounded-md");

    // Every dependency changes: the font, the primary color in both modes,
    // the Button's corners, and the logo with its file.
    library = await agent.tokens(project);
    const font = variableNamed(library, "font.sans");
    const primary = variableNamed(library, "primary");
    const fontModes = Object.keys(font.values);
    const componentId = await buttonComponent(agent, project);
    const button = await agent.component(project, componentId);
    expect(JSON.stringify(button)).toContain("rounded-md");
    await agent.commit(
      project,
      { artboards: [ATOM.billing], library: true },
      [
        {
          op: "updateVariable",
          variableId: font.id,
          values: Object.fromEntries(
            fontModes.map((mode) => {
              const kind = font.values[mode]?.kind;
              return [
                mode,
                {
                  kind: kind && kind !== "alias" ? kind : "fontFamily",
                  value: NEW_FONT,
                },
              ];
            }),
          ),
        },
        {
          op: "updateVariable",
          variableId: primary.id,
          values: {
            [color.mode("Light")]: { kind: "color", value: NEW_PRIMARY },
            [color.mode("Dark")]: { kind: "color", value: NEW_PRIMARY },
          },
        },
        {
          op: "updateComponent",
          definition: swapClass(button, "rounded-md", "rounded-full"),
        },
        { op: "deleteNodes", nodeIds: [logoId] },
      ],
      "Change the font, primary and Button, and drop the logo",
    );
    // The logo's layer is also in Billing dark; drop it there, then the file.
    const darkLogo = (await agent.readNodes(project, darkId)).filter(
      (node) => node.kind === "image",
    );
    await agent.commit(
      project,
      { artboards: [darkId], library: true },
      [
        ...(darkLogo.length > 0
          ? [{ op: "deleteNodes", nodeIds: darkLogo.map((node) => node.id) }]
          : []),
        { op: "deleteAsset", assetId },
      ],
      "Delete the logo file",
    );
    library = await agent.tokens(project);
    expect(library.variables.map((v) => v.name)).toContain("font.sans");

    // The server goes down hard and comes back on the same files.
    await server.restart();
    agent = await McpAgent.pair(server, tester("History Keeper"));
    await agent.context(project);

    // The checkpoint is still listed and still exports as it was saved.
    const listed = await agent.checkpoints(project);
    mustHold(
      listed.some((c) => c.id === flow),
      "broken historical dependency",
      "The checkpoint Billing flow is gone after the restart.",
    );
    for (const [artboardId, name] of [
      [ATOM.billing, "Billing"],
      [darkId, "Billing dark"],
    ] as const) {
      let out: ExportOutput;
      let files: Map<string, Buffer>;
      try {
        out = await exportAt(artboardId, flow);
        files = await exportBytes(server, out);
      } catch (error) {
        blocker(
          "broken historical dependency",
          `${name} at Billing flow no longer exports: ${String(error)}`,
        );
      }
      const text = [...files]
        .filter(([path]) => /\.(tsx?|css)$/.test(path))
        .map(([, bytes]) => bytes.toString("utf8"))
        .join("\n");
      const logo = [...files].find(([, bytes]) => sha(bytes) === sha(LOGO_BYTES));
      mustHold(
        logo !== undefined,
        "broken historical dependency",
        `${name} at Billing flow exports without its logo file (${[...files.keys()].join(", ")}).`,
      );
      mustHold(
        text.includes("ui-sans-serif") && !text.includes("Georgia"),
        "broken historical dependency",
        `${name} at Billing flow lost its saved font.`,
      );
      const buttonFile = buttonSource(files);
      mustHold(
        buttonFile.includes("rounded-md") && !buttonFile.includes("rounded-full"),
        "broken historical dependency",
        `${name} at Billing flow exports the Button's new corners.`,
      );
      mustHold(
        !text.includes(NEW_PRIMARY),
        "broken historical dependency",
        `${name} at Billing flow exports the new primary color.`,
      );
      expect(out.manifest.components).toContain("Button");
    }

    // The current design has the changes, and no logo.
    const now = await exportBytes(server, await exportAt(ATOM.billing));
    const nowText = [...now]
      .filter(([path]) => /\.(tsx?|css)$/.test(path))
      .map(([, bytes]) => bytes.toString("utf8"))
      .join("\n");
    expect(nowText).toContain("Georgia");
    expect(buttonSource(now)).toContain("rounded-full");
    expect(nowText).toContain(NEW_PRIMARY);
    expect([...now.values()].some((b) => sha(b) === sha(LOGO_BYTES))).toBe(false);

    // Comparing names every dependency that changed.
    const comparison = await agent.compare(
      project,
      { kind: "checkpoint", checkpointId: flow },
      { kind: "current" },
    );
    expect(comparison.variables).toEqual(
      expect.arrayContaining([font.id, primary.id]),
    );
    expect(comparison.components).toContain(componentId);
    expect(comparison.artboards.map((a) => a.artboardId)).toContain(ATOM.billing);

    // The person compares the checkpoint with now: the saved side draws
    // the logo from its file.
    await openEditor(page, server, { pageId: ATOM.page, artboardId: ATOM.billing });
    await page.getByRole("button", { name: "Version history" }).first().click();
    const versions = page.getByRole("list", { name: "Versions" });
    await expect(versions).toBeVisible();
    await versions
      .locator('li[aria-label="Billing flow"]')
      .getByRole("button", { name: "Compare", exact: true })
      .click();
    const picker = page.getByRole("combobox", { name: "Artboard" });
    await picker.click();
    await page.getByRole("option", { name: /^Billing( ·.*)?$/ }).click();
    const savedSide = page
      .frameLocator('[data-compare-side="from"] iframe')
      .locator(`[data-node-id="${logoId}"]`)
      .first();
    await expect(savedSide).toBeVisible();
    await expect
      .poll(
        () =>
          savedSide.evaluate((element) => {
            const image =
              element instanceof HTMLImageElement
                ? element
                : element.querySelector("img");
            return image?.complete ? image.naturalWidth : 0;
          }),
        { message: "the saved logo loads in the comparison" },
      )
      .toBeGreaterThan(0);
    await expect(
      page
        .frameLocator('[data-compare-side="to"] iframe')
        .locator(`[data-node-id="${logoId}"]`),
    ).toHaveCount(0);
    await page.getByRole("button", { name: "Back to current" }).click();
    await expect(artboardOnCanvas(page, ATOM.billing)).toBeVisible();
  } finally {
    await server.stop();
  }
});
