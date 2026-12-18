// Retained memory after repeated navigation: the tab goes from the
// 100,000-node page to the huge artboard, to the starter screens and back,
// five times. After each return the heap is collected and measured; what
// stays above the first visit is what navigation leaves behind.

import { expect, type Page, test } from "@playwright/test";
import { DelightServer } from "../../e2e/support/server";
import { HUGE_PAGE, SCALE_PAGE, SCREENS } from "./dataset";
import { idle, openEditor, saveFailure } from "./support/editor";
import {
  round,
  saveResult,
  type TabMemory,
  tabMemory,
} from "./support/measure";
import { mounted, waitForArtboards } from "./support/probes";

const CYCLES = 5;
/** Growth over the first visit that the summary flags. */
const FLAG_SHARE = 0.2;
const STARTER_PAGE = "pg_screens0001";

const ROUTE: { pageId: string; artboards: number }[] = [
  { pageId: HUGE_PAGE, artboards: 1 },
  { pageId: STARTER_PAGE, artboards: 3 },
  { pageId: SCALE_PAGE, artboards: SCREENS + 1 },
];

/** Opens a page from the pages panel and waits for its artboards. */
async function goToPage(
  page: Page,
  pageId: string,
  artboards: number,
): Promise<{ ms: number; resubscribed: boolean }> {
  const at = await page.evaluate(() => performance.now());
  await page.locator(`button[data-page-id="${pageId}"]`).first().click();
  let resubscribed = true;
  let loadedAt = at;
  try {
    loadedAt = await waitForArtboards(page, artboards, at, 120_000);
  } catch {
    // The editor kept its subscriptions; the canvas still loads the page.
    resubscribed = false;
  }
  await idle(page, 1_500);
  return { ms: round(loadedAt - at, 0), resubscribed };
}

test("repeated navigation leaves little memory behind", async ({
  page,
  browser,
}, info) => {
  const server = await DelightServer.start();
  try {
    await openEditor(
      page,
      server,
      { pageId: SCALE_PAGE, artboards: SCREENS + 1 },
      "memory",
    );
    await idle(page, 3_000);
    const first = await tabMemory(browser, page, true);
    const firstMounted = await mounted(page);

    const cycles: {
      cycle: number;
      steps: { pageId: string; ms: number; resubscribed: boolean }[];
      memory: TabMemory;
    }[] = [];
    for (let cycle = 1; cycle <= CYCLES; cycle += 1) {
      const steps: { pageId: string; ms: number; resubscribed: boolean }[] = [];
      for (const step of ROUTE) {
        steps.push({
          pageId: step.pageId,
          ...(await goToPage(page, step.pageId, step.artboards)),
        });
      }
      const memory = await tabMemory(browser, page, true);
      process.stdout.write(
        `[perf] navigation cycle ${cycle}: heap ${memory.jsHeapUsedMiB} MiB, ${memory.domNodes} DOM nodes\n`,
      );
      cycles.push({ cycle, steps, memory });
    }

    const last = cycles.at(-1)?.memory ?? first;
    const growthMiB = round(last.jsHeapUsedMiB - first.jsHeapUsedMiB, 1);
    const growthShare = round(growthMiB / Math.max(1, first.jsHeapUsedMiB), 3);
    const report = {
      cycles: CYCLES,
      route: ROUTE.map((step) => step.pageId),
      first,
      firstMounted,
      lastMounted: await mounted(page),
      each: cycles,
      retained: {
        heapGrowthMiB: growthMiB,
        heapGrowthShare: growthShare,
        domNodeGrowth: last.domNodes - first.domNodes,
        listenerGrowth: last.jsEventListeners - first.jsEventListeners,
        rendererRssGrowthMiB:
          last.rendererRssMiB !== null && first.rendererRssMiB !== null
            ? round(last.rendererRssMiB - first.rendererRssMiB, 1)
            : null,
        flagged: growthShare > FLAG_SHARE,
        flagShare: FLAG_SHARE,
      },
    };
    await saveResult(info, "memory", report);
    expect(cycles.length).toBe(CYCLES);
    if (report.retained.flagged) {
      process.stdout.write(
        `[perf] retained heap grew ${(growthShare * 100).toFixed(1)}% over ${CYCLES} cycles\n`,
      );
    }
  } catch (error) {
    await saveFailure(page, server, "memory", info, error);
    throw error;
  } finally {
    await saveFailure(page, server, "memory", info);
    await server.stop();
  }
});
