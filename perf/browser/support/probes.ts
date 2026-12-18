// What runs inside the editor's page: a meter on the editor's WebSocket, a
// probe for how soon the canvas answers input while a page loads, and the
// motion driver the pan and zoom scenes use.
//
// Functions passed to `page.evaluate` are sent as source, so each one is
// self-contained.

import type { Page } from "@playwright/test";

/**
 * Installed before the editor loads. Counts every message and byte the
 * editor's socket receives, stamps each artboard snapshot, and can be
 * marked so a spec counts only what arrives after a moment.
 */
export const SOCKET_METER = `
(() => {
  const now = () => performance.now();
  const meter = {
    messages: 0, bytes: 0, patches: 0,
    snapshots: [],
    markAt: 0, markMessages: 0, markBytes: 0, markPatches: 0,
    watchText: null, watchedAt: null,
    mark() {
      this.markAt = now();
      this.markMessages = this.messages;
      this.markBytes = this.bytes;
      this.markPatches = this.patches;
      this.watchedAt = null;
    },
    watch(text) { this.watchText = text.toLowerCase(); this.watchedAt = null; },
    since() {
      return {
        messages: this.messages - this.markMessages,
        bytes: this.bytes - this.markBytes,
        patches: this.patches - this.markPatches,
        artboardSnapshots: this.snapshots.filter((s) => s.at >= this.markAt).length,
        watchedAt: this.watchedAt,
      };
    },
    snapshotIdsSince(at) {
      const ids = new Set();
      for (const s of this.snapshots) if (s.at >= at) ids.add(s.id);
      return ids.size;
    },
  };
  window.__perfSocket = meter;
  const SNAPSHOT = /"snapshot":\\{"kind":"artboard","artboard":\\{"id":"([^"]+)"/;
  const Native = window.WebSocket;
  class MeteredSocket extends Native {
    constructor(...args) {
      super(...args);
      this.addEventListener("message", (event) => {
        const at = now();
        const data = event.data;
        let size = 0;
        let head = "";
        if (typeof data === "string") {
          size = data.length;
          head = data.slice(0, 600);
        } else if (data instanceof ArrayBuffer) {
          size = data.byteLength;
        } else if (data && typeof data.size === "number") {
          size = data.size;
        }
        meter.messages += 1;
        meter.bytes += size;
        if (head.includes('"type":"patch"')) meter.patches += 1;
        if (head.includes('"type":"subscribed"')) {
          const found = SNAPSHOT.exec(head);
          if (found) meter.snapshots.push({ id: found[1], at });
        }
        if (meter.watchText !== null && meter.watchedAt === null &&
            typeof data === "string" &&
            data.toLowerCase().includes(meter.watchText)) {
          meter.watchedAt = at;
        }
      });
    }
  }
  window.WebSocket = MeteredSocket;
})();
`;

/**
 * Installed before the editor loads, on the page-load scene only. From the
 * moment the canvas is on the page it sends a small pan every 100 ms, two
 * pixels one way then back, and records when the camera first answers and
 * how long each answer took. It also stamps the first artboard drawn.
 */
export const LOAD_PROBE = `
(() => {
  const probe = {
    canvasAt: null, firstArtboardAt: null, firstAnswerAt: null,
    latencies: [], sent: 0, running: true,
    stop() { this.running = false; },
  };
  window.__perfLoad = probe;
  let root = null, world = null, lastTransform = null, sign = 1;
  const pending = [];
  const tick = () => {
    if (!probe.running) return;
    const t = performance.now();
    if (!root) {
      root = document.querySelector(".dl-canvas");
      world = document.querySelector(".dl-world");
      if (root && world) {
        probe.canvasAt = t;
        lastTransform = world.style.transform;
      }
    }
    if (world) {
      if (probe.firstArtboardAt === null &&
          world.querySelector("[data-artboard-id]")) {
        probe.firstArtboardAt = t;
      }
      const transform = world.style.transform;
      if (transform !== lastTransform) {
        lastTransform = transform;
        for (const sentAt of pending) {
          probe.latencies.push(Math.max(0, t - sentAt));
          if (probe.firstAnswerAt === null) probe.firstAnswerAt = t;
        }
        pending.length = 0;
      }
    }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  const send = () => {
    if (!probe.running) return;
    if (root) {
      const rect = root.getBoundingClientRect();
      sign = -sign;
      pending.push(performance.now());
      probe.sent += 1;
      root.dispatchEvent(new WheelEvent("wheel", {
        deltaX: 2 * sign, deltaY: 0, deltaMode: 0,
        clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
        bubbles: true, cancelable: true,
      }));
    }
    setTimeout(send, 100);
  };
  setTimeout(send, 100);
})();
`;

export interface LoadProbe {
  canvasAt: number | null;
  firstArtboardAt: number | null;
  firstAnswerAt: number | null;
  latencies: number[];
  sent: number;
}

export interface SocketSince {
  messages: number;
  bytes: number;
  patches: number;
  artboardSnapshots: number;
  watchedAt: number | null;
}

export interface FrameReport {
  frames: number;
  dropped: number;
  droppedRatio: number;
  medianFps: number;
  p95FrameMs: number;
  longestFrameMs: number;
  durationMs: number;
}

declare global {
  interface Window {
    __perfSocket: {
      messages: number;
      bytes: number;
      patches: number;
      snapshots: { id: string; at: number }[];
      mark(): void;
      watch(text: string): void;
      since(): SocketSince;
      snapshotIdsSince(at: number): number;
    };
    __perfLoad?: LoadProbe & { stop(): void };
    __delightFrameProbe?: { start(): void; stop(): FrameReport };
  }
}

/** Waits until artboard snapshots for `count` artboards arrived since `at`. */
export async function waitForArtboards(
  page: Page,
  count: number,
  since = 0,
  timeoutMs = 180_000,
): Promise<number> {
  const handle = await page.waitForFunction(
    ({ count, since }) => {
      const meter = window.__perfSocket;
      if (!meter) return false;
      const seen = meter.snapshotIdsSince(since);
      if (seen < count) return false;
      let last = 0;
      for (const s of meter.snapshots)
        if (s.at >= since) last = Math.max(last, s.at);
      return last;
    },
    { count, since },
    { timeout: timeoutMs, polling: 100 },
  );
  return (await handle.jsonValue()) as number;
}

export interface DriveOptions {
  kind: "pan" | "zoom";
  durationMs: number;
  /** Pan: screen pixels per frame. */
  dx?: number;
  dy?: number;
  /** Pan: turn back after this long, so the camera stays over content. */
  reverseEveryMs?: number;
  /** Zoom: pinch wheel delta per frame, and the zoom range to sweep. */
  step?: number;
  minZoom?: number;
  maxZoom?: number;
  /** Start W1-11's frame probe alongside. */
  useProbe?: boolean;
}

export interface DriveResult {
  /** Gaps between animation frames, in milliseconds. */
  gaps: number[];
  /** From each input event to the frame that showed the camera move. */
  inputToFrame: number[];
  /** Frames the browser reported as long (over 50 ms). */
  longFrames: { duration: number; blocking: number }[];
  probe: FrameReport | null;
  events: number;
  zoomStart: number;
  zoomEnd: number;
  zoomMin: number;
  zoomMax: number;
}

/**
 * Moves the camera with a wheel event every animation frame for
 * `durationMs`, the way a trackpad does: two-finger scroll to pan, pinch
 * (ctrl with fractional deltas) to zoom at the canvas's center.
 */
export function drive(page: Page, options: DriveOptions): Promise<DriveResult> {
  return page.evaluate(async (o) => {
    const root = document.querySelector<HTMLElement>(".dl-canvas");
    const world = document.querySelector<HTMLElement>(".dl-world");
    if (!root || !world) throw new Error("The canvas is not on the page.");
    const rect = root.getBoundingClientRect();
    const at = { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    const zoomOf = () => {
      const transform = world.style.transform;
      if (!transform || transform === "none") return 1;
      try {
        return new DOMMatrixReadOnly(transform).a;
      } catch {
        const scale = /scale\(([-\d.e]+)/.exec(transform);
        return scale ? Number(scale[1]) : 1;
      }
    };
    const gaps: number[] = [];
    const inputToFrame: number[] = [];
    const longFrames: { duration: number; blocking: number }[] = [];
    const pending: number[] = [];
    let observer: PerformanceObserver | undefined;
    try {
      observer = new PerformanceObserver((list) => {
        for (const entry of list.getEntries()) {
          const loaf = entry as PerformanceEntry & {
            blockingDuration?: number;
          };
          longFrames.push({
            duration: loaf.duration,
            blocking: loaf.blockingDuration ?? 0,
          });
        }
      });
      observer.observe({ type: "long-animation-frame", buffered: false });
    } catch {
      observer = undefined;
    }
    const probe = o.useProbe ? window.__delightFrameProbe : undefined;
    probe?.start();
    const zoomStart = zoomOf();
    let zoomMin = zoomStart;
    let zoomMax = zoomStart;
    let direction = 1;
    if (
      o.kind === "zoom" &&
      o.maxZoom !== undefined &&
      zoomStart >= o.maxZoom
    ) {
      direction = -1;
    }
    let last: number | null = null;
    let lastTransform = world.style.transform;
    let events = 0;
    const start = performance.now();
    let turnAt = start + (o.reverseEveryMs ?? Number.POSITIVE_INFINITY);
    await new Promise<void>((resolve) => {
      const frame = (t: number) => {
        if (last !== null) gaps.push(t - last);
        last = t;
        const transform = world.style.transform;
        if (transform !== lastTransform) {
          lastTransform = transform;
          for (const sentAt of pending)
            inputToFrame.push(Math.max(0, t - sentAt));
          pending.length = 0;
        }
        const zoom = zoomOf();
        zoomMin = Math.min(zoomMin, zoom);
        zoomMax = Math.max(zoomMax, zoom);
        if (t - start >= o.durationMs) {
          resolve();
          return;
        }
        let event: WheelEvent;
        if (o.kind === "pan") {
          if (t >= turnAt) {
            direction = -direction;
            turnAt += o.reverseEveryMs ?? Number.POSITIVE_INFINITY;
          }
          event = new WheelEvent("wheel", {
            deltaX: (o.dx ?? 0) * direction,
            deltaY: (o.dy ?? 0) * direction,
            deltaMode: 0,
            clientX: at.x,
            clientY: at.y,
            bubbles: true,
            cancelable: true,
          });
        } else {
          if (o.maxZoom !== undefined && zoom >= o.maxZoom) direction = -1;
          if (o.minZoom !== undefined && zoom <= o.minZoom) direction = 1;
          event = new WheelEvent("wheel", {
            deltaY: -(o.step ?? 2.5) * direction,
            deltaMode: 0,
            ctrlKey: true,
            clientX: at.x,
            clientY: at.y,
            bubbles: true,
            cancelable: true,
          });
        }
        pending.push(performance.now());
        root.dispatchEvent(event);
        events += 1;
        requestAnimationFrame(frame);
      };
      requestAnimationFrame(frame);
    });
    const report = probe ? probe.stop() : null;
    // Let the last long-frame entries arrive.
    await new Promise((done) => setTimeout(done, 100));
    observer?.disconnect();
    return {
      gaps,
      inputToFrame,
      longFrames,
      probe: report,
      events,
      zoomStart,
      zoomEnd: zoomOf(),
      zoomMin,
      zoomMax,
    };
  }, options);
}

/** The camera's zoom, read from the world layer's transform. */
export function currentZoom(page: Page): Promise<number> {
  return page.evaluate(() => {
    const world = document.querySelector<HTMLElement>(".dl-world");
    const transform = world?.style.transform;
    if (!transform || transform === "none") return 1;
    return new DOMMatrixReadOnly(transform).a;
  });
}

export interface Mounted {
  canvasNodes: number;
  canvasArtboards: number;
  layerRows: number;
  domElements: number;
}

/** What is mounted now: canvas layers, artboards and layer-panel rows. */
export function mounted(page: Page): Promise<Mounted> {
  return page.evaluate(() => ({
    canvasNodes: document.querySelectorAll(".dl-world [data-node-id]").length,
    canvasArtboards: document.querySelectorAll(".dl-world [data-artboard-id]")
      .length,
    layerRows: document.querySelectorAll('[role="tree"] [role="treeitem"]')
      .length,
    domElements: document.getElementsByTagName("*").length,
  }));
}

/** The display's frame interval, from a second of idle frames. */
export function idleFrameMs(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve) => {
        const gaps: number[] = [];
        let last: number | null = null;
        const start = performance.now();
        const frame = (t: number) => {
          if (last !== null) gaps.push(t - last);
          last = t;
          if (t - start < 1_000) requestAnimationFrame(frame);
          else {
            gaps.sort((a, b) => a - b);
            resolve(gaps[Math.floor(gaps.length / 2)] ?? 0);
          }
        };
        requestAnimationFrame(frame);
      }),
  );
}
