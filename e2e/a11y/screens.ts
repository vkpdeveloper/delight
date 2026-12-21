// Every editor screen the accessibility pass checks, and how to reach each
// one. Screens are reached from the keyboard wherever the editor has a key
// for it, so opening them also proves the route exists.

import { expect, type Page } from "@playwright/test";
import {
  ATOM,
  buttonLink,
  editorPath,
  focusCanvas,
  modKey,
  profileLink,
} from "./support";

export type Layout = "full" | "pane" | "phone";

export interface Screen {
  name: string;
  layout: Layout;
  /** The path to open; the Button on Profile selected by default. */
  path?: () => string;
  /** Brings the screen up once the editor has opened. */
  open?: (page: Page) => Promise<void>;
}

const leftTab = (page: Page, name: string) =>
  page
    .getByRole("complementary", { name: "Layers", exact: true })
    .getByRole("tab", { name, exact: true });

const rightTab = (page: Page, name: RegExp) =>
  page
    .getByRole("complementary", { name: "Inspector", exact: true })
    .getByRole("tab", { name });

async function press(page: Page, keys: string): Promise<void> {
  await focusCanvas(page);
  await page.keyboard.press(keys);
}

/** The page row for the seeded Screens page, in the pages list. */
export const screensRow = (page: Page) =>
  page.locator(`button[data-page-id="${ATOM.page}"]`).first();

/**
 * The seeded project has one page, and the last page can't be deleted, so
 * add a second (and leave its name as it is) before asking to delete one.
 */
export async function ensureTwoPages(page: Page): Promise<void> {
  const rows = page.locator("button[data-page-id]");
  if ((await rows.count()) >= 2) return;
  await page.getByRole("button", { name: "Add page" }).click();
  await expect(page.getByRole("textbox", { name: "Page name" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(rows).toHaveCount(2);
}

/** The screens a normal window shows: the islands, tabs, menus and dialogs. */
export const FULL_SCREENS: readonly Screen[] = [
  { name: "editor with a layer selected", layout: "full" },
  {
    name: "editor with nothing selected",
    layout: "full",
    path: profileLink,
  },
  {
    name: "editor at the project, no link target",
    layout: "full",
    path: () => editorPath(ATOM.project),
  },
  {
    name: "Library tab",
    layout: "full",
    open: async (page) => {
      await press(page, "Alt+Digit2");
      await expect(leftTab(page, "Library")).toHaveAttribute(
        "aria-selected",
        "true",
      );
    },
  },
  {
    name: "token editor",
    layout: "full",
    open: async (page) => {
      await press(page, "Alt+Digit2");
      await page.getByRole("button", { name: "Open tokens" }).click();
      await expect(
        page.getByRole("region", { name: "Tokens" }).first(),
      ).toBeVisible();
    },
  },
  {
    name: "Assets tab",
    layout: "full",
    open: async (page) => {
      await press(page, "Alt+Digit3");
      await expect(leftTab(page, "Assets")).toHaveAttribute(
        "aria-selected",
        "true",
      );
    },
  },
  {
    name: "Activity tab",
    layout: "full",
    open: async (page) => {
      await press(page, "Alt+Digit9");
      await expect(rightTab(page, /^Activity/)).toHaveAttribute(
        "aria-selected",
        "true",
      );
    },
  },
  {
    name: "Issues tab",
    layout: "full",
    open: async (page) => {
      await press(page, "Alt+Digit0");
      await expect(rightTab(page, /^Issues/)).toHaveAttribute(
        "aria-selected",
        "true",
      );
    },
  },
  {
    name: "Preview",
    layout: "full",
    open: async (page) => {
      await press(page, "Shift+KeyP");
      await expect(
        page.getByRole("region", { name: "Preview", exact: true }).first(),
      ).toBeVisible();
    },
  },
  {
    name: "presenting",
    layout: "full",
    open: async (page) => {
      await press(page, `${await modKey(page)}+Alt+Enter`);
      await expect(page.getByText(/to stop presenting/)).toBeVisible();
    },
  },
  {
    name: "command menu",
    layout: "full",
    open: async (page) => {
      await press(page, `${await modKey(page)}+KeyK`);
      await expect(page.getByLabel("Search commands and layers")).toBeVisible();
    },
  },
  {
    name: "keyboard shortcuts dialog",
    layout: "full",
    open: async (page) => {
      await press(page, "Shift+Slash");
      await expect(
        page.getByRole("dialog", { name: "Keyboard shortcuts" }),
      ).toBeVisible();
    },
  },
  {
    name: "Delight menu",
    layout: "full",
    open: async (page) => {
      await page.getByRole("button", { name: "Delight menu" }).click();
      await expect(page.getByRole("menu")).toBeVisible();
    },
  },
  {
    name: "zoom menu",
    layout: "full",
    open: async (page) => {
      await page
        .getByRole("button", { name: /^Zoom, / })
        .first()
        .click();
      await expect(page.getByRole("menu")).toBeVisible();
    },
  },
  {
    name: "version history",
    layout: "full",
    open: async (page) => {
      await page
        .getByRole("complementary", { name: "Inspector", exact: true })
        .getByRole("button", { name: "Version history" })
        .click();
      await expect(
        page.getByRole("dialog", { name: /Version history/ }),
      ).toBeVisible();
    },
  },
  {
    name: "page actions menu",
    layout: "full",
    open: async (page) => {
      await screensRow(page).focus();
      await page.keyboard.press("Shift+F10");
      await expect(page.getByLabel("Page actions")).toBeVisible();
    },
  },
  {
    name: "delete page dialog",
    layout: "full",
    open: async (page) => {
      await ensureTwoPages(page);
      await screensRow(page).focus();
      await page.keyboard.press("Delete");
      await expect(page.getByRole("alertdialog")).toBeVisible();
    },
  },
];

/** A 480px agent browser pane: both panels are drawers. */
export const PANE_SCREENS: readonly Screen[] = [
  { name: "agent pane", layout: "pane" },
  {
    name: "agent pane with the layers drawer open",
    layout: "pane",
    open: async (page) => {
      await press(page, "Alt+Digit1");
      await expect(
        page.getByRole("complementary", { name: "Layers", exact: true }),
      ).not.toHaveAttribute("inert", "");
    },
  },
  {
    name: "agent pane with the inspector drawer open",
    layout: "pane",
    open: async (page) => {
      await press(page, "Alt+Digit8");
      await expect(
        page.getByRole("complementary", { name: "Inspector", exact: true }),
      ).not.toHaveAttribute("inert", "");
    },
  },
];

/** A 390px phone: the panels share one bottom sheet. */
export const PHONE_SCREENS: readonly Screen[] = [
  { name: "phone", layout: "phone" },
  {
    name: "phone with the panel sheet expanded",
    layout: "phone",
    open: async (page) => {
      await page.getByRole("button", { name: "Show panel" }).click();
      await expect(
        page.getByRole("button", { name: /Expand panel|Collapse panel/ }),
      ).toHaveAttribute("aria-expanded", "true");
    },
  },
];

export const VIEWPORTS = {
  full: { viewport: { width: 1440, height: 900 } },
  pane: { viewport: { width: 480, height: 800 } },
  phone: {
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 3,
    isMobile: true,
    hasTouch: true,
  },
} as const;

export { buttonLink };
