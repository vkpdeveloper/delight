// Focus rings show on the control that has keyboard focus and nowhere else:
// never round the whole window, never on the page, the app or the canvas
// after a click, and never on a clicked control just because a shortcut key
// followed. Tab still shows the ring on every stop, the canvas included,
// and text fields keep theirs.

import { expect, type Locator, type Page, test } from "@playwright/test";
import { DelightServer } from "../support/server";
import {
  focused,
  focusIsVisible,
  openEditor,
  profileLink,
  THEME_NAMES,
  THEMES,
  tabTo,
} from "./support";

let server: DelightServer;

test.beforeAll(async () => {
  server = await DelightServer.start();
});

test.afterAll(async () => {
  await server.stop();
});

const canvasOf = (page: Page) => page.locator(".dl-canvas");

/**
 * Outlines and box shadows on the focused element and the elements around
 * it that cover most of the window, plus the page, body and app root
 * whatever has focus. Any of them would read as a ring round the window.
 */
async function windowSizedRings(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const out: string[] = [];
    const big = (el: Element) => {
      const r = el.getBoundingClientRect();
      return (
        r.width >= window.innerWidth * 0.8 &&
        r.height >= window.innerHeight * 0.8
      );
    };
    const name = (el: Element) =>
      el.id
        ? `#${el.id}`
        : `${el.tagName.toLowerCase()}${
            typeof el.className === "string" && el.className
              ? `.${el.className.trim().split(/\s+/)[0]}`
              : ""
          }`;
    const seen = new Set<Element>();
    const check = (el: Element | null) => {
      if (!el || seen.has(el)) return;
      seen.add(el);
      const s = getComputedStyle(el);
      const outline =
        s.outlineStyle !== "none" && Number.parseFloat(s.outlineWidth) > 0;
      const shadow = s.boxShadow !== "none";
      if (outline || shadow)
        out.push(
          `${name(el)}: outline ${s.outlineStyle} ${s.outlineWidth}, box-shadow ${s.boxShadow}`,
        );
    };
    check(document.documentElement);
    check(document.body);
    check(document.getElementById("root"));
    check(document.getElementById("canvas"));
    for (
      let el: Element | null = document.activeElement;
      el;
      el = el.parentElement
    ) {
      if (big(el)) check(el);
    }
    return out;
  });
}

/** The ring an element draws: its outline and box shadow. */
async function ringOf(target: Locator): Promise<string> {
  return target.evaluate((el) => {
    const s = getComputedStyle(el);
    return `outline ${s.outlineStyle} ${s.outlineWidth} ${s.outlineColor}; box-shadow ${s.boxShadow}`;
  });
}

for (const theme of THEMES) {
  test(`clicking the canvas and pressing keys draws no ring round the window in ${THEME_NAMES[theme]}`, async ({
    page,
  }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    await openEditor(page, server, { theme, path: profileLink() });
    const canvas = canvasOf(page);
    const box = await canvas.boundingBox();
    if (!box) throw new Error("the canvas has no box");

    // A click on the canvas, clear of the islands and the dock, gives it
    // focus the way people start working.
    await page.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.75);
    await expect(canvas).toBeFocused();
    expect(await windowSizedRings(page), "after a click").toEqual([]);

    // Shortcut keys and arrow nudges are where browsers turn the ring on.
    for (const key of ["v", "ArrowRight", "ArrowLeft", "Escape"]) {
      await page.keyboard.press(key);
      expect(await windowSizedRings(page), `after ${key}`).toEqual([]);
    }
    await expect(canvas).toHaveCSS("box-shadow", "none");
  });
}

test("Tab onto the canvas shows its ring, and a click takes it away", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openEditor(page, server, { path: profileLink() });
  const canvas = canvasOf(page);
  await page.mouse.move(1, 1);
  await tabTo(page, canvas);
  await expect(canvas).toHaveAttribute("data-keyboard-focus", "");
  await expect(canvas).not.toHaveCSS("box-shadow", "none");
  expect(
    await focusIsVisible(page, await focused(page)),
    "keyboard focus on the canvas is visible (WCAG 2.4.7)",
  ).toBe(true);

  const box = await canvas.boundingBox();
  if (!box) throw new Error("the canvas has no box");
  await page.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.75);
  await expect(canvas).toBeFocused();
  await expect(canvas).not.toHaveAttribute("data-keyboard-focus");
  await expect(canvas).toHaveCSS("box-shadow", "none");
});

test("a clicked tool shows no ring when a shortcut key follows, and Tab brings rings back", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openEditor(page, server, { path: profileLink() });
  const tools = page.locator('[aria-label="Tools"]');
  const pan = tools.getByRole("button", { name: "Pan", exact: true });

  await pan.click();
  await page.mouse.move(1, 1);
  await expect(pan).toBeFocused();
  await page.keyboard.press("h");
  await page.keyboard.press("v");
  await expect(page.locator("html")).toHaveAttribute(
    "data-focus-source",
    "pointer",
  );
  const withFocus = await ringOf(pan);
  await pan.evaluate((el) => (el as HTMLElement).blur());
  const resting = await ringOf(pan);
  expect(withFocus, "the clicked tool draws no focus ring").toBe(resting);

  // Moving along the tools with the keyboard shows the ring again.
  await pan.focus();
  await page.keyboard.press("ArrowRight");
  await expect(page.locator("html")).toHaveAttribute(
    "data-focus-source",
    "keyboard",
  );
  expect(
    await focusIsVisible(page, await focused(page)),
    "the tool reached with an arrow key shows its ring",
  ).toBe(true);
});

test("a clicked text field keeps its ring", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openEditor(page, server, { path: profileLink() });
  // The layer search folds into the Layers header until it's opened.
  await page.getByRole("button", { name: "Find layers" }).click();
  const search = page.getByRole("searchbox", { name: "Find layers" });
  await search.click();
  await page.mouse.move(1, 1);
  await expect(search).toBeFocused();
  expect(
    await focusIsVisible(page, await focused(page)),
    "the layer search shows where typing goes",
  ).toBe(true);
});
