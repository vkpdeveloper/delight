// Floating details stay readable wherever they open. The card that names an
// agent's client, model and reasoning effort used to render inside the row
// that opened it: the Layers panel cut it off at its edge, and the rows
// under it painted over it, so it looked see-through. It now opens on a
// solid popover surface above everything else and stays inside the window,
// in both editor themes.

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
  literal,
  openEditor,
  ProfileWriter,
  profileLink,
  settle,
  THEME_NAMES,
  THEMES,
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

/** What a floating card looks like on screen, read in the page. */
interface CardReading {
  box: { left: number; top: number; right: number; bottom: number };
  window: { width: number; height: number };
  /** Inside a panel, where the panel's edge could cut it off. */
  inPanel: boolean;
  background: { r: number; g: number; b: number; a: number };
  opacity: number;
  backdropFilter: string;
  /** Points inside the card where something else is drawn on top. */
  covered: string[];
  /** Text in the card below 4.5:1 against its background. */
  lowContrast: string[];
}

async function readCard(card: Locator): Promise<CardReading> {
  return card.evaluate((element) => {
    const canvas = document.createElement("canvas");
    canvas.width = 1;
    canvas.height = 1;
    const paint = canvas.getContext("2d", { willReadFrequently: true });
    if (paint === null) throw new Error("No 2D canvas to read colors with.");
    // Any CSS color, as the browser paints it, in 0-255 channels.
    const rgba = (color: string) => {
      paint.clearRect(0, 0, 1, 1);
      paint.fillStyle = "#000";
      paint.fillStyle = color;
      paint.fillRect(0, 0, 1, 1);
      const [r, g, b, a] = paint.getImageData(0, 0, 1, 1).data;
      return { r, g, b, a: a / 255 };
    };
    const luminance = ({ r, g, b }: { r: number; g: number; b: number }) => {
      const channel = (value: number) => {
        const s = value / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      };
      return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
    };

    const style = getComputedStyle(element);
    const background = rgba(style.backgroundColor);
    let opacity = 1;
    for (let at: Element | null = element; at; at = at.parentElement) {
      opacity *= Number(getComputedStyle(at).opacity);
    }

    const lowContrast: string[] = [];
    const back = luminance(background);
    for (const text of element.querySelectorAll<HTMLElement>("p, dt, dd")) {
      const front = luminance(rgba(getComputedStyle(text).color));
      const ratio =
        (Math.max(front, back) + 0.05) / (Math.min(front, back) + 0.05);
      if (ratio < 4.5) {
        lowContrast.push(`"${text.textContent}" at ${ratio.toFixed(2)}:1`);
      }
    }

    // The card ignores the pointer, so take it in for a moment to ask the
    // browser what is drawn on top at points across it (clear of the
    // rounded corners).
    const rect = element.getBoundingClientRect();
    const covered: string[] = [];
    const card = element as HTMLElement;
    const before = card.style.pointerEvents;
    card.style.pointerEvents = "auto";
    const inset = 12;
    for (let i = 0; i <= 4; i++) {
      for (let j = 0; j <= 2; j++) {
        const x = rect.left + inset + ((rect.width - 2 * inset) * i) / 4;
        const y = rect.top + inset + ((rect.height - 2 * inset) * j) / 2;
        const hit = document.elementFromPoint(x, y);
        if (hit === null || !element.contains(hit)) {
          const what =
            hit === null
              ? "nothing (off screen)"
              : `${hit.tagName.toLowerCase()} "${(hit.textContent ?? "").trim().slice(0, 30)}"`;
          covered.push(`${Math.round(x)},${Math.round(y)}: ${what}`);
        }
      }
    }
    card.style.pointerEvents = before;

    return {
      box: {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
      },
      window: { width: window.innerWidth, height: window.innerHeight },
      inPanel: element.closest("aside") !== null,
      background,
      opacity,
      backdropFilter: style.backdropFilter,
      covered,
      lowContrast,
    };
  });
}

async function expectSolidAndOnScreen(
  card: Locator,
  where: string,
): Promise<void> {
  const reading = await readCard(card);
  expect(reading.inPanel, `${where}: the card opens above the panel`).toBe(
    false,
  );
  expect(
    reading.box.left,
    `${where}: left edge in the window`,
  ).toBeGreaterThanOrEqual(0);
  expect(
    reading.box.top,
    `${where}: top edge in the window`,
  ).toBeGreaterThanOrEqual(0);
  expect(
    reading.box.right,
    `${where}: right edge in the window`,
  ).toBeLessThanOrEqual(reading.window.width);
  expect(
    reading.box.bottom,
    `${where}: bottom edge in the window`,
  ).toBeLessThanOrEqual(reading.window.height);
  expect(reading.background.a, `${where}: an opaque background`).toBe(1);
  expect(reading.opacity, `${where}: fully opaque once open`).toBe(1);
  expect(
    ["none", ""].includes(reading.backdropFilter),
    `${where}: no backdrop blur`,
  ).toBe(true);
  expect(reading.covered, `${where}: nothing drawn over the card`).toEqual([]);
  expect(reading.lowContrast, `${where}: text contrast at AA`).toEqual([]);
}

/** Both agents add a text layer to Profile; returns Amber's. */
async function bothWrite(page: Page): Promise<string> {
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
  return amberNode;
}

for (const theme of THEMES) {
  test(`the agent details in Layers are solid and fully on screen in ${THEME_NAMES[theme]}`, async ({
    page,
  }) => {
    await openEditor(page, server, { path: profileLink(), theme });
    const amberNode = await bothWrite(page);
    // Select Amber's layer so the tree opens to it; Cobalt's sits under it.
    await page.goto(
      `${server.baseUrl}${editorPath(ATOM.project, {
        pageId: ATOM.page,
        artboardId: ATOM.profile,
        nodeIds: [amberNode],
      })}`,
    );
    const layers = page.getByRole("complementary", {
      name: "Layers",
      exact: true,
    });
    const row = layers.locator(
      `[role="treeitem"][data-layer-id="${amberNode}"]`,
    );
    await expect(row, "Amber's layer in Layers").toBeVisible();
    // A row shows who last edited it while it is hovered.
    await row.hover();
    const badge = row.locator(`button[data-actor-id="${amber.actorId}"]`);
    await expect(badge, "Last edited by Amber Falcon").toBeVisible();
    // The badge shows only Amber's initials in the row, so the layer's own
    // name keeps room to be read beside it.
    const name = row.locator("[data-layer-name]");
    const nameBox = await name.boundingBox();
    const badgeBox = await badge.boundingBox();
    expect(
      nameBox?.width ?? 0,
      "the layer's name keeps room beside the badge",
    ).toBeGreaterThanOrEqual(40);
    expect(
      badgeBox?.width ?? Number.POSITIVE_INFINITY,
      "the badge in a row shows initials only",
    ).toBeLessThanOrEqual(28);
    await expect(badge).toHaveAccessibleName(new RegExp(literal(AMBER.name)));
    await badge.hover();

    const card = page.locator(
      `[role="tooltip"][data-actor-id="${amber.actorId}"]`,
    );
    await expect(card).toBeVisible();
    await expect(card).toContainText(AMBER.model);
    await expect(card).toContainText(AMBER.reasoningEffort);
    await expect(badge).toHaveAccessibleDescription(
      new RegExp(literal(AMBER.model)),
    );
    await settle(page);
    await expectSolidAndOnScreen(card, `Layers, ${THEME_NAMES[theme]}`);
  });

  test(`the agent details in Here now are solid and fully on screen in ${THEME_NAMES[theme]}`, async ({
    page,
  }) => {
    await openEditor(page, server, { path: profileLink(), theme });
    await bothWrite(page);
    const badge = page
      .getByRole("list", { name: "Here now" })
      .locator(`button[data-actor-id="${cobalt.actorId}"]`);
    await expect(badge, "Cobalt Heron in Here now").toBeVisible();
    await badge.hover();

    const card = page.locator(
      `[role="tooltip"][data-actor-id="${cobalt.actorId}"]`,
    );
    await expect(card).toBeVisible();
    await expect(card).toContainText(COBALT.model);
    await settle(page);
    await expectSolidAndOnScreen(card, `Here now, ${THEME_NAMES[theme]}`);
  });
}
