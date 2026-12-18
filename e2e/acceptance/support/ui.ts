// What the person does and sees in the editor: opening a link, the canvas,
// Preview and its iframe, the inspector, and the agent badges with their
// hover details.

import {
  expect,
  type FrameLocator,
  type Locator,
  type Page,
} from "@playwright/test";

/** Ids the seed step gives the Atom project (crates/runtime/src/seed.rs). */
export const ATOM = {
  project: "prj_atom0000001",
  page: "pg_screens0001",
  profile: "ab_profile0001",
  profileMain: "n_profilemain1",
  profileButton: "n_profilebtn01",
  settings: "ab_settings001",
  settingsMain: "n_settingsmain",
  billing: "ab_billing0001",
  billingMain: "n_billingmain1",
  billingTitle: "n_billingtitle",
  billingButton: "n_billingbtn01",
} as const;

/** Two capitalised words, the way the runtime names agents. */
export const TWO_WORDS = /^\p{Lu}\p{Ll}+ \p{Lu}\p{Ll}+$/u;

export function editorPath(
  projectId: string,
  link: { pageId?: string; artboardId?: string; nodeIds?: string[] } = {},
): string {
  const query: string[] = [];
  if (link.pageId) query.push(`page=${link.pageId}`);
  if (link.artboardId) query.push(`artboard=${link.artboardId}`);
  if (link.nodeIds?.length) query.push(`node=${link.nodeIds.join(",")}`);
  return `/p/${projectId}${query.length > 0 ? `?${query.join("&")}` : ""}`;
}

/** Opens the editor at a link and waits for the canvas. */
export async function openEditor(
  page: Page,
  server: { baseUrl: string },
  link: { pageId?: string; artboardId?: string; nodeIds?: string[] },
  projectId: string = ATOM.project,
): Promise<void> {
  await page.goto(server.baseUrl + editorPath(projectId, link));
  if (link.artboardId) {
    await expect(artboardOnCanvas(page, link.artboardId)).toBeVisible();
  }
}

export function artboardOnCanvas(page: Page, artboardId: string): Locator {
  return page.locator(`div[data-artboard-id="${artboardId}"]`).first();
}

/** A layer as the canvas draws it. */
export function canvasNode(page: Page, nodeId: string): Locator {
  return page.locator(`[data-artboard-id] [data-node-id="${nodeId}"]`).first();
}

/** Moves focus to the canvas, the way the skip link does. */
export async function focusCanvas(page: Page): Promise<void> {
  await page.locator("#canvas").focus();
}

/** The modifier the editor reads for its shortcuts, by user agent. */
export async function modKey(page: Page): Promise<"Meta" | "Control"> {
  const mac = await page.evaluate(() =>
    /Mac|iPhone|iPad|iPod/.test(navigator.userAgent),
  );
  return mac ? "Meta" : "Control";
}

/** Selects a layer from the keyboard through the command menu. */
export async function selectFromKeyboard(
  page: Page,
  layerName: string,
): Promise<void> {
  await focusCanvas(page);
  await page.keyboard.press(`${await modKey(page)}+KeyK`);
  const search = page.getByLabel("Search commands and layers");
  await expect(search).toBeVisible();
  await search.fill(layerName);
  await expect(
    page.getByRole("option", { name: new RegExp(escapeRegExp(layerName)) }).first(),
  ).toBeVisible();
  await page.keyboard.press("Enter");
}

export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Turns Preview on (or off) from the keyboard. */
export async function togglePreview(page: Page): Promise<void> {
  await focusCanvas(page);
  await page.keyboard.press("Shift+KeyP");
}

/** Makes sure Preview shows `artboardName`, turning Preview on if needed. */
export async function showPreview(
  page: Page,
  artboardName: string,
): Promise<void> {
  const stage = previewStage(page, artboardName);
  if (!(await stage.isVisible())) await togglePreview(page);
  await expect(stage).toBeVisible();
}

/** The Preview stage of one artboard. */
export function previewStage(page: Page, artboardName: string): Locator {
  return page.getByRole("region", { name: `${artboardName} artboard` });
}

/** The artboard's live rendering inside Preview. */
export function previewFrame(page: Page, artboardName: string): FrameLocator {
  return previewStage(page, artboardName).frameLocator(
    `iframe[title="${artboardName} preview"]`,
  );
}

/** One node as Preview renders it, real component and all. */
export function previewNode(
  page: Page,
  artboardName: string,
  nodeId: string,
): Locator {
  return previewFrame(page, artboardName)
    .locator(`[data-node-id="${nodeId}"]`)
    .first();
}

/** Picks a mode of a collection in Preview's toolbar, such as Color: Dark. */
export async function chooseMode(
  page: Page,
  artboardName: string,
  collection: string,
  mode: string,
): Promise<void> {
  const group = previewStage(page, artboardName).getByRole("group", {
    name: collection,
  });
  const button = group.getByRole("button", { name: mode, exact: true });
  await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
}

/** Picks a preview width preset, 390 or 1440. */
export async function chooseWidth(
  page: Page,
  artboardName: string,
  width: number,
): Promise<void> {
  const button = previewStage(page, artboardName).getByRole("button", {
    name: `${width} px`,
    exact: true,
  });
  await button.click();
  await expect(button).toHaveAttribute("aria-pressed", "true");
}

/** One computed style of an element. */
export function styleOf(locator: Locator, property: string): Promise<string> {
  return locator.evaluate(
    (element, name) => getComputedStyle(element).getPropertyValue(name),
    property,
  );
}

/**
 * Reads a computed style once the element has stopped moving: running
 * transitions and animations in its subtree have finished, and two reads a
 * moment apart agree. A color read mid-transition comes back interpolated.
 */
async function settledStyle(
  locator: Locator,
  read: (element: Element) => string,
): Promise<string> {
  let last: string | undefined;
  for (let attempt = 0; attempt < 20; attempt++) {
    await locator.evaluate(async (element) => {
      const running = element
        .getAnimations({ subtree: true })
        .filter(
          (animation) =>
            animation.effect?.getComputedTiming().iterations !== Infinity,
        )
        .map((animation) => animation.finished.catch(() => undefined));
      await Promise.all(running);
    });
    const value = await locator.evaluate(read);
    if (value === last) return value;
    last = value;
    await locator.page().waitForTimeout(150);
  }
  return last ?? "";
}

/** The element's own paint, or its first painted descendant's. */
export async function paintOf(locator: Locator): Promise<string> {
  return settledStyle(locator, (element) => {
    const clear = (value: string) =>
      value === "rgba(0, 0, 0, 0)" || value === "transparent" || value === "";
    const own = getComputedStyle(element).backgroundColor;
    if (!clear(own)) return own;
    for (const child of element.querySelectorAll("*")) {
      const paint = getComputedStyle(child).backgroundColor;
      if (!clear(paint)) return paint;
    }
    return own;
  });
}

/** The element itself, or the first descendant with rounded corners. */
export async function radiusOf(locator: Locator): Promise<string> {
  return settledStyle(locator, (element) => {
    const own = getComputedStyle(element).borderTopLeftRadius;
    if (own && own !== "0px") return own;
    for (const child of element.querySelectorAll("*")) {
      const radius = getComputedStyle(child).borderTopLeftRadius;
      if (radius && radius !== "0px") return radius;
    }
    return own;
  });
}

/** The inspector's "Last edited by" row for the selection. */
export function lastEditedBy(page: Page, actorId: string): Locator {
  return page.locator(`[data-actor="${actorId}"]`).first();
}

/** A badge for one agent, anywhere in a scope. */
export function actorBadge(scope: Page | Locator, actorId: string): Locator {
  return scope.locator(`button[data-actor-id="${actorId}"]`).first();
}

/**
 * Checks one agent's badge: its two-word name, its client mark, and on
 * hover its client, model and reasoning effort.
 */
export async function expectBadge(
  page: Page,
  badge: Locator,
  who: {
    actorId: string;
    displayName: string;
    clientKind: string;
    model: string;
    reasoningEffort: string;
  },
): Promise<void> {
  await expect(badge).toBeVisible();
  await expect(badge).toContainText(who.displayName);
  await expect(
    badge.locator(`[data-client-kind="${who.clientKind}"]`),
  ).toHaveCount(1);
  await badge.hover();
  const details = page.locator(
    `[role="tooltip"][data-actor-id="${who.actorId}"]`,
  );
  await expect(details).toBeVisible();
  await expect(details).toContainText(who.model);
  await expect(details).toContainText(who.reasoningEffort);
  await page.mouse.move(0, 0);
}

/** The Text field of the inspector, for a selected text layer. */
export function textField(page: Page): Locator {
  return page.getByRole("textbox", { name: "Text", exact: true });
}

/** A field of a component property in the inspector, such as `label`. */
export function propertyField(page: Page, name: string): Locator {
  return page.getByRole("textbox", { name, exact: true }).first();
}

/** Waits until the editor says everything is saved. */
export async function expectSaved(page: Page): Promise<void> {
  await expect(page.getByText("Not saved")).toHaveCount(0);
}
