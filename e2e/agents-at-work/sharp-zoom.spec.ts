// Text is sharp soon after zooming in: once the canvas has redrawn at the
// new zoom (it marks its root with `data-sharp-zoom`), a text layer's edges
// are as crisp as the same words drawn by the browser at that size.

import { expect, type Page, test } from "@playwright/test";
import { DelightServer } from "../support/server";
import {
  ATOM,
  BILLING_PATH,
  CODEX,
  newId,
  WorkingAgent,
} from "./support/agent";

/** How long the canvas may take to redraw sharp after the last zoom step. */
const SETTLE_BUDGET_MS = 1_000;
/** The share of the browser's own edge crispness the canvas must reach. */
const SHARP_SHARE = 0.75;

interface Edges {
  /** The 90th percentile step in brightness across an edge, 0 to 1. */
  crispness: number;
  edges: number;
}

/**
 * How crisp the edges in a screenshot are: the 90th percentile of the
 * brightness step between neighbouring pixels, over the picture's contrast.
 * Text drawn at its size steps from ink to background in a pixel or two; a
 * smaller picture scaled up spreads the same step over several pixels.
 */
function measureEdges(page: Page, png: Buffer): Promise<Edges> {
  return page.evaluate(async (base64) => {
    const image = new Image();
    image.src = `data:image/png;base64,${base64}`;
    await image.decode();
    const canvas = document.createElement("canvas");
    canvas.width = image.width;
    canvas.height = image.height;
    const context = canvas.getContext("2d");
    if (!context) return { crispness: 0, edges: 0 };
    context.drawImage(image, 0, 0);
    const { data, width, height } = context.getImageData(
      0,
      0,
      canvas.width,
      canvas.height,
    );
    const light = (x: number, y: number) => {
      const i = (y * width + x) * 4;
      return (
        0.2126 * (data[i] ?? 0) +
        0.7152 * (data[i + 1] ?? 0) +
        0.0722 * (data[i + 2] ?? 0)
      );
    };
    let low = 255;
    let high = 0;
    const steps: number[] = [];
    for (let y = 0; y < height - 1; y += 1) {
      for (let x = 0; x < width - 1; x += 1) {
        const here = light(x, y);
        low = Math.min(low, here);
        high = Math.max(high, here);
        const step = Math.max(
          Math.abs(light(x + 1, y) - here),
          Math.abs(light(x, y + 1) - here),
        );
        if (step > 12) steps.push(step);
      }
    }
    const contrast = high - low;
    if (steps.length === 0 || contrast <= 0) return { crispness: 0, edges: 0 };
    steps.sort((a, b) => a - b);
    const p90 = steps[Math.floor(steps.length * 0.9)] ?? 0;
    return { crispness: p90 / contrast, edges: steps.length };
  }, png.toString("base64"));
}

test("text is sharp right after zooming in", async ({ page }, info) => {
  const server = await DelightServer.start();
  try {
    const agent = await WorkingAgent.join(server, CODEX);
    const nodeId = newId("n");
    await agent.addText(ATOM.billing, nodeId, "Sharp words", {
      x: 40,
      y: 320,
      fontSize: 14,
    });
    await page.goto(server.baseUrl + BILLING_PATH);
    const layer = page.locator(`[data-artboard-id] [data-node-id="${nodeId}"]`);
    await expect(layer).toHaveText("Sharp words");
    const root = page.locator(".dl-canvas");

    // Zoom in on the text with the keyboard, the pointer resting on it.
    const start = await layer.boundingBox();
    const area = await root.boundingBox();
    if (start === null || area === null) {
      throw new Error("The text is not on screen.");
    }
    // Focus the canvas without selecting anything.
    await root.focus();
    await page.mouse.move(
      start.x + start.width / 2,
      start.y + start.height / 2,
    );
    const sharpAt = async () => {
      const value = await root.getAttribute("data-sharp-zoom");
      return value === null ? null : Number(value);
    };
    await expect.poll(sharpAt).not.toBeNull();
    let zoom = (await sharpAt()) ?? 1;
    let settleMs = 0;
    for (let step = 0; step < 10 && zoom < 4; step += 1) {
      const before = zoom;
      const pressedAt = Date.now();
      await page.keyboard.press("+");
      // Sharp again, at the new zoom.
      await expect
        .poll(
          async () => {
            const now = await sharpAt();
            return now !== null && now !== before;
          },
          { timeout: 5_000, intervals: [16] },
        )
        .toBe(true);
      settleMs = Date.now() - pressedAt;
      zoom = (await sharpAt()) ?? before;
    }
    expect(zoom, "zoomed in to at least 400%").toBeGreaterThanOrEqual(4);

    // Move the pointer off the text so no hover outline is drawn over it.
    await page.mouse.move(area.x + area.width / 2, area.y + 4);
    await page.waitForTimeout(100);
    const zoomed = await layer.screenshot();
    // The same words, drawn by the browser itself at the zoomed size.
    await page.evaluate(
      ({ id, scale }) => {
        const source = document.querySelector(
          `[data-artboard-id] [data-node-id="${id}"]`,
        );
        if (!source) return;
        const style = getComputedStyle(source);
        const reference = document.createElement("div");
        reference.id = "sharp-reference";
        reference.textContent = source.textContent;
        Object.assign(reference.style, {
          position: "fixed",
          left: "0px",
          top: "0px",
          zIndex: "2147483647",
          whiteSpace: "pre",
          padding: "4px",
          background: "#ffffff",
          color: style.color,
          fontFamily: style.fontFamily,
          fontWeight: style.fontWeight,
          fontStyle: style.fontStyle,
          fontSize: `${Number.parseFloat(style.fontSize) * scale}px`,
          letterSpacing:
            style.letterSpacing === "normal"
              ? "normal"
              : `${Number.parseFloat(style.letterSpacing) * scale}px`,
        });
        document.body.appendChild(reference);
      },
      { id: nodeId, scale: zoom },
    );
    const drawn = await page.locator("#sharp-reference").screenshot();

    const canvasEdges = await measureEdges(page, zoomed);
    const referenceEdges = await measureEdges(page, drawn);
    const share = canvasEdges.crispness / referenceEdges.crispness;
    const summary = { zoom, settleMs, canvasEdges, referenceEdges, share };
    console.log(`sharp text: ${JSON.stringify(summary, null, 2)}`);
    info.annotations.push({
      type: "sharp text",
      description: `${(share * 100).toFixed(0)}% of the browser's own edge crispness at ${zoom * 100}%, sharp ${settleMs} ms after the last zoom step`,
    });
    await info.attach("zoomed-text.png", {
      body: zoomed,
      contentType: "image/png",
    });
    await info.attach("reference-text.png", {
      body: drawn,
      contentType: "image/png",
    });

    expect(canvasEdges.edges, "the text has edges").toBeGreaterThan(50);
    expect(share, "as crisp as the browser draws it").toBeGreaterThanOrEqual(
      SHARP_SHARE,
    );
    expect(settleMs).toBeLessThan(SETTLE_BUDGET_MS);
  } finally {
    await server.stop();
  }
});
