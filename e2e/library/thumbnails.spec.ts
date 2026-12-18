// The components panel draws every starter component as a live thumbnail,
// with the same renderer Preview uses, in the editor's theme. Each row shows
// a picture with something in it and the component's whole name; a Card's
// border and a Button's fill prove Tailwind and the project's tokens reached
// the picture.

import { expect, type Page, test } from "@playwright/test";
import {
  focusCanvas,
  openEditor,
  THEME_NAMES,
  THEMES,
  type Theme,
} from "../a11y/support";
import { DelightServer } from "../support/server";

let server: DelightServer;

test.beforeAll(async () => {
  server = await DelightServer.start();
});

test.afterAll(async () => {
  await server.stop();
});

test.beforeEach(async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
});

async function openLibrary(page: Page): Promise<void> {
  await focusCanvas(page);
  await page.keyboard.press("Alt+Digit2");
  await expect(
    page.getByRole("list", { name: "Component list" }),
  ).toBeVisible();
}

interface RowReport {
  name: string;
  /** The thumbnail's shadow root holds the drawn component. */
  drawn: boolean;
  /** The drawn component's size after scaling, in CSS pixels. */
  width: number;
  height: number;
  /** The picture's box in the panel. */
  boxWidth: number;
  boxHeight: number;
  /** The name is wider than its box, so part of it is hidden. */
  clipped: boolean;
}

function rowReports(page: Page): Promise<RowReport[]> {
  return page.evaluate(() =>
    [...document.querySelectorAll("[data-component-id]")].map((row) => {
      const nameElement = row.querySelector<HTMLElement>(
        "[data-component-name]",
      );
      const host = row.querySelector("[data-component-thumbnail]");
      const stage = host?.shadowRoot?.querySelector("[data-thumbnail-stage]");
      const rect = stage?.getBoundingClientRect();
      const box = host?.getBoundingClientRect();
      return {
        name: nameElement?.textContent ?? "",
        drawn: (stage?.childElementCount ?? 0) > 0,
        width: rect?.width ?? 0,
        height: rect?.height ?? 0,
        boxWidth: box?.width ?? 0,
        boxHeight: box?.height ?? 0,
        clipped: nameElement
          ? nameElement.scrollWidth > nameElement.clientWidth + 1
          : true,
      };
    }),
  );
}

/** A computed style inside the named component's thumbnail. */
function thumbnailStyle(
  page: Page,
  name: string,
  selector: string,
  property: string,
): Promise<string> {
  return page.evaluate(
    ([name, selector, property]) => {
      const row = [...document.querySelectorAll("[data-component-id]")].find(
        (item) =>
          item.querySelector("[data-component-name]")?.textContent === name,
      );
      const root = row?.querySelector("[data-component-thumbnail]")?.shadowRoot;
      const element = root?.querySelector(selector);
      return element
        ? getComputedStyle(element).getPropertyValue(property)
        : "";
    },
    [name, selector, property] as const,
  );
}

/** Red, green, blue and alpha of a CSS color, as the browser paints it. */
function painted(page: Page, color: string): Promise<number[]> {
  return page.evaluate((value) => {
    if (!value) return [0, 0, 0, 0];
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const context = canvas.getContext("2d");
    if (!context) return [0, 0, 0, 0];
    context.fillStyle = value;
    context.fillRect(0, 0, 1, 1);
    return [...context.getImageData(0, 0, 1, 1).data];
  }, color);
}

function luminance([red = 0, green = 0, blue = 0]: number[]): number {
  return (0.2126 * red + 0.7152 * green + 0.0722 * blue) / 255;
}

for (const theme of THEMES) {
  test(`every starter component draws a thumbnail in ${THEME_NAMES[theme]}`, async ({
    page,
  }) => {
    await openEditor(page, server, { theme });
    await openLibrary(page);

    // Thumbnails draw as their rows come near view.
    const rows = page.locator("[data-component-id]");
    const count = await rows.count();
    expect(count).toBeGreaterThanOrEqual(17);
    for (let index = 0; index < count; index += 1) {
      await rows.nth(index).scrollIntoViewIfNeeded();
    }

    await expect
      .poll(
        async () =>
          (await rowReports(page))
            .filter((row) => !row.drawn || row.width < 1 || row.height < 1)
            .map((row) => row.name),
        { message: "components without a drawn thumbnail" },
      )
      .toEqual([]);

    const reports = await rowReports(page);
    for (const row of reports) {
      expect(row.boxWidth, `${row.name} thumbnail width`).toBeGreaterThan(40);
      expect(row.boxHeight, `${row.name} thumbnail height`).toBeGreaterThan(30);
      // A picture never spills out of its box.
      expect(row.width, `${row.name} drawn width`).toBeLessThanOrEqual(
        row.boxWidth + 1,
      );
    }
    expect(
      reports.filter((row) => row.clipped).map((row) => row.name),
      "names cut off",
    ).toEqual([]);
    expect(reports.map((row) => row.name)).toContain(
      "DropdownMenuCheckboxItem",
    );

    await expectStyled(page, theme);
  });
}

async function expectStyled(page: Page, theme: Theme): Promise<void> {
  // The project's background, in the editor's theme.
  const background = await painted(
    page,
    await thumbnailStyle(
      page,
      "Button",
      "[data-thumbnail-root]",
      "background-color",
    ),
  );
  if (theme === "dark") expect(luminance(background)).toBeLessThan(0.5);
  else expect(luminance(background)).toBeGreaterThan(0.5);

  // Tailwind reached the picture: the Button is filled, and the Card has its
  // border, which needs Tailwind's border-style default inside the shadow
  // root.
  await expect
    .poll(
      async () =>
        (
          await painted(
            page,
            await thumbnailStyle(
              page,
              "Button",
              "[data-node-id]",
              "background-color",
            ),
          )
        )[3],
      { message: "the Button thumbnail's fill" },
    )
    .toBeGreaterThan(0);
  expect(
    await thumbnailStyle(page, "Card", "[data-node-id]", "border-top-style"),
  ).toBe("solid");
}
