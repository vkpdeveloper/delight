// A frame trace for agent writes, installed before the editor loads.
//
// It stamps every `presenceUpserted` and `patch` the editor's socket
// receives, and samples the page once per frame at the last moment before
// the browser paints (a ResizeObserver callback runs after every animation
// frame callback and before paint), so each sample is what that frame
// shows: where an agent's cursor is and whether a layer's change is on
// screen yet. Times are `performance.now()` milliseconds; a frame's time is
// its animation frame timestamp.

export interface SocketEvent {
  type: "presenceUpserted" | "patch";
  at: number;
  actorId: string | null;
  nodeId: string | null;
  raw: string;
}

export interface FrameSample {
  at: number;
  /** The watched cursor's position on screen, if it is drawn. */
  cursor: { x: number; y: number } | null;
  /** Whether the watched change is on screen in this frame. */
  shown: boolean;
  /**
   * What the watched layer's animations change this frame besides its
   * opacity (a fade): `scale`, `transform` and so on.
   */
  moving: string[];
}

export interface WatchSpec {
  actorId: string;
  nodeId: string;
  /** Shown once the layer's text has this; otherwise once it is visible. */
  marker?: string;
}

declare global {
  interface Window {
    __agentTrace: {
      events: SocketEvent[];
      watch(spec: WatchSpec): void;
      stop(): FrameSample[];
      cursorOf(actorId: string): { x: number; y: number } | null;
    };
  }
}

export const TRACE_SCRIPT = `
(() => {
  const events = [];
  let spec = null;
  let samples = [];
  let frameAt = 0;
  let running = false;

  const cursorOf = (actorId) => {
    const el = document.querySelector(
      '[data-testid="presence-cursor-' + actorId + '"]');
    if (!el || el.dataset.x === undefined) return null;
    return { x: Number(el.dataset.x), y: Number(el.dataset.y) };
  };
  const visible = (el) => {
    let opacity = 1;
    for (let node = el; node && node instanceof Element; node = node.parentElement) {
      opacity *= Number(getComputedStyle(node).opacity);
      if (node.hasAttribute("data-artboard-id")) break;
    }
    return opacity > 0.01;
  };
  const shown = () => {
    const el = document.querySelector(
      '[data-artboard-id] [data-node-id="' + spec.nodeId + '"]');
    if (!el) return false;
    if (spec.marker && !(el.textContent || "").includes(spec.marker)) {
      return false;
    }
    return visible(el);
  };

  const NOT_MOTION = ["offset", "computedOffset", "easing", "composite", "opacity"];
  const moving = () => {
    const el = document.querySelector(
      '[data-artboard-id] [data-node-id="' + spec.nodeId + '"]');
    if (!el || typeof el.getAnimations !== "function") return [];
    const seen = new Set();
    for (const animation of el.getAnimations({ subtree: true })) {
      const effect = animation.effect;
      if (!effect || typeof effect.getKeyframes !== "function") continue;
      for (const frame of effect.getKeyframes()) {
        for (const key of Object.keys(frame)) {
          if (!NOT_MOTION.includes(key)) seen.add(key);
        }
      }
    }
    return Array.from(seen);
  };

  // Resized on every frame so its observer runs just before each paint.
  const pulse = document.createElement("div");
  pulse.setAttribute("aria-hidden", "true");
  pulse.style.cssText =
    "position:fixed;left:0;top:0;width:1px;height:1px;pointer-events:none;opacity:0";
  let wide = false;
  const observer = new ResizeObserver(() => {
    if (!running || spec === null) return;
    samples.push({
      at: frameAt,
      cursor: cursorOf(spec.actorId),
      shown: shown(),
      moving: moving(),
    });
  });
  const tick = (time) => {
    if (!running) return;
    frameAt = time;
    wide = !wide;
    pulse.style.width = wide ? "2px" : "1px";
    requestAnimationFrame(tick);
  };

  window.__agentTrace = {
    events,
    watch(next) {
      spec = next;
      samples = [];
      if (!pulse.isConnected) {
        document.body.appendChild(pulse);
        observer.observe(pulse);
      }
      if (!running) {
        running = true;
        requestAnimationFrame(tick);
      }
    },
    stop() {
      running = false;
      spec = null;
      return samples;
    },
    cursorOf,
  };

  const Native = window.WebSocket;
  class TracedSocket extends Native {
    constructor(...args) {
      super(...args);
      this.addEventListener("message", (event) => {
        const at = performance.now();
        if (typeof event.data !== "string") return;
        const data = event.data;
        if (!data.includes("presenceUpserted") && !data.includes('"patch"')) return;
        let message;
        try { message = JSON.parse(data); } catch { return; }
        if (message.type === "presenceUpserted") {
          const cursor = message.state && message.state.cursor;
          events.push({
            type: "presenceUpserted", at,
            actorId: message.state ? message.state.actor.id : null,
            nodeId: cursor && cursor.kind === "node" ? cursor.nodeId : null,
            raw: "",
          });
        } else if (message.type === "patch") {
          const cursor = message.cursor;
          events.push({
            type: "patch", at,
            actorId: message.actorId || null,
            nodeId: cursor && cursor.kind === "node" ? cursor.nodeId : null,
            raw: data.length > 4000 ? data.slice(0, 4000) : data,
          });
        }
        if (events.length > 5000) events.splice(0, events.length - 5000);
      });
    }
  }
  window.WebSocket = TracedSocket;
})();
`;

export interface WriteTrace {
  /** When the agent's presence for the write arrived. */
  presenceAt: number;
  /** When the write's patch arrived. */
  patchAt: number;
  /** The first frame in which the cursor had moved. */
  cursorMovedAt: number | null;
  /** The first frame that shows the change. */
  shownAt: number | null;
  /** From the patch arriving to the first frame that shows the change. */
  patchToShownMs: number | null;
  /** Everything besides opacity the layer's animations changed. */
  moved: string[];
}

/**
 * Reads one write out of a trace: the agent's presence and patch for
 * `nodeId` (the patch whose text has `marker`, when given), the frame the
 * cursor first moved in and the frame that first shows the change.
 */
export function readWrite(
  events: SocketEvent[],
  samples: FrameSample[],
  spec: WatchSpec,
  since: number,
): WriteTrace | null {
  const patch = events.find(
    (event) =>
      event.type === "patch" &&
      event.at >= since &&
      event.actorId === spec.actorId &&
      (spec.marker === undefined
        ? event.nodeId === spec.nodeId
        : event.raw.includes(spec.marker)),
  );
  if (patch === undefined) return null;
  const presence = events.findLast(
    (event) =>
      event.type === "presenceUpserted" &&
      event.at >= since &&
      event.at <= patch.at &&
      event.actorId === spec.actorId,
  );
  if (presence === undefined) return null;
  const before = samples.filter((sample) => sample.at <= presence.at);
  const origin = (before.at(-1) ?? samples[0])?.cursor ?? null;
  const moved = samples.find(
    (sample) =>
      sample.at >= presence.at &&
      sample.cursor !== null &&
      (origin === null ||
        sample.cursor.x !== origin.x ||
        sample.cursor.y !== origin.y),
  );
  const shown = samples.find((sample) => sample.shown);
  return {
    presenceAt: presence.at,
    patchAt: patch.at,
    cursorMovedAt: moved?.at ?? null,
    shownAt: shown?.at ?? null,
    patchToShownMs: shown === undefined ? null : shown.at - patch.at,
    moved: Array.from(new Set(samples.flatMap((sample) => sample.moving))),
  };
}

/** Waits for an agent's cursor to stop moving. */
export async function cursorSettled(
  read: () => Promise<{ x: number; y: number } | null>,
  quietMs = 300,
  timeoutMs = 5_000,
): Promise<void> {
  const until = Date.now() + timeoutMs;
  let last = await read();
  let since = Date.now();
  while (Date.now() < until) {
    await new Promise((done) => setTimeout(done, 50));
    const now = await read();
    if (now?.x !== last?.x || now?.y !== last?.y) {
      last = now;
      since = Date.now();
    } else if (Date.now() - since >= quietMs) {
      return;
    }
  }
}
