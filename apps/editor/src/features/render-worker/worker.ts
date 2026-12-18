// An open editor lends its trusted preview to the runtime's render queue.
// While the tab is visible it asks for render jobs on its project, draws each
// one offscreen (never on the canvas, so the person's camera and selection
// stay put), and sends the measurements back. A hidden tab takes no work.

import { drawJob } from "./draw";
import type { PageAnswer, RenderPayload } from "./types";

export const RENDER_API = {
  next: "/api/render/viewer/next",
  result: (jobId: string) =>
    `/api/render/viewer/result/${encodeURIComponent(jobId)}`,
  leave: "/api/render/viewer/leave",
} as const;

const MIN_BACKOFF_MS = 1_000;
const MAX_BACKOFF_MS = 30_000;

export interface ViewerWorkerOptions {
  projectId: string;
  /** Defaults to `fetch`; tests pass their own. */
  fetch?: typeof fetch;
  /** Draws a job; defaults to drawing it offscreen in this document. */
  draw?: (payload: RenderPayload) => Promise<PageAnswer>;
  /** Defaults to the document's visibility. */
  visible?: () => boolean;
  /** Waits between failed requests; tests make it instant. */
  sleep?: (ms: number) => Promise<void>;
}

function randomId(): string {
  const bytes = new Uint8Array(12);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join(
    "",
  );
}

/** Draws a job in a host far off the page, then removes the host. */
export async function drawOffscreen(
  payload: RenderPayload,
): Promise<PageAnswer> {
  const host = document.createElement("div");
  host.setAttribute("aria-hidden", "true");
  host.setAttribute("inert", "");
  host.dataset.delightRenderHost = "";
  Object.assign(host.style, {
    position: "fixed",
    left: "-100000px",
    top: "0",
    width: `${Math.ceil(payload.width)}px`,
    pointerEvents: "none",
    contain: "strict",
    overflow: "hidden",
    height: `${Math.ceil(payload.artboard.height)}px`,
  });
  document.body.append(host);
  try {
    return await drawJob(payload, host);
  } finally {
    host.remove();
  }
}

/** One open editor's render loop. */
export class ViewerWorker {
  readonly id = `viewer_${randomId()}`;
  private readonly fetch: typeof fetch;
  private readonly draw: (payload: RenderPayload) => Promise<PageAnswer>;
  private readonly visible: () => boolean;
  private readonly sleep: (ms: number) => Promise<void>;
  private running = false;
  private controller: AbortController | undefined;
  private backoff = MIN_BACKOFF_MS;
  /** Jobs this worker drew, for tests and diagnostics. */
  drawn = 0;

  constructor(private readonly options: ViewerWorkerOptions) {
    this.fetch = options.fetch ?? ((...args) => fetch(...args));
    this.draw = options.draw ?? drawOffscreen;
    this.visible =
      options.visible ?? (() => document.visibilityState === "visible");
    this.sleep =
      options.sleep ?? ((ms) => new Promise((done) => setTimeout(done, ms)));
  }

  get active(): boolean {
    return this.running;
  }

  /** Starts asking for work, if the tab is visible and it isn't already. */
  start(): void {
    if (this.running || !this.visible()) return;
    this.running = true;
    void this.loop();
  }

  /** Stops asking and tells the runtime this editor left. */
  stop(): void {
    if (!this.running) return;
    this.running = false;
    this.controller?.abort();
    const url = `${RENDER_API.leave}?worker=${encodeURIComponent(this.id)}`;
    const sent =
      typeof navigator !== "undefined" &&
      typeof navigator.sendBeacon === "function" &&
      navigator.sendBeacon(url);
    if (!sent) {
      void this.fetch(url, { method: "POST", keepalive: true }).catch(
        () => undefined,
      );
    }
  }

  /** Asks for one job and answers it. True when a job was drawn. */
  async step(): Promise<boolean> {
    const controller = new AbortController();
    this.controller = controller;
    const query = new URLSearchParams({
      worker: this.id,
      project: this.options.projectId,
    });
    const response = await this.fetch(`${RENDER_API.next}?${query}`, {
      signal: controller.signal,
      headers: { accept: "application/json" },
    });
    if (response.status === 204) return false;
    if (!response.ok) {
      throw new Error(`asking for work failed: ${response.status}`);
    }
    const payload = (await response.json()) as RenderPayload;
    const answer = await this.draw(payload);
    this.drawn += 1;
    await this.fetch(RENDER_API.result(payload.jobId), {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(answer),
    });
    return true;
  }

  private async loop(): Promise<void> {
    while (this.running) {
      if (!this.visible()) {
        this.stop();
        return;
      }
      try {
        await this.step();
        this.backoff = MIN_BACKOFF_MS;
      } catch (error) {
        if (!this.running) return;
        if ((error as { name?: string }).name === "AbortError") return;
        await this.sleep(this.backoff);
        this.backoff = Math.min(MAX_BACKOFF_MS, this.backoff * 2);
      }
    }
  }
}

/**
 * Runs a viewer worker for `projectId` while the tab is visible. Returns a
 * function that stops it.
 */
export function startViewerWorker(projectId: string): () => void {
  const worker = new ViewerWorker({ projectId });
  const onVisibility = () => {
    if (document.visibilityState === "visible") worker.start();
    else worker.stop();
  };
  const onLeave = () => worker.stop();
  document.addEventListener("visibilitychange", onVisibility);
  window.addEventListener("pagehide", onLeave);
  worker.start();
  return () => {
    document.removeEventListener("visibilitychange", onVisibility);
    window.removeEventListener("pagehide", onLeave);
    worker.stop();
  };
}
