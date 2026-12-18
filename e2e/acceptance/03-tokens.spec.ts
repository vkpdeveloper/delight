// Scenario 3, tokens: an agent points Dark's primary at a new brand color,
// then renames the token behind it. Dark buttons change, light buttons
// hold, a local label override survives, a checkpoint saved before still
// shows the old colors, and history written before stays as it was.

import { expect, test } from "@playwright/test";
import {
  collectionNamed,
  exportedText,
  McpAgent,
  newId,
  tester,
  variableNamed,
} from "./support/agent";
import { guardSuite, mustHold } from "./support/blockers";
import { labelOf, relabelOp } from "./support/design";
import { Instance } from "./support/server";
import {
  ATOM,
  chooseMode,
  openEditor,
  paintOf,
  previewNode,
  showPreview,
} from "./support/ui";

guardSuite();

const BRAND = "oklch(0.62 0.21 35)";

test("3 tokens: change Dark primary, rename its token; Light holds, checkpoint keeps the old", async ({
  page,
}) => {
  const server = await Instance.start();
  try {
    const project = ATOM.project;
    const agent = await McpAgent.pair(server, tester("Token Keeper"));
    await agent.context(project);
    const library = await agent.tokens(project);
    const colors = collectionNamed(library, "Color");
    const light = colors.mode("Light");
    const dark = colors.mode("Dark");
    const primitives = collectionNamed(library, "Primitives");
    const primary = variableNamed(library, "primary");
    const lightBefore = await agent.resolve(project, primary.id, {
      [colors.id]: light,
    });
    const darkBefore = await agent.resolve(project, primary.id, {
      [colors.id]: dark,
    });

    // A local override on Profile's Button, which must survive.
    await agent.commit(
      project,
      { artboards: [ATOM.profile] },
      [relabelOp(ATOM.profileButton, "Go Pro")],
      "Override the Profile button's label",
    );
    const historyBefore = await agent.history(project);
    const checkpointId = await agent.saveCheckpoint(project, "Before brand");

    // The person watches the Button in Preview, in both modes.
    await openEditor(page, server, {
      pageId: ATOM.page,
      artboardId: ATOM.profile,
      nodeIds: [ATOM.profileButton],
    });
    await showPreview(page, "Profile");
    const button = previewNode(page, "Profile", ATOM.profileButton);
    await expect(button).toContainText("Go Pro");
    await chooseMode(page, "Profile", "Color", "Light");
    const lightPaint = await paintOf(button);
    await chooseMode(page, "Profile", "Color", "Dark");
    const darkPaint = await paintOf(button);
    expect(darkPaint).not.toBe(lightPaint);

    // The agent adds a brand primitive and points Dark's primary at it.
    const brandId = newId("var");
    await agent.commit(
      project,
      { library: true },
      [
        {
          op: "createVariable",
          id: brandId,
          collectionId: primitives.id,
          name: "brand.500",
          type: "color",
          tier: "primitive",
          values: {
            [primitives.mode("Value")]: { kind: "color", value: BRAND },
          },
        },
        {
          op: "updateVariable",
          variableId: primary.id,
          values: { [dark]: { kind: "alias", variableId: brandId } },
        },
      ],
      "Brand the dark primary",
    );
    await expect.poll(() => paintOf(button)).not.toBe(darkPaint);
    const darkAfter = await paintOf(button);
    await chooseMode(page, "Profile", "Color", "Light");
    await expect.poll(() => paintOf(button)).toBe(lightPaint);

    // Then renames the token behind it.
    await agent.commit(
      project,
      { library: true },
      [{ op: "updateVariable", variableId: brandId, name: "brand.accent" }],
      "Rename the brand token",
    );
    const darkChain = await agent.resolve(project, primary.id, {
      [colors.id]: dark,
    });
    expect(darkChain.map((step) => step.name)).toEqual([
      "primary",
      "brand.accent",
    ]);
    expect(darkChain.at(-1)?.value).toEqual({ kind: "color", value: BRAND });
    const lightChain = await agent.resolve(project, primary.id, {
      [colors.id]: light,
    });
    expect(lightChain).toEqual(lightBefore);
    expect(darkChain).not.toEqual(darkBefore);

    // Both modes in the editor after the rename: Dark keeps the brand,
    // Light holds, and the override is still there.
    await chooseMode(page, "Profile", "Color", "Dark");
    await expect.poll(() => paintOf(button)).toBe(darkAfter);
    await chooseMode(page, "Profile", "Color", "Light");
    await expect.poll(() => paintOf(button)).toBe(lightPaint);
    await expect(button).toContainText("Go Pro");
    expect(
      labelOf(await agent.node(project, ATOM.profile, ATOM.profileButton)),
    ).toBe("Go Pro");

    // The checkpoint saved before still resolves to the old colors.
    const then = await agent.exportProject({
      projectId: project,
      kind: "designSystem",
      checkpointId,
    });
    const now = await agent.exportProject({
      projectId: project,
      kind: "designSystem",
    });
    mustHold(
      then.files.length > 0,
      "broken historical dependency",
      "The checkpoint's design system exported no files.",
    );
    expect(exportedText(now)).toContain(BRAND);
    mustHold(
      !exportedText(then).includes(BRAND) &&
        !exportedText(then).includes("brand"),
      "broken historical dependency",
      "The checkpoint saved before the change already shows the brand token.",
    );

    // History written before the change is unchanged.
    const historyAfter = await agent.history(project);
    const record = (entry: (typeof historyBefore)[number]) => ({
      sequence: entry.sequence,
      operationId: entry.operationId,
      actor: entry.actor.id,
      label: entry.label,
      at: entry.at,
      artboards: entry.artboards,
      libraryRevision: entry.libraryRevision,
    });
    const kept = historyAfter
      .filter((entry) =>
        historyBefore.some((old) => old.sequence === entry.sequence),
      )
      .map(record);
    expect(kept).toEqual(historyBefore.map(record));
    expect(historyAfter.length).toBeGreaterThan(historyBefore.length);
  } finally {
    await server.stop();
  }
});
