// Agents in the editor are named by who they are and which client they run
// in, wherever they appear: the cursor on the canvas, the activity tag on an
// artboard, the "Here now" row, and the badges in the Layers panel and the
// inspector. A screen reader user hears "Amber Falcon, Codex", not just
// "Amber Falcon", so two agents with the same model in different clients
// read apart. Where only the name shows on screen, the client follows it in
// parentheses, "Amber Falcon (Codex)", so the name still starts with what a
// person sees.

import { expect, type Locator, type Page, test } from "@playwright/test";
import { DelightServer } from "../support/server";
import { VIEWPORTS } from "./screens";
import {
  AMBER,
  ATOM,
  COBALT,
  type Declared,
  declareAgent,
  editorPath,
  expectNoAxeViolations,
  focused,
  focusIsVisible,
  literal,
  nameAndClient,
  openEditor,
  ProfileWriter,
  profileLink,
  THEME_NAMES,
  THEMES,
  type Theme,
} from "./support";

let server: DelightServer;
let amber: Declared;
let cobalt: Declared;
let writer: ProfileWriter;

test.use(VIEWPORTS.full);

test.beforeEach(async ({ page }) => {
  server = await DelightServer.start();
  await page.emulateMedia({ reducedMotion: "reduce" });
  amber = await declareAgent(server, AMBER);
  cobalt = await declareAgent(server, COBALT);
  writer = new ProfileWriter(amber.context);
});

test.afterEach(async () => {
  await server.stop();
});

const cursorOf = (page: Page, who: Declared): Locator =>
  page.getByTestId(`presence-cursor-${who.actorId}`).getByRole("button");
const tagOf = (page: Page, who: Declared): Locator =>
  page.locator(
    `[data-presence-layer="activity"] button[data-actor-id="${who.actorId}"]`,
  );
const hereNowOf = (page: Page, who: Declared): Locator =>
  page
    .getByRole("list", { name: "Here now" })
    .locator(`button[data-actor-id="${who.actorId}"]`);

/** Both agents write to Profile while the editor is open. Returns their layers. */
async function bothAtWork(
  page: Page,
  theme: Theme = "light",
): Promise<{ amberNode: string; cobaltNode: string }> {
  await openEditor(page, server, { path: profileLink(), theme });
  const amberNode = await writer.addText(
    amber,
    "Hello from Amber",
    "Add a greeting",
    40,
    40,
  );
  const cobaltNode = await writer.addText(
    cobalt,
    "Hello from Cobalt",
    "Add a reply",
    40,
    120,
  );
  await expect(
    page.locator(`.dl-artboard [data-node-id="${cobaltNode}"]`).first(),
  ).toBeVisible();
  return { amberNode, cobaltNode };
}

test("cursors name the agent and its client", async ({ page }) => {
  await bothAtWork(page);
  for (const who of [amber, cobalt]) {
    const cursor = cursorOf(page, who);
    await expect(cursor, `${who.displayName}'s cursor`).toBeVisible();
    await expect(cursor).toHaveAccessibleName(nameAndClient(who));
  }
  // The two read apart even though both are agents at the same artboard.
  const names = await Promise.all(
    [amber, cobalt].map((who) =>
      cursorOf(page, who).getAttribute("aria-label"),
    ),
  );
  expect(new Set(names).size).toBe(2);
});

test("a focused cursor is reachable, visible and describes its model", async ({
  page,
}) => {
  await bothAtWork(page);
  const cursor = cursorOf(page, amber);
  await expect(cursor).toBeVisible();
  await cursor.focus();
  const stop = await focused(page);
  expect(stop.problems, "the focused cursor").toEqual([]);
  expect(
    await focusIsVisible(page, stop),
    "a visible focus ring on the cursor",
  ).toBe(true);
  // The model as people say it; the reasoning effort is never shown.
  await expect(cursor).toHaveAccessibleDescription(
    new RegExp(literal(AMBER.modelName)),
  );
  await expect(cursor).not.toHaveAccessibleDescription(/reasoning|effort/i);
  // Escape hides the details and leaves focus where it was.
  await page.keyboard.press("Escape");
  await expect(page.getByRole("tooltip")).toHaveCount(0);
  await expect(cursor).toBeFocused();
});

test("artboard activity tags name the agent and its client", async ({
  page,
}) => {
  await bothAtWork(page);
  for (const who of [amber, cobalt]) {
    const tag = tagOf(page, who);
    await expect(tag, `${who.displayName}'s activity tag`).toBeVisible();
    await expect(tag).toHaveAccessibleName(nameAndClient(who));
  }
});

test("the Here now row names the agent and its client", async ({ page }) => {
  await bothAtWork(page);
  for (const who of [amber, cobalt]) {
    const badge = hereNowOf(page, who);
    await expect(badge, `${who.displayName} in Here now`).toBeVisible();
    // "Follow Amber Falcon, Codex": the action, then who, then which client.
    // The initials on screen are part of the avatar picture.
    await expect(badge).toHaveAccessibleName(nameAndClient(who));
    await expect(badge).toHaveAccessibleName(/^Follow /);
  }
  // Pressing it follows, and its name and pressed state say so.
  const badge = hereNowOf(page, amber);
  await badge.focus();
  await page.keyboard.press("Enter");
  await expect(badge).toHaveAttribute("aria-pressed", "true");
  await expect(badge).toHaveAccessibleName(/^Stop following /);
  await expect(badge).toHaveAccessibleName(nameAndClient(amber));
  await page.keyboard.press("Escape");
});

test("Layers and the inspector name who last edited a layer", async ({
  page,
}) => {
  const { amberNode } = await bothAtWork(page);
  await page.goto(
    `${server.baseUrl}${editorPath(ATOM.project, {
      pageId: ATOM.page,
      artboardId: ATOM.profile,
      nodeIds: [amberNode],
    })}`,
  );
  const inspector = page.getByRole("complementary", {
    name: "Inspector",
    exact: true,
  });
  const lastEdited = inspector.locator(
    `[data-actor="${amber.actorId}"] button[data-actor-id="${amber.actorId}"]`,
  );
  await expect(lastEdited, "Last edited by in the inspector").toBeVisible();
  await expect(lastEdited).toHaveAccessibleName(nameAndClient(amber));

  const layers = page.getByRole("complementary", {
    name: "Layers",
    exact: true,
  });
  const inLayers = layers.locator(`button[data-actor-id="${amber.actorId}"]`);
  if ((await inLayers.count()) > 0) {
    await expect(inLayers.first()).toHaveAccessibleName(nameAndClient(amber));
  }
});

test("every badge for an agent anywhere on screen names its client", async ({
  page,
}) => {
  await bothAtWork(page);
  for (const who of [amber, cobalt]) {
    const everywhere = page.locator(
      `button[data-actor-id="${who.actorId}"]:visible`,
    );
    await expect(everywhere.first()).toBeVisible();
    const count = await everywhere.count();
    for (let i = 0; i < count; i++) {
      const one = everywhere.nth(i);
      const where = (await one.evaluate(
        (el) =>
          el
            .closest("[aria-label], [data-presence-layer]")
            ?.getAttribute("aria-label") ??
          el
            .closest("[data-presence-layer]")
            ?.getAttribute("data-presence-layer") ??
          "page",
      )) as string;
      await expect(one, `${who.displayName} in ${where}`).toHaveAccessibleName(
        nameAndClient(who),
      );
    }
  }
});

for (const theme of THEMES) {
  test(`with agents at work the editor passes axe in ${THEME_NAMES[theme]}`, async ({
    page,
  }) => {
    await bothAtWork(page, theme);
    await expect(cursorOf(page, amber)).toBeVisible();
    await expect(tagOf(page, cobalt)).toBeVisible();
    await expectNoAxeViolations(page, `agents at work, ${THEME_NAMES[theme]}`);
  });
}
