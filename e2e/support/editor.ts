// Helpers for driving the editor a spec opened.

import type { Locator, Page } from "@playwright/test";
import type { Json, ProjectContext } from "./mcp";
import { px, str } from "./mcp";

/** A layer as the canvas draws it. */
export function canvasNode(page: Page, nodeId: string): Locator {
  return page.locator(`[data-artboard-id] [data-node-id="${nodeId}"]`).first();
}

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

/** The first artboard of the first page that has one. */
export function firstArtboard(context: ProjectContext): {
  pageId: string;
  artboardId: string;
  revision: number;
} {
  for (const outline of context.pages) {
    const artboard = outline.artboards[0];
    if (artboard) {
      return {
        pageId: outline.page.id,
        artboardId: artboard.id,
        revision: artboard.revision,
      };
    }
  }
  throw new Error("The seeded project has no artboard.");
}

/** An absolutely placed text layer, so it never moves its neighbours. */
export function textNode(id: string, name: string, content: string): Json {
  return {
    id,
    kind: "text",
    name,
    props: {
      position: str("absolute"),
      x: px(24),
      y: px(24),
      content: str(content),
      fontSize: px(16),
    },
  };
}

export function percentile(values: number[], share: number): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil(share * sorted.length) - 1),
  );
  return sorted[index] ?? Number.NaN;
}

/**
 * Installed before the editor loads. Stamps the moment a WebSocket
 * message carrying the armed marker arrives, and the first animation frame
 * in which the canvas shows that marker in the armed layer: the frame the
 * browser paints it in.
 */
export const PAINT_PROBE = `
(() => {
  const now = () => performance.timeOrigin + performance.now();
  const probe = {
    nodeId: null, marker: null, arrivedAt: null, paintedAt: null,
    resolve: null, timer: null,
    arm(nodeId, marker) {
      this.nodeId = nodeId; this.marker = marker;
      this.arrivedAt = null; this.paintedAt = null;
      const tick = () => {
        if (this.marker !== marker) return;
        const el = document.querySelector(
          '[data-artboard-id] [data-node-id="' + nodeId + '"]');
        if (el && el.textContent && el.textContent.includes(marker)) {
          this.paintedAt = now();
          this.finish();
          return;
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    },
    finish() {
      if (this.resolve) {
        clearTimeout(this.timer);
        const done = this.resolve; this.resolve = null;
        done({ arrivedAt: this.arrivedAt, paintedAt: this.paintedAt });
      }
    },
    wait(timeoutMs) {
      return new Promise((resolve) => {
        this.resolve = resolve;
        if (this.paintedAt !== null) { this.finish(); return; }
        this.timer = setTimeout(() => this.finish(), timeoutMs);
      });
    },
  };
  window.__liveProbe = probe;
  const Native = window.WebSocket;
  class ProbedSocket extends Native {
    constructor(...args) {
      super(...args);
      this.addEventListener("message", (event) => {
        if (probe.marker === null || probe.arrivedAt !== null) return;
        if (typeof event.data === "string" && event.data.includes(probe.marker)) {
          probe.arrivedAt = now();
        }
      });
    }
  }
  window.WebSocket = ProbedSocket;
})();
`;
