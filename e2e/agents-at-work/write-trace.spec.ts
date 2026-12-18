// The sync rule, frame by frame: for an agent's write, its cursor starts
// moving on the presence update, before the first frame that shows the
// change, and that frame comes no later than 80 ms after the patch arrived.
// Covered for new layers (they are laid out hidden while the cursor
// travels, then fade in) and for changes to layers already on the canvas.

import { expect, type Page, test } from "@playwright/test";
import { DelightServer } from "../support/server";
import {
  ATOM,
  BILLING_PATH,
  CODEX,
  newId,
  WorkingAgent,
} from "./support/agent";
import {
  cursorSettled,
  readWrite,
  TRACE_SCRIPT,
  type WatchSpec,
  type WriteTrace,
} from "./support/trace";

const BUDGET_MS = 80;

/** Places far apart on Billing, so the cursor always has somewhere to go. */
const SPOTS = [
  { x: 24, y: 640 },
  { x: 260, y: 120 },
  { x: 40, y: 220 },
  { x: 280, y: 760 },
  { x: 160, y: 440 },
];

async function traced(
  page: Page,
  spec: WatchSpec,
  write: () => Promise<unknown>,
): Promise<WriteTrace> {
  const since = await page.evaluate((next) => {
    window.__agentTrace.watch(next);
    return performance.now();
  }, spec);
  await write();
  await page.waitForFunction(
    ({ nodeId, marker }) => {
      const el = document.querySelector(
        `[data-artboard-id] [data-node-id="${nodeId}"]`,
      );
      if (!el) return false;
      if (marker) return (el.textContent ?? "").includes(marker);
      return Number(getComputedStyle(el).opacity) > 0.99;
    },
    spec,
    { timeout: 5_000 },
  );
  await page.waitForTimeout(100);
  const { events, samples } = await page.evaluate(() => ({
    samples: window.__agentTrace.stop(),
    events: window.__agentTrace.events.slice(),
  }));
  const trace = readWrite(events, samples, spec, since);
  if (trace === null) {
    throw new Error(`No presence and patch traced for ${spec.nodeId}.`);
  }
  return trace;
}

test("an agent's cursor leads each write, and the change shows within 80 ms", async ({
  page,
}, info) => {
  const server = await DelightServer.start();
  try {
    const agent = await WorkingAgent.join(server, CODEX);
    const notes = [newId("n"), newId("n")];
    let actorId = "";
    for (const [index, id] of notes.entries()) {
      const spot = SPOTS[index] ?? { x: 24, y: 24 };
      const result = await agent.addText(
        ATOM.billing,
        id,
        `note ${index}`,
        spot,
      );
      actorId = result.actorId ?? actorId;
    }
    expect(actorId, "the write result names the agent").not.toBe("");

    await page.addInitScript(TRACE_SCRIPT);
    await page.goto(server.baseUrl + BILLING_PATH);
    const cursor = page.getByTestId(`presence-cursor-${actorId}`);
    await expect(cursor).toBeVisible();
    const position = () =>
      page.evaluate((id) => window.__agentTrace.cursorOf(id), actorId);

    const traces: { kind: string; trace: WriteTrace }[] = [];

    // New layers: laid out at once, shown when the cursor gets there.
    for (const [index, spot] of SPOTS.entries()) {
      await cursorSettled(position);
      const nodeId = newId("n");
      const trace = await traced(page, { actorId, nodeId }, () =>
        agent.addText(ATOM.billing, nodeId, `added ${index}`, spot),
      );
      traces.push({ kind: "insert", trace });
    }

    // Changes to layers already drawn, alternating so the cursor moves.
    for (let index = 0; index < 6; index += 1) {
      await cursorSettled(position);
      const nodeId = notes[index % notes.length] ?? "";
      const marker = `changed ${index} ${newId("m")}`;
      const trace = await traced(page, { actorId, nodeId, marker }, () =>
        agent.setText(ATOM.billing, nodeId, marker),
      );
      traces.push({ kind: "update", trace });
    }

    const worst = Math.max(
      ...traces.map(({ trace }) => trace.patchToShownMs ?? Infinity),
    );
    console.log(`agent write traces: ${JSON.stringify(traces, null, 2)}`);
    info.annotations.push({
      type: "patch to first frame showing the change",
      description: `worst ${worst.toFixed(1)} ms over ${traces.length} writes`,
    });
    await info.attach("write-traces.json", {
      body: JSON.stringify(traces, null, 2),
      contentType: "application/json",
    });

    for (const { kind, trace } of traces) {
      expect(trace.cursorMovedAt, `${kind}: the cursor moved`).not.toBeNull();
      expect(trace.shownAt, `${kind}: the change showed`).not.toBeNull();
      expect(
        trace.cursorMovedAt ?? Infinity,
        `${kind}: the cursor moves before the change shows`,
      ).toBeLessThan(trace.shownAt ?? 0);
      expect(
        trace.cursorMovedAt ?? 0,
        `${kind}: the cursor starts on the presence update`,
      ).toBeGreaterThanOrEqual(trace.presenceAt - 17);
      expect(
        trace.patchToShownMs ?? Infinity,
        `${kind}: the change shows within ${BUDGET_MS} ms of its patch`,
      ).toBeLessThanOrEqual(BUDGET_MS);
    }
  } finally {
    await server.stop();
  }
});

test("with reduced motion, agents' cursors and new layers fade in place", async ({
  page,
}) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  const server = await DelightServer.start();
  try {
    const agent = await WorkingAgent.join(server, CODEX);
    const first = await agent.addText(ATOM.billing, newId("n"), "start", {
      x: 24,
      y: 640,
    });
    const actorId = first.actorId ?? "";
    await page.addInitScript(TRACE_SCRIPT);
    await page.goto(server.baseUrl + BILLING_PATH);
    const cursor = page.getByTestId(`presence-cursor-${actorId}`);
    await expect(cursor).toHaveAttribute("data-motion", "fade");

    // One write first, untraced, so the page's first-write work is done and
    // the traced one measures the steady path, as in the test above.
    const warmUp = newId("n");
    await agent.addText(ATOM.billing, warmUp, "warm up", { x: 40, y: 220 });
    await expect(
      page.locator(`[data-artboard-id] [data-node-id="${warmUp}"]`),
    ).toBeVisible();
    await page.waitForTimeout(300);

    const nodeId = newId("n");
    const trace = await traced(page, { actorId, nodeId }, () =>
      agent.addText(ATOM.billing, nodeId, "faded in", { x: 260, y: 120 }),
    );
    // Read on every frame while the layer arrived: at most it fades.
    console.log(`reduced motion write trace: ${JSON.stringify(trace)}`);
    expect(trace.moved, "the new layer only fades in").toEqual([]);
    const shownMs = trace.patchToShownMs ?? Infinity;
    expect(shownMs).toBeLessThanOrEqual(BUDGET_MS);
  } finally {
    await server.stop();
  }
});
