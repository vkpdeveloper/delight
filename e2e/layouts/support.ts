// Helpers for the layout specs: the seeded Atom project's fixed ids, and
// checks on what the person can see at a narrow width.

import { expect, type Locator, type Page } from "@playwright/test";
import { canvasNode, editorPath } from "../support/editor";

/** Ids the seed step gives the Atom project (crates/runtime/src/seed.rs). */
export const ATOM = {
  project: "prj_atom0000001",
  page: "pg_screens0001",
  profile: "ab_profile0001",
  /** The "Upgrade plan" Button instance on Profile. */
  button: "n_profilebtn01",
} as const;

/** The editor at the Profile artboard with the Button instance selected. */
export function buttonLink(): string {
  return editorPath(ATOM.project, {
    pageId: ATOM.page,
    artboardId: ATOM.profile,
    nodeIds: [ATOM.button],
  });
}

export function selected(page: Page): Locator {
  return canvasNode(page, ATOM.button);
}

/**
 * The modifier the shell reads for its shortcuts. It goes by the browser's
 * user agent, not the machine, so ask the page.
 */
export async function modKey(page: Page): Promise<"Meta" | "Control"> {
  const mac = await page.evaluate(() =>
    /Mac|iPhone|iPad|iPod/.test(navigator.userAgent),
  );
  return mac ? "Meta" : "Control";
}

/**
 * Nothing scrolls sideways: not the page, and not the shell. Closed drawers
 * wait past the window's edge, so the shell's content is wider than the
 * window; it is clipped, so it must never have scrolled to show them.
 */
export async function expectNoSidewaysScroll(page: Page): Promise<void> {
  const state = await page.evaluate(() => {
    const shell = document.querySelector<HTMLElement>("[data-layout]");
    return {
      inner: window.innerWidth,
      document: document.documentElement.scrollWidth,
      body: document.body.scrollWidth,
      pageScroll: window.scrollX,
      shellScroll: shell?.scrollLeft ?? 0,
      shellOverflow: shell ? getComputedStyle(shell).overflowX : "",
      // What pokes past the right edge outside the clipped shell, if anything.
      wide: Array.from(document.body.querySelectorAll<HTMLElement>("*"))
        .filter((element) => !shell?.contains(element))
        .filter(
          (element) =>
            element.getBoundingClientRect().right > window.innerWidth + 0.5,
        )
        .slice(0, 5)
        .map(
          (element) =>
            `${element.tagName.toLowerCase()}.${element.className} "${(element.textContent ?? "").slice(0, 40)}"`,
        ),
    };
  });
  expect(
    state.document,
    `page scroll width (past the edge: ${state.wide.join("; ") || "none"})`,
  ).toBeLessThanOrEqual(state.inner);
  expect(state.body, "body scroll width").toBeLessThanOrEqual(state.inner);
  expect(state.pageScroll, "page scrolled sideways").toBe(0);
  expect(state.shellScroll, "shell scrolled sideways").toBe(0);
  expect(state.shellOverflow, "shell clips its overflow").toBe("clip");
}

/** Every control in the top bar sits inside the window. */
export async function expectBarInWindow(page: Page): Promise<void> {
  const outside = await page.evaluate(() => {
    const width = window.innerWidth;
    const bar = document.querySelector("[data-pane-bar]");
    if (!bar) return ["no top bar"];
    const out: string[] = [];
    for (const control of bar.querySelectorAll<HTMLElement>(
      "button, [role=button]",
    )) {
      const box = control.getBoundingClientRect();
      if (box.width === 0) continue;
      if (box.left < 0 || box.right > width + 0.5) {
        out.push(
          control.getAttribute("aria-label") ?? control.textContent ?? "",
        );
      }
    }
    return out;
  });
  expect(outside, "top bar controls outside the window").toEqual([]);
}

/**
 * The share of the selected layer the person can see: inside the window,
 * below the top bar and clear of every element in `covers`.
 */
export async function shownShare(
  page: Page,
  target: Locator,
  covers: Locator[],
): Promise<number> {
  const box = await target.boundingBox();
  if (!box || box.width <= 0 || box.height <= 0) return 0;
  const size = page.viewportSize();
  if (!size) return 0;
  const bar = await page.locator("[data-pane-bar]").boundingBox();
  let left = 0;
  let right = size.width;
  const top = bar ? bar.y + bar.height : 0;
  let bottom = size.height;
  for (const cover of covers) {
    if (!(await cover.isVisible())) continue;
    const c = await cover.boundingBox();
    if (!c) continue;
    // A cover from an edge shrinks the free area from that edge.
    if (c.width < size.width * 0.9) {
      if (c.x + c.width / 2 > size.width / 2) right = Math.min(right, c.x);
      else left = Math.max(left, c.x + c.width);
    } else {
      bottom = Math.min(bottom, c.y);
    }
  }
  const width = Math.min(box.x + box.width, right) - Math.max(box.x, left);
  const height = Math.min(box.y + box.height, bottom) - Math.max(box.y, top);
  if (width <= 0 || height <= 0) return 0;
  return (width * height) / (box.width * box.height);
}

/** Waits until at least `share` of the selected layer is in sight. */
export async function expectInSight(
  page: Page,
  covers: Locator[] = [],
  share = 0.5,
): Promise<void> {
  await expect
    .poll(() => shownShare(page, selected(page), covers), {
      message: "selected layer in sight",
    })
    .toBeGreaterThanOrEqual(share);
}

/** The inspector's variant control for the selected Button. */
export function variantField(scope: Page | Locator): Locator {
  return scope.getByRole("combobox", { name: "Variant" });
}

/** Reads the Button's variant back from the runtime through MCP. */
export function variantOf(nodes: unknown[]): string | undefined {
  for (const node of nodes) {
    const record = node as {
      id?: string;
      instance?: { variants?: Record<string, unknown> };
      variants?: Record<string, unknown>;
    };
    if (record.id !== ATOM.button) continue;
    const variant =
      record.instance?.variants?.variant ?? record.variants?.variant;
    if (typeof variant === "string") return variant;
    const text = JSON.stringify(node);
    const match = /"variant"\s*:\s*"([^"]+)"/.exec(text);
    return match?.[1];
  }
  return undefined;
}
