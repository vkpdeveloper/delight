// One token used by thousands of instances changes: the starter primary,
// used by 2,700 linked Button instances and filled directly by 5,200
// layers on the 100,000-node page. An agent changes it over MCP while a
// person looks at one screen. The canvas repaints the layers in view, and
// only the layers it has mounted; the summary reports the change's
// database writes, subscription traffic and repaint time.

import { expect, test } from "@playwright/test";
import { DelightServer } from "../../e2e/support/server";
import {
  ACCENT,
  ACCENT_AFTER,
  accentChangeOp,
  accentNodeIds,
  INSTANCES,
  PROJECT,
  SCALE_PAGE,
  SCREENS,
  screenArtboard,
} from "./dataset";
import { PerfAgent } from "./support/agent";
import { cameraKey, idle, openEditor, saveFailure } from "./support/editor";
import { projectBytes, round, saveResult, traced } from "./support/measure";
import { mounted } from "./support/probes";

const MIDDLE = screenArtboard(97);

interface Watch {
  /** Token layers mounted on the canvas, and those inside the viewport. */
  mountedTokenLayers: number;
  visibleTokenLayers: number;
  mountedInstances: number;
  visibleInstances: number;
}

test("a token used by thousands of instances repaints only what is in view", async ({
  page,
  browser,
}, info) => {
  const server = await DelightServer.start();
  try {
    await openEditor(
      page,
      server,
      { pageId: SCALE_PAGE, artboardId: MIDDLE, artboards: SCREENS + 1 },
      "token-change",
    );
    // One screen fills the view, with its neighbours at the edges.
    await cameraKey(page, "Shift+Digit2");
    await idle(page, 2_500);
    const before = await mounted(page);

    // Arm the in-page watch: which token layers are in view, their colors
    // now, and every change the canvas makes to its layers from here on.
    const watch = (await page.evaluate((ids) => {
      const tokenIds = new Set(ids);
      const root = document.querySelector(".dl-canvas");
      const world = document.querySelector(".dl-world");
      if (!root || !world) throw new Error("The canvas is not on the page.");
      const area = root.getBoundingClientRect();
      const inView = (el: Element) => {
        const r = el.getBoundingClientRect();
        return (
          r.right > area.left &&
          r.left < area.right &&
          r.bottom > area.top &&
          r.top < area.bottom &&
          r.width > 0 &&
          r.height > 0
        );
      };
      const mountedToken: HTMLElement[] = [];
      let mountedInstances = 0;
      let visibleInstances = 0;
      for (const el of world.querySelectorAll<HTMLElement>("[data-node-id]")) {
        const id = el.dataset.nodeId ?? "";
        if (tokenIds.has(id)) mountedToken.push(el);
        if (id.endsWith("btn0")) {
          mountedInstances += 1;
          if (inView(el)) visibleInstances += 1;
        }
      }
      const visible = mountedToken.filter(inView);
      const colorOf = (el: Element) => getComputedStyle(el).backgroundColor;
      const start = visible.map(colorOf);
      const state = {
        tokenIds,
        visible,
        start,
        firstChangeAt: null as number | null,
        allChangedAt: null as number | null,
        changedTokenLayers: new Set<string>(),
        changedOtherLayers: new Set<string>(),
        remounted: 0,
        unmounted: 0,
        observer: null as MutationObserver | null,
      };
      const observer = new MutationObserver((records) => {
        for (const record of records) {
          if (record.type === "childList") {
            for (const node of record.addedNodes) {
              if (node instanceof Element) {
                state.remounted += node.matches("[data-node-id]") ? 1 : 0;
                state.remounted +=
                  node.querySelectorAll("[data-node-id]").length;
              }
            }
            for (const node of record.removedNodes) {
              if (node instanceof Element) {
                state.unmounted += node.matches("[data-node-id]") ? 1 : 0;
                state.unmounted +=
                  node.querySelectorAll("[data-node-id]").length;
              }
            }
            continue;
          }
          const target = record.target;
          const el =
            target instanceof Element
              ? target.closest("[data-node-id]")
              : target.parentElement?.closest("[data-node-id]");
          const id = el?.getAttribute("data-node-id");
          if (!id) continue;
          if (state.tokenIds.has(id)) state.changedTokenLayers.add(id);
          else state.changedOtherLayers.add(id);
        }
      });
      observer.observe(world, {
        subtree: true,
        childList: true,
        attributes: true,
        characterData: true,
      });
      state.observer = observer;
      const frame = (t: number) => {
        let changed = 0;
        for (let i = 0; i < state.visible.length; i += 1) {
          const el = state.visible[i];
          if (el && colorOf(el) !== state.start[i]) changed += 1;
        }
        if (changed > 0 && state.firstChangeAt === null)
          state.firstChangeAt = t;
        if (changed === state.visible.length && changed > 0) {
          state.allChangedAt = t;
          return;
        }
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
      (window as unknown as { __perfToken: typeof state }).__perfToken = state;
      window.__perfSocket.mark();
      window.__perfSocket.watch("dc2626");
      return {
        mountedTokenLayers: mountedToken.length,
        visibleTokenLayers: visible.length,
        mountedInstances,
        visibleInstances,
      };
    }, accentNodeIds())) as Watch;
    expect(watch.visibleTokenLayers, "token layers in view").toBeGreaterThan(0);

    const agent = await PerfAgent.join(
      server.baseUrl,
      PROJECT,
      "Perf Token Agent",
    );
    await agent.refresh();
    const historyBefore = await agent.latestHistory();
    const bytesBefore = projectBytes(server.projectsDir);

    // The write is timed on its own: starting and saving the trace around it
    // takes seconds and is not part of the change.
    let sentAt = 0;
    let writeMs = 0;
    const { value: outcome, file: trace } = await traced(
      browser,
      page,
      "token-change",
      async () => {
        sentAt = await page.evaluate(() => performance.now());
        const writeStarted = performance.now();
        const result = await agent.write(
          [accentChangeOp(ACCENT_AFTER)],
          "Changing the primary color",
          { library: true },
        );
        writeMs = performance.now() - writeStarted;
        await page.waitForFunction(
          () => {
            const s = (
              window as unknown as {
                __perfToken?: { allChangedAt: number | null };
              }
            ).__perfToken;
            return s?.allChangedAt != null;
          },
          undefined,
          { timeout: 30_000, polling: 50 },
        );
        return result;
      },
    );
    // Let the rest of the change and anything it set off arrive.
    await idle(page, 3_000);

    const seen = await page.evaluate(() => {
      const s = (
        window as unknown as {
          __perfToken: {
            firstChangeAt: number | null;
            allChangedAt: number | null;
            changedTokenLayers: Set<string>;
            changedOtherLayers: Set<string>;
            remounted: number;
            unmounted: number;
            observer: MutationObserver | null;
          };
        }
      ).__perfToken;
      s.observer?.disconnect();
      return {
        firstChangeAt: s.firstChangeAt,
        allChangedAt: s.allChangedAt,
        changedTokenLayers: s.changedTokenLayers.size,
        changedOtherLayers: s.changedOtherLayers.size,
        otherExamples: [...s.changedOtherLayers].slice(0, 10),
        remounted: s.remounted,
        unmounted: s.unmounted,
        traffic: window.__perfSocket.since(),
      };
    });
    const after = await mounted(page);
    const historyAfter = await agent.latestHistory();
    const bytesAfter = projectBytes(server.projectsDir);

    const patchAt = seen.traffic.watchedAt;
    const report = {
      token: ACCENT,
      to: ACCENT_AFTER,
      usedBy: { layers: accentNodeIds().length, buttonInstances: INSTANCES },
      view: { ...watch, mountedBefore: before, mountedAfter: after },
      write: {
        /** The agent's MCP write, from sending it to its answer. */
        roundTripMs: round(writeMs, 1),
        /** From sending the write to the change arriving on the editor's socket. */
        sendToArrivalMs: patchAt === null ? null : round(patchAt - sentAt, 1),
        outcome,
      },
      database: {
        historyBefore,
        historyAfter,
        projectFileBytes: { before: bytesBefore, after: bytesAfter },
        walGrowthBytes: bytesAfter.wal - bytesBefore.wal,
        fileGrowthBytes: bytesAfter.db - bytesBefore.db,
      },
      subscription: {
        messages: seen.traffic.messages,
        bytes: seen.traffic.bytes,
        patches: seen.traffic.patches,
        artboardSnapshots: seen.traffic.artboardSnapshots,
      },
      repaint: {
        /** From sending the write to the first token layer in view changing color. */
        sendToFirstMs:
          seen.firstChangeAt === null
            ? null
            : round(seen.firstChangeAt - sentAt, 1),
        sendToAllInViewMs:
          seen.allChangedAt === null
            ? null
            : round(seen.allChangedAt - sentAt, 1),
        /** From the change arriving on the socket. */
        arrivalToFirstMs:
          patchAt === null || seen.firstChangeAt === null
            ? null
            : round(seen.firstChangeAt - patchAt, 1),
        arrivalToAllInViewMs:
          patchAt === null || seen.allChangedAt === null
            ? null
            : round(seen.allChangedAt - patchAt, 1),
        changedTokenLayers: seen.changedTokenLayers,
        changedOtherLayers: seen.changedOtherLayers,
        otherExamples: seen.otherExamples,
        remountedLayers: seen.remounted,
        unmountedLayers: seen.unmounted,
      },
      traces: [trace],
    };
    process.stdout.write(
      `[perf] token change ${JSON.stringify(report.repaint)}\n`,
    );
    await saveResult(info, "token-change", report);

    expect(
      seen.allChangedAt,
      "every token layer in view repainted",
    ).not.toBeNull();
    expect
      .soft(
        seen.changedTokenLayers,
        "the canvas changed no more token layers than it had mounted",
      )
      .toBeLessThanOrEqual(watch.mountedTokenLayers);
    expect
      .soft(
        watch.mountedTokenLayers,
        "only part of the page's token layers were mounted",
      )
      .toBeLessThan(accentNodeIds().length);
    expect
      .soft(seen.remounted, "no layer was mounted again for the change")
      .toBe(0);
  } catch (error) {
    await saveFailure(page, server, "token-change", info, error);
    throw error;
  } finally {
    await saveFailure(page, server, "token-change", info);
    await server.stop();
  }
});
