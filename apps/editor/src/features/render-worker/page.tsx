// The render page the runtime's headless Chromium opens at `/render`. The
// runtime installs the job as `window.__delightRenderJob` before the page
// loads; the page draws it at the top left, measures it and publishes the
// answer as `window.__delightRender`. The drawing stays on the page so the
// runtime can capture it.

import { useEffect, useRef } from "react";
import { drawJob } from "./draw";
import type { PageAnswer } from "./types";

/** Starts the render once, however often the page mounts. */
function startRender(host: HTMLElement): Promise<PageAnswer> {
  const existing = window.__delightRender;
  if (existing) return existing;
  const payload = window.__delightRenderJob;
  const answer: Promise<PageAnswer> = payload
    ? drawJob(payload, host, { keep: true })
    : Promise.resolve({ status: "failed", reason: "no render job was given" });
  window.__delightRender = answer;
  return answer;
}

export function RenderPage() {
  const host = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (host.current) void startRender(host.current);
  }, []);
  return (
    <div
      ref={host}
      data-delight-render-page=""
      style={{ position: "absolute", left: 0, top: 0, margin: 0 }}
    />
  );
}
