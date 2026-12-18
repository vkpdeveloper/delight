// Draws one render job with the editor's own trusted preview and measures
// it. The render page uses this at the top of its page; an open editor uses
// it in an offscreen host, so the person's canvas and camera never move.

import type { NodeId } from "@delight/protocol";
import { createRoot } from "react-dom/client";
import {
  ArtboardRenderer,
  createPreviewState,
  type StylesStatus,
} from "@/features/preview";
import { runAxe } from "./axe";
import { measure } from "./collect";
import type { PageAnswer, RenderPayload } from "./types";

const STYLES_TIMEOUT_MS = 15_000;
const FONTS_TIMEOUT_MS = 5_000;
const IMAGES_TIMEOUT_MS = 5_000;

const FOCUSABLE = [
  "a[href]",
  "button:not([disabled])",
  "input:not([disabled])",
  "select:not([disabled])",
  "textarea:not([disabled])",
  "[tabindex]:not([tabindex='-1'])",
].join(", ");

/** States the renderer can draw. Others are refused, never drawn at rest. */
export const DRAWABLE_STATES = ["rest", "default", "focus"] as const;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** One painted frame, or a short wait where frames are throttled. */
function nextFrame(): Promise<void> {
  return Promise.race([
    new Promise<void>((resolve) => requestAnimationFrame(() => resolve())),
    delay(50),
  ]);
}

function settle<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  return Promise.race([work, delay(ms).then(() => undefined)]);
}

async function imagesLoaded(doc: Document): Promise<void> {
  const pending = Array.from(doc.images).filter((image) => !image.complete);
  await settle(
    Promise.all(
      pending.map(
        (image) =>
          new Promise<void>((resolve) => {
            image.addEventListener("load", () => resolve(), { once: true });
            image.addEventListener("error", () => resolve(), { once: true });
          }),
      ),
    ),
    IMAGES_TIMEOUT_MS,
  );
}

/** Puts the drawn artboard in the requested state, or says why it can't. */
function applyState(
  doc: Document,
  root: HTMLElement,
  state: string | undefined,
  nodeId: NodeId | undefined,
): string | undefined {
  const name = (state ?? "rest").trim().toLowerCase();
  if (name === "" || name === "rest" || name === "default") return undefined;
  if (name === "focus") {
    const scoped =
      nodeId && /^[A-Za-z0-9_]+$/.test(nodeId)
        ? root.querySelector<HTMLElement>(`[data-node-id="${nodeId}"]`)
        : null;
    const target = scoped?.matches(FOCUSABLE)
      ? scoped
      : (scoped ?? root).querySelector<HTMLElement>(FOCUSABLE);
    if (!target) return "nothing in it can take focus";
    target.focus({ preventScroll: true });
    return doc.activeElement === target ? undefined : "focus didn't move";
  }
  return `the "${state}" state can't be drawn yet`;
}

export interface DrawOptions {
  /**
   * Leave the drawing in `host` after measuring, for a screenshot. Otherwise
   * `host` is emptied before the answer comes back.
   */
  keep?: boolean;
}

/** Draws `payload` into `host` and measures it. */
export async function drawJob(
  payload: RenderPayload,
  host: HTMLElement,
  { keep = false }: DrawOptions = {},
): Promise<PageAnswer> {
  const fail = (reason: string): PageAnswer => ({ status: "failed", reason });
  const width = Math.max(1, Math.ceil(payload.width));
  let resolveStyles: (status: StylesStatus) => void = () => {};
  const styles = new Promise<StylesStatus>((resolve) => {
    resolveStyles = resolve;
  });
  const onStylesStatus = (status: StylesStatus) => {
    if (status !== "loading") resolveStyles(status);
  };
  let failed = false;
  const root = createRoot(host);
  root.render(
    <ArtboardRenderer
      source={{
        artboard: payload.artboard,
        nodes: payload.nodes,
        library: payload.library,
      }}
      mode="preview"
      width={width}
      modes={payload.modes}
      selection={[]}
      state={createPreviewState()}
      onStylesStatus={onStylesStatus}
    />,
  );
  try {
    const status = await settle(styles, STYLES_TIMEOUT_MS);
    if (status !== "ready") {
      return fail(
        status === "failed"
          ? "the artboard's styles didn't compile"
          : "the artboard's styles took too long",
      );
    }
    const frame = host.querySelector("iframe");
    const doc = frame?.contentDocument;
    const view = frame?.contentWindow;
    const artboard = doc?.querySelector<HTMLElement>("[data-artboard-id]");
    if (!frame || !doc || !view || !artboard) {
      return fail("the artboard didn't draw");
    }
    await settle(doc.fonts?.ready ?? Promise.resolve(), FONTS_TIMEOUT_MS);
    await imagesLoaded(doc);
    await nextFrame();
    await nextFrame();

    const refused = applyState(doc, artboard, payload.state, payload.nodeId);
    if (refused) return fail(refused);
    await nextFrame();

    const viewport = {
      width: view.innerWidth,
      height: view.innerHeight,
      deviceScaleFactor: window.devicePixelRatio || 1,
    };
    const measured = measure(artboard, payload.artboard.height);
    // Let the frame grow to the whole drawing, so a screenshot shows it.
    frame.style.height = `${measured.height}px`;
    await nextFrame();

    const wantsAccessibility =
      payload.checks.length === 0 || payload.checks.includes("accessibility");
    const axe = wantsAccessibility
      ? await runAxe(doc, width, measured.height)
      : undefined;
    const box = frame.getBoundingClientRect();
    return {
      status: "rendered",
      jobId: payload.jobId,
      width,
      height: measured.height,
      viewport,
      fonts: measured.fonts,
      nodes: measured.nodes,
      text: measured.text,
      ...(axe === undefined
        ? {}
        : "violations" in axe
          ? { accessibility: axe.violations }
          : { accessibilityError: axe.error }),
      clip: {
        x: box.left + window.scrollX,
        y: box.top + window.scrollY,
        width,
        height: measured.height,
      },
    };
  } catch (error) {
    failed = true;
    return fail(error instanceof Error ? error.message : String(error));
  } finally {
    if (!keep || failed) root.unmount();
  }
}
