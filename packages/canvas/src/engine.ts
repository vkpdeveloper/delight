import { AgentLayer } from "./agents";
import {
  type Camera,
  camerasEqual,
  clampZoom,
  fitRect,
  nextZoomStep,
  panCamera,
  revealRect,
  viewportPageRect,
  visibleArea,
  zoomAtPoint,
} from "./camera";
import { hitTestPath, measureInArtboard } from "./dom";
import {
  delightEase,
  rectContainsPoint,
  rectsIntersect,
  translateRect,
  unionRects,
  ZERO_INSETS,
} from "./geometry";
import { invertOps } from "./history";
import { Interactions } from "./interactions";
import {
  DEFAULT_LOD_CONFIG,
  keepArea,
  type LodConfig,
  planDetail,
} from "./lod";
import { Motion } from "./motion";
import {
  captureDisplayList,
  type DisplayItem,
  PreviewCache,
  rasterize,
} from "./preview";
import {
  type ArtboardChrome,
  drawChrome,
  drawOverview,
  LABEL_FONT_SIZE,
  type LabelHit,
  type OverviewItem,
  type WriteChrome,
} from "./render";
import { ArtboardReveal, RevealScheduler } from "./reveal";
import { type Guide, handleAt, type ResizeHandle } from "./snapping";
import type { CanvasStore, StoreChange } from "./store";
import { type CanvasTheme, LIGHT_THEME, readTheme } from "./theme";
import type {
  AgentPresence,
  CanvasCommit,
  CanvasIntent,
  CanvasMode,
  CanvasOp,
  CanvasTool,
  Insets,
  NodeId,
  Point,
  Rect,
  Size,
} from "./types";

/** What the person did to the view: moved it, zoomed it, or selected. */
export type UserNavigation = "pan" | "zoom" | "select";

export type MotionPreference = "auto" | "full" | "reduced";

/** Which edge or center `alignSelection` lines layers up on. */
export type AlignEdge =
  "left" | "hcenter" | "right" | "top" | "vcenter" | "bottom";

export interface CanvasEngineOptions {
  store: CanvasStore;
  mode?: CanvasMode;
  /** Space taken by floating panels, so fitting and revealing avoid them. */
  insets?: Partial<Insets>;
  lod?: Partial<LodConfig>;
  /** "auto" follows the system's reduced-motion setting. */
  motion?: MotionPreference;
  /** The person's own edits, with ops to undo them. */
  onCommit?: (commit: CanvasCommit) => void;
  onIntent?: (intent: CanvasIntent) => void;
  onSelectionChange?: (ids: readonly NodeId[]) => void;
  createId?: () => NodeId;
}

export interface CanvasDom {
  root: HTMLElement;
  overview: HTMLCanvasElement;
  chrome: HTMLCanvasElement;
  world: HTMLElement;
  flight: HTMLElement;
  cursors: HTMLElement;
  tags: HTMLElement;
  live: HTMLElement;
}

export interface DetailEntry {
  id: NodeId;
  /** Changes when the artboard must be rebuilt, such as leaving Preview. */
  key: string;
}

export interface CanvasStats {
  /** Frames sampled since the last reset. */
  frames: number;
  /** Time between engine frames, in ms. */
  frameP50: number;
  frameP95: number;
  frameP99: number;
  frameMax: number;
  /** Share of frames that took longer than 16.7 ms. */
  slowFrameShare: number;
  /** Script time the engine and React spent in each frame, in ms. */
  workP50: number;
  workP95: number;
  workMax: number;
  zoom: number;
  artboards: number;
  totalNodes: number;
  mountedArtboards: number;
  revealingArtboards: number;
  mountedNodes: number;
  deferredArtboards: number;
  previews: number;
  previewBytes: number;
  revealBudget: number;
}

/**
 * What the engine did in one frame. Kept for the last few hundred frames so a
 * slow frame can be traced to its cause (a mount, a reveal, a preview
 * capture, a re-raster) without a profiler.
 */
export interface FrameNote {
  /** The frame's requestAnimationFrame time. */
  t: number;
  /** Engine and React script time in the frame, in ms. */
  workMs: number;
  /** Artboards that got real DOM in this frame. */
  mounted: number;
  /** Artboards whose DOM was released in this frame. */
  unmounted: number;
  /** Nodes revealed in this frame. */
  revealed: number;
  /** Idle-time preview capture since the previous frame, in ms. */
  captureMs: number;
  /** Artboards redrawn sharp at a new zoom in this frame. */
  redrawn: number;
  /** Remote changes animating in this frame. */
  motions: number;
}

export interface HitResult {
  artboardId: NodeId | null;
  /** Artboard first, deepest selectable node last. */
  path: NodeId[];
}

const FADE_IN_MS = 160;
const ZOOM_SETTLE_MS = 160;
const CAMERA_ANIMATION_MS = 280;
const STATS_SIZE = 1200;
const NOTES_SIZE = 600;
/**
 * Share of the screen redrawn sharp in one frame after a zoom. The largest
 * stale artboard on screen always goes, even when it alone is bigger.
 */
const REDRAW_SCREEN_SHARE = 0.5;

function overlapArea(a: Rect, b: Rect): number {
  const w = Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x);
  const h = Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y);
  return w > 0 && h > 0 ? w * h : 0;
}

function now(): number {
  return typeof performance !== "undefined" ? performance.now() : Date.now();
}

let idCounter = 0;
function defaultCreateId(): NodeId {
  idCounter++;
  const random = Math.random().toString(36).slice(2, 8);
  return `n_${Date.now().toString(36)}${idCounter.toString(36)}${random}`;
}

function percentile(sorted: Float64Array, p: number): number {
  if (sorted.length === 0) return 0;
  const i = Math.min(sorted.length - 1, Math.floor(p * (sorted.length - 1)));
  return sorted[i] ?? 0;
}

/**
 * The canvas: camera, which artboards get real DOM, selection, the overlay
 * layers and agent motion. It owns no React state; React components read
 * from it through subscriptions, and it paints its own layers once per
 * frame, only when something changed.
 */
export class CanvasEngine {
  readonly store: CanvasStore;
  readonly agents: AgentLayer;
  private readonly motionFx: Motion;
  private readonly interactions: Interactions;
  private options: Omit<CanvasEngineOptions, "store">;

  private dom: CanvasDom | null = null;
  private cameraValue: Camera = { x: 0, y: 0, zoom: 1 };
  private viewportSize: Size = { width: 0, height: 0 };
  private dpr = 1;
  private insetsValue: Insets = { ...ZERO_INSETS };
  private lodConfig: LodConfig = { ...DEFAULT_LOD_CONFIG };
  private modeValue: CanvasMode = "edit";
  private toolValue: CanvasTool = "select";
  private selection: readonly NodeId[] = [];
  private selectionSet = new Set<NodeId>();
  private hovered: NodeId | null = null;
  private overlay: { marquee: Rect | null; guides: readonly Guide[] } = {
    marquee: null,
    guides: [],
  };
  private themeValue: CanvasTheme = LIGHT_THEME;
  private reducedQuery: MediaQueryList | null = null;

  private artboardEls = new Map<NodeId, HTMLElement>();
  private nodeEls = new Map<NodeId, HTMLElement>();
  private detailSet = new Set<NodeId>();
  private detailEntries: readonly DetailEntry[] = [];
  private epochs = new Map<NodeId, number>();
  private touchedInPreview = new Set<NodeId>();
  private reveals = new Map<NodeId, ArtboardReveal>();
  private revealScheduler = new RevealScheduler();
  private readyAt = new Map<NodeId, number>();
  private deferred = 0;

  private previews = new PreviewCache();
  private captureQueue = new Set<NodeId>();
  /** Artboards whose picture predates a `refreshDrawing`. */
  private staleDrawings = new Set<NodeId>();
  private capture: {
    id: NodeId;
    version: number;
    gen: Generator<undefined, DisplayItem[], undefined>;
  } | null = null;
  private captureHandle: number | null = null;
  private warmHandle: number | null = null;

  private layoutVersion = 0;
  private measuredVersion = -1;
  private measureCache = new Map<NodeId, Rect | null>();
  private labelHits: LabelHit[] = [];

  private raf = 0;
  private frameTime = 0;
  private lastFrameAt = 0;
  private flushedAt = 0;
  private cameraDirty = true;
  private lodDirty = true;
  private overviewDirty = true;
  private chromeDirty = true;
  private lastCameraChange = -1e9;
  private zoomChangedAt = -1e9;
  /** The zoom each mounted artboard's layer was last drawn sharp at. */
  private drawnAt = new WeakMap<HTMLElement, number>();
  /** Some mounted artboard may not be drawn at the current zoom yet. */
  private redrawDirty = false;
  /** Artboards whose zoom hint is off for this frame, put back next frame. */
  private redrawing: HTMLElement[] = [];
  private cameraAnimation: {
    from: Camera;
    to: Camera;
    start: number;
    duration: number;
  } | null = null;
  private initialFit: "fit" | Camera | null = "fit";
  private following: string | null = null;
  private followMovedAt = 0;

  private cameraListeners = new Set<() => void>();
  private cameraNotifyPending = false;
  private selectionListeners = new Set<() => void>();
  private modeListeners = new Set<() => void>();
  private detailListeners = new Set<() => void>();
  private followListeners = new Set<() => void>();
  private navigationListeners = new Set<(kind: UserNavigation) => void>();
  /** Above zero while one of the person's own inputs is being handled. */
  private userInputDepth = 0;
  private quietNavigation = 0;

  private notes: FrameNote[] = [];
  private noteIndex = 0;
  private pending = {
    mounted: 0,
    unmounted: 0,
    revealed: 0,
    captureMs: 0,
    redrawn: 0,
    motions: 0,
  };

  private intervals = new Float64Array(STATS_SIZE);
  private works = new Float64Array(STATS_SIZE);
  private statCount = 0;
  private statIndex = 0;

  private resizeObserver: ResizeObserver | null = null;
  private cleanups: (() => void)[] = [];
  private suspended = false;
  private attachCleanups: (() => void)[] = [];
  private nudgeGesture: { id: string; at: number; key: string } | null = null;

  constructor(options: CanvasEngineOptions) {
    const { store, ...rest } = options;
    this.store = store;
    this.options = rest;
    this.modeValue = options.mode ?? "edit";
    this.applyOptions(rest);
    this.agents = new AgentLayer({
      camera: () => this.cameraValue,
      viewport: () => this.viewportSize,
      theme: () => this.themeValue,
      reducedMotion: () => this.reducedMotion,
      locate: (id) => this.locate(id),
      artboardFrame: (id) => this.displayFrame(id) ?? null,
      onAgentClick: (agentId) => this.emitIntent({ type: "agent", agentId }),
    });
    this.motionFx = new Motion({
      reducedMotion: () => this.reducedMotion,
      nodeElement: (id) => this.nodeEls.get(id),
      artboardElement: (id) => this.artboardEls.get(id),
      artboardOf: (id) => this.store.artboardOf(id),
      measure: (id) => this.measure(id),
      frameOf: (id) => {
        const node = this.store.getNode(id);
        return node?.parentId === null ? node.frame : undefined;
      },
      flightLayer: () => this.dom?.flight ?? null,
      requestFrame: () => this.requestFrame(),
    });
    this.interactions = new Interactions(this);
    this.connectStore();
  }

  private connectStore(): void {
    if (this.cleanups.length > 0) return;
    const store = this.store;
    store.setFlushScheduler(() => this.requestFrame());
    this.cleanups.push(
      store.onBeforeApply((ops, origin) =>
        this.motionFx.beforeApply(ops, origin, now()),
      ),
      store.onChange((change) => this.handleChange(change)),
      () => store.setFlushScheduler(null),
    );
  }

  // ---------------------------------------------------------------- options

  setOptions(options: Omit<CanvasEngineOptions, "store">): void {
    const modeChanged =
      options.mode !== undefined && options.mode !== this.modeValue;
    this.options = { ...this.options, ...options };
    this.applyOptions(options);
    if (modeChanged && options.mode) this.setMode(options.mode);
  }

  private applyOptions(options: Omit<CanvasEngineOptions, "store">): void {
    if (options.insets) {
      this.insetsValue = { ...ZERO_INSETS, ...options.insets };
      this.chromeDirty = true;
    }
    if (options.lod) {
      this.lodConfig = { ...DEFAULT_LOD_CONFIG, ...options.lod };
      this.lodDirty = true;
    }
    if (options.motion !== undefined) this.requestFrame();
  }

  get reducedMotion(): boolean {
    const pref = this.options.motion ?? "auto";
    if (pref === "reduced") return true;
    if (pref === "full") return false;
    return this.reducedQuery?.matches ?? false;
  }

  get theme(): CanvasTheme {
    return this.themeValue;
  }

  get insets(): Insets {
    return this.insetsValue;
  }

  /** Read the editor theme colors again, after switching Light and Dark. */
  refreshTheme(): void {
    if (!this.dom) return;
    this.themeValue = readTheme(this.dom.root);
    this.overviewDirty = true;
    this.chromeDirty = true;
    this.requestFrame();
  }

  // ------------------------------------------------------------ attach/DOM

  attach(dom: CanvasDom, initial?: "fit" | Camera | null): void {
    // An engine can be attached again after destroy (React may unmount and
    // remount the same component in development).
    this.connectStore();
    this.dom = dom;
    if (initial !== undefined) this.initialFit = initial;
    this.themeValue = readTheme(dom.root);
    if (typeof matchMedia === "function") {
      this.reducedQuery = matchMedia("(prefers-reduced-motion: reduce)");
      const onMotion = () => this.syncMotionAttr();
      this.reducedQuery.addEventListener("change", onMotion);
      this.attachCleanups.push(() =>
        this.reducedQuery?.removeEventListener("change", onMotion),
      );
    }
    this.syncMotionAttr();
    this.agents.attach(dom.cursors, dom.tags);
    this.interactions.attach(dom.root, dom.world);
    if (typeof ResizeObserver === "function") {
      this.resizeObserver = new ResizeObserver(() => this.measureViewport());
      this.resizeObserver.observe(dom.root);
    }
    // Repaint the overlays when the editor switches Light and Dark.
    if (typeof MutationObserver === "function") {
      const observer = new MutationObserver(() => this.refreshTheme());
      observer.observe(document.documentElement, {
        attributes: true,
        attributeFilter: ["class", "style", "data-theme"],
      });
      this.attachCleanups.push(() => observer.disconnect());
    }
    if (typeof document !== "undefined") {
      const onVisibility = () => this.setSuspended(document.hidden);
      document.addEventListener("visibilitychange", onVisibility);
      this.attachCleanups.push(() =>
        document.removeEventListener("visibilitychange", onVisibility),
      );
    }
    if (typeof document !== "undefined" && document.fonts) {
      const onFonts = () => this.invalidateLayout();
      document.fonts.addEventListener("loadingdone", onFonts);
      this.attachCleanups.push(() =>
        document.fonts.removeEventListener("loadingdone", onFonts),
      );
    }
    this.measureViewport();
    this.applyWorldTransform();
    this.requestFrame();
    if (typeof requestIdleCallback === "function" && this.warmHandle === null)
      this.warmHandle = requestIdleCallback(
        () => {
          this.warmHandle = null;
          this.warmText();
        },
        { timeout: 2000 },
      );
  }

  /**
   * The first time a font and weight is used, the browser looks it up and
   * shapes it, which can hold up that frame. Do it for the canvas's own text
   * (artboard names, badges, agent cursors and tags) while idle, so the
   * first agent to arrive doesn't pay for it.
   */
  private warmText(): void {
    const dom = this.dom;
    if (!dom) return;
    const font = this.themeValue.font;
    const sampleText = "Teal Heron · Writing 0123456789";
    const ctx = dom.chrome.getContext("2d");
    if (ctx) {
      ctx.save();
      for (const f of [
        `${LABEL_FONT_SIZE}px ${font}`,
        `500 11px ${font}`,
        `600 11px ${font}`,
      ]) {
        ctx.font = f;
        ctx.measureText(sampleText);
      }
      ctx.restore();
    }
    const sample = document.createElement("div");
    sample.className = "dl-agent-cursor";
    sample.style.visibility = "hidden";
    sample.innerHTML = `<div class="dl-agent-label"><span class="dl-agent-client">Codex</span><span class="dl-agent-name">Teal Heron</span></div><span class="dl-agent-tag">${sampleText}</span>`;
    dom.cursors.appendChild(sample);
    // Reading a size lays the sample out, which shapes its text.
    void sample.offsetWidth;
    sample.remove();
  }

  detach(): void {
    if (this.warmHandle !== null && typeof cancelIdleCallback === "function")
      cancelIdleCallback(this.warmHandle);
    this.warmHandle = null;
    for (const cleanup of this.attachCleanups) cleanup();
    this.attachCleanups = [];
    if (this.raf) cancelAnimationFrame(this.raf);
    this.raf = 0;
    this.cancelCapture();
    for (const el of this.redrawing) el.style.removeProperty("will-change");
    this.redrawing = [];
    this.interactions.detach();
    this.agents.detach();
    this.motionFx.clear();
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    this.dom = null;
  }

  /** Stop everything and drop listeners on the store. */
  destroy(): void {
    this.detach();
    for (const cleanup of this.cleanups) cleanup();
    this.cleanups = [];
    this.previews.clear();
    this.staleDrawings.clear();
  }

  get root(): HTMLElement | null {
    return this.dom?.root ?? null;
  }

  private syncMotionAttr(): void {
    if (!this.dom) return;
    this.dom.root.dataset.reducedMotion = String(this.reducedMotion);
  }

  private measureViewport(): void {
    const root = this.dom?.root;
    if (!root) return;
    const width = root.clientWidth;
    const height = root.clientHeight;
    const dpr = typeof devicePixelRatio === "number" ? devicePixelRatio : 1;
    if (
      width === this.viewportSize.width &&
      height === this.viewportSize.height &&
      dpr === this.dpr
    ) {
      return;
    }
    this.viewportSize = { width, height };
    this.dpr = dpr;
    for (const canvas of [this.dom?.overview, this.dom?.chrome]) {
      if (!canvas) continue;
      canvas.width = Math.max(1, Math.round(width * dpr));
      canvas.height = Math.max(1, Math.round(height * dpr));
      canvas.style.width = `${width}px`;
      canvas.style.height = `${height}px`;
    }
    if (this.initialFit && width > 0 && height > 0) {
      const initial = this.initialFit;
      this.initialFit = null;
      if (initial === "fit") {
        // The canvas's own first fit, not the person's.
        this.quietNavigation++;
        try {
          this.fitPage({ animate: false });
        } finally {
          this.quietNavigation--;
        }
      } else this.setCamera(initial, { animate: false });
    }
    this.cameraDirty = true;
    this.lodDirty = true;
    this.overviewDirty = true;
    this.chromeDirty = true;
    this.requestFrame();
  }

  get viewport(): Size {
    return this.viewportSize;
  }

  /** Viewport-local point for a client (window) point. */
  clientToViewport(clientX: number, clientY: number): Point {
    const rect = this.dom?.root.getBoundingClientRect();
    return { x: clientX - (rect?.left ?? 0), y: clientY - (rect?.top ?? 0) };
  }

  screenToPage(p: Point): Point {
    const c = this.cameraValue;
    return { x: (p.x - c.x) / c.zoom, y: (p.y - c.y) / c.zoom };
  }

  pageToScreen(p: Point): Point {
    const c = this.cameraValue;
    return { x: p.x * c.zoom + c.x, y: p.y * c.zoom + c.y };
  }

  // ----------------------------------------------------------------- camera

  getCamera = (): Camera => this.cameraValue;

  subscribeCamera = (listener: () => void): (() => void) => {
    this.cameraListeners.add(listener);
    return () => this.cameraListeners.delete(listener);
  };

  /** Move the camera. Animated moves follow the reduced-motion setting. */
  setCamera(camera: Camera, options: { animate?: boolean } = {}): void {
    const target = { ...camera, zoom: clampZoom(camera.zoom) };
    if (options.animate && !this.reducedMotion && this.viewportSize.width > 0) {
      this.cameraAnimation = {
        from: this.cameraValue,
        to: target,
        start: now(),
        duration: CAMERA_ANIMATION_MS,
      };
      this.requestFrame();
      return;
    }
    this.cameraAnimation = null;
    this.writeCamera(target);
  }

  /** Called by direct manipulation: no animation, and following stops. */
  moveCameraDirectly(camera: Camera): void {
    this.cameraAnimation = null;
    const zoom = clampZoom(camera.zoom);
    const kind: UserNavigation =
      zoom === this.cameraValue.zoom ? "pan" : "zoom";
    this.stopFollowing();
    this.writeCamera({ ...camera, zoom });
    this.emitNavigation(kind);
  }

  /**
   * Hears every pan, zoom and selection the person makes, by pointer,
   * wheel, keyboard or the zoom and fit commands, but never the camera
   * moves the canvas makes on its own or that the host asks for with
   * `setCamera` or `scrollIntoView`. Hosts end "follow agent" on it.
   */
  subscribeUserNavigation = (
    listener: (kind: UserNavigation) => void,
  ): (() => void) => {
    this.navigationListeners.add(listener);
    return () => this.navigationListeners.delete(listener);
  };

  private emitNavigation(kind: UserNavigation): void {
    if (this.quietNavigation > 0) return;
    for (const listener of [...this.navigationListeners]) listener(kind);
  }

  /**
   * Marks the person's own input while `run` handles it, so selection
   * changes it makes count as theirs. Used by the canvas's own event
   * handlers.
   */
  asUserInput<T>(run: () => T): T {
    this.userInputDepth++;
    try {
      return run();
    } finally {
      this.userInputDepth--;
    }
  }

  private writeCamera(camera: Camera): void {
    if (camerasEqual(camera, this.cameraValue)) return;
    if (camera.zoom !== this.cameraValue.zoom) {
      this.zoomChangedAt = now();
      this.redrawDirty = true;
      const root = this.dom?.root;
      if (root && root.dataset.sharpZoom !== undefined) {
        delete root.dataset.sharpZoom;
      }
    }
    this.cameraValue = camera;
    this.lastCameraChange = now();
    this.cameraDirty = true;
    this.lodDirty = true;
    this.overviewDirty = true;
    this.chromeDirty = true;
    this.requestFrame();
  }

  panBy(dx: number, dy: number): void {
    this.moveCameraDirectly(panCamera(this.cameraValue, dx, dy));
  }

  /** Zoom keeping the given viewport point still. */
  zoomAt(point: Point, zoom: number): void {
    this.moveCameraDirectly(zoomAtPoint(this.cameraValue, point, zoom));
  }

  private visibleCenter(): Point {
    const area = visibleArea(this.viewportSize, this.insetsValue);
    return { x: area.x + area.width / 2, y: area.y + area.height / 2 };
  }

  zoomTo(zoom: number, options: { animate?: boolean; at?: Point } = {}): void {
    const at = options.at ?? this.visibleCenter();
    const target = zoomAtPoint(this.cameraValue, at, zoom);
    this.stopFollowing();
    this.setCamera(target, { animate: options.animate ?? true });
    this.announce(`Zoom ${Math.round(clampZoom(zoom) * 100)}%`);
    this.emitNavigation("zoom");
  }

  zoomIn(at?: Point): void {
    const base = this.cameraAnimation?.to.zoom ?? this.cameraValue.zoom;
    this.zoomTo(nextZoomStep(base, 1), { at });
  }

  zoomOut(at?: Point): void {
    const base = this.cameraAnimation?.to.zoom ?? this.cameraValue.zoom;
    this.zoomTo(nextZoomStep(base, -1), { at });
  }

  actualSize(): void {
    this.zoomTo(1);
  }

  /** Show every artboard. */
  fitPage(options: { animate?: boolean } = {}): void {
    const bounds = this.store.index.bounds();
    if (!bounds) return;
    this.fitRect(bounds, options);
  }

  /** Show the selection, or the page when nothing is selected. */
  fitSelection(options: { animate?: boolean } = {}): void {
    const rects = this.selection
      .map((id) => this.measure(id) ?? this.locate(id))
      .filter((r): r is Rect => r !== null);
    const bounds = unionRects(rects);
    if (!bounds) {
      this.fitPage(options);
      return;
    }
    this.fitRect(bounds, { ...options, maxZoom: 8 });
  }

  fitRect(
    target: Rect,
    options: { animate?: boolean; maxZoom?: number } = {},
  ): void {
    if (this.viewportSize.width <= 0) return;
    const camera = fitRect(
      target,
      this.viewportSize,
      this.insetsValue,
      48,
      options.maxZoom ?? 4,
    );
    this.stopFollowing();
    this.setCamera(camera, { animate: options.animate ?? true });
    this.announce(`Zoom ${Math.round(camera.zoom * 100)}%`);
    this.emitNavigation("zoom");
  }

  /** Pan the least needed to bring these nodes into view. */
  scrollIntoView(
    ids: readonly NodeId[],
    options: { animate?: boolean } = {},
  ): void {
    const rects = ids
      .map((id) => this.measure(id) ?? this.locate(id))
      .filter((r): r is Rect => r !== null);
    const bounds = unionRects(rects);
    if (!bounds || this.viewportSize.width <= 0) return;
    const camera = revealRect(
      this.cameraValue,
      bounds,
      this.viewportSize,
      this.insetsValue,
    );
    if (camerasEqual(camera, this.cameraValue)) return;
    this.setCamera(camera, { animate: options.animate ?? true });
  }

  private tickCameraAnimation(t: number): void {
    const anim = this.cameraAnimation;
    if (!anim) return;
    const p = Math.min(1, (t - anim.start) / anim.duration);
    const e = delightEase(p);
    // Interpolate zoom in log space so it feels even at every scale.
    const zoom = Math.exp(
      Math.log(anim.from.zoom) +
        (Math.log(anim.to.zoom) - Math.log(anim.from.zoom)) * e,
    );
    // Keep the point that ends up at the viewport center moving in a line.
    const c = this.visibleCenter();
    const fromCenter = {
      x: (c.x - anim.from.x) / anim.from.zoom,
      y: (c.y - anim.from.y) / anim.from.zoom,
    };
    const toCenter = {
      x: (c.x - anim.to.x) / anim.to.zoom,
      y: (c.y - anim.to.y) / anim.to.zoom,
    };
    const center = {
      x: fromCenter.x + (toCenter.x - fromCenter.x) * e,
      y: fromCenter.y + (toCenter.y - fromCenter.y) * e,
    };
    const camera =
      p >= 1
        ? anim.to
        : { zoom, x: c.x - center.x * zoom, y: c.y - center.y * zoom };
    if (p >= 1) this.cameraAnimation = null;
    this.writeCamera(camera);
  }

  private applyWorldTransform(): void {
    const world = this.dom?.world;
    const flight = this.dom?.flight;
    if (!world) return;
    const c = this.cameraValue;
    const transform = `translate3d(${c.x}px, ${c.y}px, 0) scale(${c.zoom})`;
    world.style.transform = transform;
    if (flight) flight.style.transform = transform;
  }

  /**
   * After a zoom settles, redraw text and edges sharp at the new scale.
   *
   * Each artboard is its own layer with a transform hint, so while the zoom
   * moves the browser scales the layers as pictures and zooming stays
   * smooth. Dropping one layer's hint for a frame makes the browser draw that
   * layer again at the new scale. The layer and its contents stay in place,
   * so only the drawing is redone.
   *
   * A few artboards go per frame, the biggest on screen first, until about
   * half a screen of them is redrawn; artboards off screen go together at
   * the end, as they have nothing on screen to draw. So no single frame waits
   * for the whole page to be drawn again. Returns whether more frames are
   * needed.
   */
  private settleRaster(t: number): boolean {
    if (this.redrawing.length > 0) {
      for (const el of this.redrawing) el.style.removeProperty("will-change");
      this.redrawing = [];
      return true;
    }
    if (!this.redrawDirty || !this.dom) return false;
    if (t - this.zoomChangedAt < ZOOM_SETTLE_MS) return true;
    const zoom = this.cameraValue.zoom;
    const view = viewportPageRect(this.cameraValue, this.viewportSize);
    const onScreen: { el: HTMLElement; area: number }[] = [];
    const offScreen: HTMLElement[] = [];
    for (const [id, el] of this.artboardEls) {
      if (this.drawnAt.get(el) === zoom) continue;
      const frame = this.displayFrame(id);
      const area = frame ? overlapArea(frame, view) * zoom * zoom : 0;
      if (area > 0) onScreen.push({ el, area });
      else offScreen.push(el);
    }
    let batch: HTMLElement[];
    if (onScreen.length > 0) {
      onScreen.sort((a, b) => b.area - a.area);
      const budget =
        this.viewportSize.width *
        this.viewportSize.height *
        REDRAW_SCREEN_SHARE;
      batch = [];
      let area = 0;
      for (const item of onScreen) {
        if (batch.length > 0 && area + item.area > budget) continue;
        batch.push(item.el);
        area += item.area;
      }
    } else if (offScreen.length > 0) {
      batch = offScreen;
    } else {
      this.redrawDirty = false;
      // Every mounted artboard is now drawn at this zoom. Tests wait for
      // this before checking that text is sharp.
      this.dom.root.dataset.sharpZoom = String(zoom);
      return false;
    }
    for (const el of batch) {
      // Opacity keeps the layer while its transform hint is off.
      el.style.setProperty("will-change", "opacity");
      this.drawnAt.set(el, zoom);
    }
    this.redrawing = batch;
    this.pending.redrawn += batch.length;
    return true;
  }

  // ------------------------------------------------------------------ mode

  get mode(): CanvasMode {
    return this.modeValue;
  }

  getMode = (): CanvasMode => this.modeValue;

  subscribeMode = (listener: () => void): (() => void) => {
    this.modeListeners.add(listener);
    return () => this.modeListeners.delete(listener);
  };

  /**
   * Edit: the canvas handles the pointer and artboard content is inert.
   * Preview: links, buttons and fields inside artboards work (links don't
   * navigate and forms don't submit). Leaving Preview resets every artboard
   * the person touched, so a typed value or an open menu doesn't stick.
   */
  setMode(mode: CanvasMode): void {
    if (mode === this.modeValue) return;
    const leavingPreview = this.modeValue === "preview";
    this.modeValue = mode;
    this.interactions.cancel();
    if (leavingPreview && this.touchedInPreview.size > 0) {
      for (const id of this.touchedInPreview) {
        this.epochs.set(id, (this.epochs.get(id) ?? 0) + 1);
      }
      this.touchedInPreview.clear();
      this.rebuildDetailEntries();
    }
    if (this.dom) this.dom.root.dataset.mode = mode;
    this.hovered = null;
    this.chromeDirty = true;
    for (const listener of [...this.modeListeners]) listener();
    this.requestFrame();
  }

  /** @internal Called by the pointer handling when Preview content is used. */
  markTouched(artboardId: NodeId): void {
    if (this.modeValue === "preview") this.touchedInPreview.add(artboardId);
  }

  get tool(): CanvasTool {
    return this.toolValue;
  }

  setTool(tool: CanvasTool): void {
    this.toolValue = tool;
    this.interactions.syncCursor();
  }

  // ------------------------------------------------------------- selection

  getSelection = (): readonly NodeId[] => this.selection;

  subscribeSelection = (listener: () => void): (() => void) => {
    this.selectionListeners.add(listener);
    return () => this.selectionListeners.delete(listener);
  };

  isSelected(id: NodeId): boolean {
    return this.selectionSet.has(id);
  }

  setSelection(
    ids: readonly NodeId[],
    options: { reveal?: boolean; announce?: boolean } = {},
  ): void {
    const next: NodeId[] = [];
    const seen = new Set<NodeId>();
    for (const id of ids) {
      if (seen.has(id) || !this.store.has(id)) continue;
      seen.add(id);
      next.push(id);
    }
    if (
      next.length === this.selection.length &&
      next.every((id, i) => id === this.selection[i])
    ) {
      return;
    }
    this.selection = next;
    this.selectionSet = seen;
    this.chromeDirty = true;
    this.lodDirty = true;
    this.requestFrame();
    if (options.reveal) this.scrollIntoView(next);
    if (options.announce !== false) this.announceSelection();
    this.options.onSelectionChange?.(next);
    for (const listener of [...this.selectionListeners]) listener();
    if (this.userInputDepth > 0) this.emitNavigation("select");
  }

  clearSelection(): void {
    this.setSelection([]);
  }

  private announceSelection(): void {
    const n = this.selection.length;
    if (n === 0) {
      this.announce("Selection cleared");
      return;
    }
    if (n > 1) {
      this.announce(`${n} layers selected`);
      return;
    }
    const id = this.selection[0];
    const node = id ? this.store.getNode(id) : undefined;
    if (!node) return;
    const kind =
      node.kind === "artboard"
        ? "artboard"
        : node.kind === "text"
          ? "text"
          : "layer";
    this.announce(`Selected ${node.name}, ${kind}`);
  }

  private announce(text: string): void {
    const live = this.dom?.live;
    if (live) live.textContent = text;
  }

  /** @internal */
  setHover(id: NodeId | null): void {
    if (id === this.hovered) return;
    this.hovered = id;
    this.chromeDirty = true;
    this.requestFrame();
  }

  /** @internal Marquee and snap guides drawn on the overlay. */
  setOverlay(marquee: Rect | null, guides: readonly Guide[]): void {
    this.overlay = { marquee, guides };
    this.chromeDirty = true;
    this.requestFrame();
  }

  // ----------------------------------------------------------------- edits

  newGestureId(): string {
    return `g_${now().toFixed(0)}_${Math.random().toString(36).slice(2, 7)}`;
  }

  createId(): NodeId {
    return (this.options.createId ?? defaultCreateId)();
  }

  /** Apply the person's edit and report it with ops that undo it. */
  commit(
    ops: CanvasOp[],
    label: string,
    gestureId = this.newGestureId(),
  ): void {
    if (ops.length === 0) return;
    const inverse = invertOps(this.store, ops);
    this.store.apply(ops, { kind: "local" });
    this.options.onCommit?.({ ops, inverse, label, gestureId });
  }

  /** @internal Report an edit already applied live during a drag. */
  emitCommit(commit: CanvasCommit): void {
    if (commit.ops.length > 0) this.options.onCommit?.(commit);
  }

  emitIntent(intent: CanvasIntent): void {
    this.options.onIntent?.(intent);
  }

  /** Nudge the selection. Repeated nudges share one undo step. */
  nudge(dx: number, dy: number): void {
    const ids = this.selection.filter((id) => !this.store.getNode(id)?.locked);
    if (ids.length === 0) return;
    const key = ids.join(",");
    const t = now();
    const gesture =
      this.nudgeGesture &&
      this.nudgeGesture.key === key &&
      t - this.nudgeGesture.at < 1000
        ? this.nudgeGesture.id
        : this.newGestureId();
    this.nudgeGesture = { id: gesture, at: t, key };
    const ops: CanvasOp[] = [];
    const flow: NodeId[] = [];
    for (const id of ids) {
      const op = this.moveOp(id, dx, dy, this.positionOf(id));
      if (op) ops.push(op);
      else flow.push(id);
    }
    if (ops.length > 0)
      this.commit(
        ops,
        ops.length === 1 ? "Nudge layer" : "Nudge layers",
        gesture,
      );
    if (flow.length > 0)
      this.emitIntent({ type: "nudge-flow", ids: flow, dx, dy });
  }

  /**
   * Where a node can be moved from: an artboard's frame, or an absolutely
   * positioned element's left and top. Elements in normal flow, flex or
   * grid can't be moved by offset.
   */
  positionOf(
    id: NodeId,
  ):
    | { kind: "artboard"; frame: Rect }
    | { kind: "absolute"; left: number; top: number }
    | null {
    const node = this.store.getNode(id);
    if (!node) return null;
    if (node.parentId === null && node.frame)
      return { kind: "artboard", frame: node.frame };
    const style = node.style;
    if (!style || (style.position !== "absolute" && style.position !== "fixed"))
      return null;
    const left = parsePx(style.left);
    const top = parsePx(style.top);
    if (left === null || top === null) return null;
    return { kind: "absolute", left, top };
  }

  /** The op that moves a node by (dx, dy) from a starting position. */
  moveOp(
    id: NodeId,
    dx: number,
    dy: number,
    start: ReturnType<CanvasEngine["positionOf"]>,
  ): CanvasOp | null {
    const node = this.store.getNode(id);
    if (!node || !start) return null;
    if (start.kind === "artboard") {
      return {
        op: "update",
        id,
        patch: {
          frame: {
            ...start.frame,
            x: Math.round(start.frame.x + dx),
            y: Math.round(start.frame.y + dy),
          },
        },
      };
    }
    return {
      op: "update",
      id,
      patch: {
        style: {
          ...node.style,
          left: Math.round(start.left + dx),
          top: Math.round(start.top + dy),
        },
      },
    };
  }

  isResizable(id: NodeId): boolean {
    const node = this.store.getNode(id);
    if (!node || node.locked) return false;
    if (node.parentId === null) return true;
    return this.positionOf(id) !== null;
  }

  duplicateSelection(): void {
    const ids = this.selection;
    if (ids.length === 0) return;
    const ops: CanvasOp[] = [];
    const copies: NodeId[] = [];
    for (const id of ids) {
      const node = this.store.getNode(id);
      const offset =
        node?.parentId === null && node.frame
          ? { x: node.frame.width + 80, y: 0 }
          : { x: 0, y: 0 };
      const cloned = this.store.cloneOps(id, () => this.createId(), offset);
      if (!cloned) continue;
      ops.push(...cloned.ops);
      copies.push(cloned.rootId);
    }
    this.commit(
      ops,
      copies.length === 1 ? "Duplicate layer" : "Duplicate layers",
    );
    this.setSelection(copies, { reveal: true });
  }

  deleteSelection(): void {
    const ids = this.selection.filter((id) => !this.store.getNode(id)?.locked);
    if (ids.length === 0) return;
    // Deleting a parent deletes its children, so skip selected descendants.
    const top = ids.filter(
      (id) =>
        !ids.some((other) => other !== id && this.store.isAncestor(other, id)),
    );
    this.commit(
      top.map((id) => ({ op: "delete", id }) as CanvasOp),
      top.length === 1 ? "Delete layer" : "Delete layers",
    );
    this.setSelection([]);
  }

  /**
   * Line up the selection's edges or centers. Several layers align to their
   * shared bounds; one layer aligns inside its parent. Layers in flow, flex
   * or grid layout don't move by offset, so they are left alone.
   */
  alignSelection(edge: AlignEdge): void {
    const items = this.movableSelection();
    if (items.length === 0) return;
    let bounds: Rect | null = null;
    if (items.length === 1) {
      const parentId = this.store.getNode(items[0]?.id ?? "")?.parentId;
      bounds = parentId ? this.locate(parentId) : null;
    } else {
      bounds = unionRects(items.map((item) => item.rect));
    }
    if (!bounds) return;
    const ops: CanvasOp[] = [];
    for (const item of items) {
      const r = item.rect;
      let dx = 0;
      let dy = 0;
      if (edge === "left") dx = bounds.x - r.x;
      else if (edge === "right") dx = bounds.x + bounds.width - (r.x + r.width);
      else if (edge === "hcenter")
        dx = bounds.x + bounds.width / 2 - (r.x + r.width / 2);
      else if (edge === "top") dy = bounds.y - r.y;
      else if (edge === "bottom")
        dy = bounds.y + bounds.height - (r.y + r.height);
      else dy = bounds.y + bounds.height / 2 - (r.y + r.height / 2);
      if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) continue;
      const op = this.moveOp(item.id, dx, dy, item.start);
      if (op) ops.push(op);
    }
    this.commit(ops, items.length === 1 ? "Align layer" : "Align layers");
  }

  /** Space three or more selected layers evenly between the outer two. */
  distributeSelection(axis: "horizontal" | "vertical"): void {
    const items = this.movableSelection();
    if (items.length < 3) return;
    const horizontal = axis === "horizontal";
    const pos = (r: Rect) => (horizontal ? r.x : r.y);
    const size = (r: Rect) => (horizontal ? r.width : r.height);
    const sorted = [...items].sort((a, b) => pos(a.rect) - pos(b.rect));
    const first = sorted[0];
    const last = sorted[sorted.length - 1];
    if (!first || !last) return;
    const start = pos(first.rect);
    const end = pos(last.rect) + size(last.rect);
    const total = sorted.reduce((sum, item) => sum + size(item.rect), 0);
    const gap = (end - start - total) / (sorted.length - 1);
    const ops: CanvasOp[] = [];
    let cursor = start;
    for (const item of sorted) {
      const delta = cursor - pos(item.rect);
      if (Math.abs(delta) >= 0.5) {
        const op = this.moveOp(
          item.id,
          horizontal ? delta : 0,
          horizontal ? 0 : delta,
          item.start,
        );
        if (op) ops.push(op);
      }
      cursor += size(item.rect) + gap;
    }
    this.commit(ops, "Distribute layers");
  }

  /** Selected layers that can move by offset, with their page rects. */
  private movableSelection(): {
    id: NodeId;
    rect: Rect;
    start: NonNullable<ReturnType<CanvasEngine["positionOf"]>>;
  }[] {
    const out: {
      id: NodeId;
      rect: Rect;
      start: NonNullable<ReturnType<CanvasEngine["positionOf"]>>;
    }[] = [];
    for (const id of this.selection) {
      if (this.store.getNode(id)?.locked) continue;
      const start = this.positionOf(id);
      if (!start) continue;
      const rect = start.kind === "artboard" ? start.frame : this.locate(id);
      if (rect) out.push({ id, rect, start });
    }
    return out;
  }

  // ---------------------------------------------------------------- agents

  setAgents(agents: readonly AgentPresence[]): void {
    this.agents.setAll(agents, now());
    this.requestFrame();
  }

  updateAgent(agent: AgentPresence): void {
    this.agents.update(agent, now());
    this.requestFrame();
  }

  removeAgent(id: string): void {
    this.agents.remove(id);
    if (this.following === id) this.stopFollowing();
    this.requestFrame();
  }

  /**
   * Keep the camera on where an agent works. Any pan, zoom or selection by
   * the person stops following.
   */
  followAgent(agentId: string | null): void {
    if (this.following === agentId) return;
    this.following = agentId;
    this.followMovedAt = 0;
    for (const listener of [...this.followListeners]) listener();
    this.requestFrame();
  }

  stopFollowing(): void {
    if (this.following !== null) this.followAgent(null);
  }

  getFollowing = (): string | null => this.following;

  subscribeFollow = (listener: () => void): (() => void) => {
    this.followListeners.add(listener);
    return () => this.followListeners.delete(listener);
  };

  private followTick(t: number): void {
    if (!this.following || this.cameraAnimation || t - this.followMovedAt < 700)
      return;
    const agent = this.agents.list().find((a) => a.id === this.following);
    if (!agent) return;
    const target =
      (agent.nodeId ? this.locate(agent.nodeId) : null) ??
      (agent.artboardId ? (this.displayFrame(agent.artboardId) ?? null) : null);
    if (!target) return;
    const area = visibleArea(this.viewportSize, this.insetsValue);
    const screen = {
      x: target.x * this.cameraValue.zoom + this.cameraValue.x,
      y: target.y * this.cameraValue.zoom + this.cameraValue.y,
      width: target.width * this.cameraValue.zoom,
      height: target.height * this.cameraValue.zoom,
    };
    if (
      rectsIntersect(screen, {
        ...area,
        x: area.x + 40,
        y: area.y + 40,
        width: area.width - 80,
        height: area.height - 80,
      })
    ) {
      return;
    }
    this.followMovedAt = t;
    const artboard = agent.artboardId
      ? this.displayFrame(agent.artboardId)
      : undefined;
    if (artboard && artboard.width * this.cameraValue.zoom > area.width) {
      this.setCamera(
        revealRect(
          this.cameraValue,
          target,
          this.viewportSize,
          this.insetsValue,
        ),
        {
          animate: true,
        },
      );
    } else if (artboard) {
      const fit = fitRect(
        artboard,
        this.viewportSize,
        this.insetsValue,
        64,
        this.cameraValue.zoom,
      );
      this.setCamera(fit, { animate: true });
    }
  }

  // ------------------------------------------------------- remote arrivals

  /**
   * Keeps the layers that `actorId`'s next changes add hidden until the
   * returned function is called, or `maxMs` passes. The layers are laid out
   * at once, so `measure` can find them, but they only fade in on release.
   * Hosts use it to let an agent's cursor reach a new layer before the
   * layer appears. Does nothing with reduced motion.
   */
  holdArrivals(actorId: string, maxMs?: number): () => void {
    return this.motionFx.hold(actorId, maxMs);
  }

  /** Whether a node is drawn in full on the canvas right now. */
  isDrawn(id: NodeId): boolean {
    const node = this.store.getNode(id);
    if (!node) return false;
    if (node.parentId === null) return this.artboardEls.has(id);
    return this.nodeEls.get(id)?.isConnected ?? false;
  }

  // ------------------------------------------------------------ geometry

  /** An artboard's frame as drawn now, mid-slide or not. */
  displayFrame(id: NodeId): Rect | undefined {
    const node = this.store.getNode(id);
    if (!node || node.parentId !== null) return undefined;
    return (
      this.motionFx.artboardFrame(id, this.frameTime || now()) ?? node.frame
    );
  }

  /**
   * A node's page rect, read from layout when it's mounted. Artboards give
   * their frame. Unmounted nodes give null.
   */
  measure = (id: NodeId): Rect | null => {
    const node = this.store.getNode(id);
    if (!node) return null;
    if (node.parentId === null) return this.displayFrame(id) ?? null;
    if (this.measuredVersion !== this.layoutVersion) {
      this.measureCache.clear();
      this.measuredVersion = this.layoutVersion;
    }
    let rel = this.measureCache.get(id);
    const artboardId = this.store.artboardOf(id);
    if (rel === undefined) {
      const el = this.nodeEls.get(id);
      const artboardEl = artboardId
        ? this.artboardEls.get(artboardId)
        : undefined;
      rel =
        el && artboardEl && el.isConnected
          ? measureInArtboard(el, artboardEl, this.cameraValue.zoom)
          : null;
      this.measureCache.set(id, rel);
    }
    if (!rel || !artboardId) return null;
    const frame = this.displayFrame(artboardId);
    return frame ? translateRect(rel, frame.x, frame.y) : null;
  };

  /** A node's page rect if mounted, otherwise its artboard's frame. */
  locate(id: NodeId): Rect | null {
    const measured = this.measure(id);
    if (measured) return measured;
    const artboardId = this.store.artboardOf(id);
    return artboardId ? (this.displayFrame(artboardId) ?? null) : null;
  }

  invalidateLayout(): void {
    this.layoutVersion++;
    this.chromeDirty = true;
    this.requestFrame();
  }

  /**
   * Tell the canvas that nodes draw differently though their records did
   * not change, as when an instance's drawing or the stylesheet behind it
   * changes. Give the nodes that changed, or nothing for every artboard. It
   * measures again and retakes those artboards' pictures: mounted ones now,
   * the others when they next mount. A picture counts as out of date until
   * one taken after this call replaces it.
   */
  refreshDrawing(nodes?: Iterable<NodeId>): void {
    const artboards = new Set<NodeId>();
    if (nodes) {
      for (const id of nodes) {
        const artboardId = this.store.artboardOf(id);
        if (artboardId) artboards.add(artboardId);
      }
    } else {
      for (const id of this.previews.ids()) artboards.add(id);
      for (const id of this.readyAt.keys()) artboards.add(id);
    }
    for (const id of artboards) {
      this.staleDrawings.add(id);
      // A picture already being taken may predate the change.
      if (this.capture?.id === id) this.capture = null;
      if (this.readyAt.has(id)) this.captureQueue.add(id);
    }
    if (artboards.size === 0) return;
    this.overviewDirty = true;
    this.invalidateLayout();
  }

  /** The topmost artboard under a viewport point. */
  artboardAt(point: Point): NodeId | null {
    const page = this.screenToPage(point);
    const slop = 0.5 / this.cameraValue.zoom;
    const ids = this.store.index.query({
      x: page.x - slop,
      y: page.y - slop,
      width: slop * 2,
      height: slop * 2,
    });
    let best: NodeId | null = null;
    let bestZ = -1;
    for (const id of ids) {
      const frame = this.displayFrame(id);
      if (!frame || !rectContainsPoint(frame, page)) continue;
      const z = this.store.zIndexOf(id);
      if (z > bestZ) {
        bestZ = z;
        best = id;
      }
    }
    return best;
  }

  /** What's under a viewport point: the artboard and the layers inside it. */
  hitTest(point: Point): HitResult {
    const artboardId = this.artboardAt(point);
    if (!artboardId) return { artboardId: null, path: [] };
    const artboardNode = this.store.getNode(artboardId);
    if (artboardNode?.locked) return { artboardId, path: [] };
    const path: NodeId[] = [artboardId];
    const el = this.artboardEls.get(artboardId);
    if (el && this.readyAt.has(artboardId)) {
      const rootRect = this.dom?.root.getBoundingClientRect();
      const inner = hitTestPath(
        el,
        point.x + (rootRect?.left ?? 0),
        point.y + (rootRect?.top ?? 0),
      );
      for (const id of inner) {
        const node = this.store.getNode(id);
        if (!node || node.locked) break;
        path.push(id);
      }
    }
    return { artboardId, path };
  }

  labelAt(point: Point): NodeId | null {
    for (let i = this.labelHits.length - 1; i >= 0; i--) {
      const hit = this.labelHits[i];
      if (!hit) continue;
      if (
        point.x >= hit.x &&
        point.x <= hit.x + hit.width &&
        point.y >= hit.y &&
        point.y <= hit.y + hit.height
      ) {
        return hit.id;
      }
    }
    return null;
  }

  /** The resize handle under a viewport point, for a single selection. */
  handleAt(point: Point): { id: NodeId; handle: ResizeHandle } | null {
    if (this.selection.length !== 1 || this.modeValue !== "edit") return null;
    const id = this.selection[0];
    if (!id || !this.isResizable(id)) return null;
    const r = this.measure(id);
    if (!r) return null;
    const c = this.cameraValue;
    const screen = {
      x: r.x * c.zoom + c.x,
      y: r.y * c.zoom + c.y,
      width: r.width * c.zoom,
      height: r.height * c.zoom,
    };
    const handle = handleAt(screen, point.x, point.y, 6);
    return handle ? { id, handle } : null;
  }

  // ------------------------------------------------------ store changes

  private handleChange(change: StoreChange): void {
    const t = now();
    this.layoutVersion++;
    this.chromeDirty = true;
    if (change.structure) {
      this.lodDirty = true;
      this.overviewDirty = true;
    }
    for (const id of change.artboards) {
      if (this.readyAt.has(id)) this.captureQueue.add(id);
    }
    if (change.artboards.size > 0) this.overviewDirty = true;
    // Forget selection of removed nodes.
    if (this.selection.some((id) => !this.store.has(id))) {
      this.setSelection(
        this.selection.filter((id) => this.store.has(id)),
        { announce: false },
      );
    }
    if (this.hovered && !this.store.has(this.hovered)) this.hovered = null;
    for (const id of [...this.detailSet]) {
      if (!this.store.has(id)) this.lodDirty = true;
    }
    const origin = change.origin;
    if (origin.kind === "remote") {
      const agentId = origin.agentId;
      if (agentId) {
        const written: NodeId[] = [];
        for (const op of change.ops) {
          if (op.op === "insert") written.push(op.node.id);
          else if (op.op === "update" || op.op === "move") written.push(op.id);
          else this.agents.forgetNode(op.id);
        }
        this.agents.recordWrites(
          agentId,
          written,
          (id) => this.store.artboardOf(id),
          t,
        );
      }
      this.motionFx.afterApply(change.insertedRoots, origin, t);
    }
    this.requestFrame();
  }

  /**
   * While the tab is hidden, release every mounted artboard and its decoded
   * images, and stop drawing. Everything comes back when the tab is shown.
   */
  setSuspended(suspended: boolean): void {
    if (suspended === this.suspended) return;
    this.suspended = suspended;
    this.lodDirty = true;
    if (suspended) {
      this.cancelCapture();
      if (this.dom) this.plan(now());
    } else {
      this.overviewDirty = true;
      this.chromeDirty = true;
      this.requestFrame();
    }
  }

  // ----------------------------------------------------- rendering hooks

  getDetail = (): readonly DetailEntry[] => this.detailEntries;

  subscribeDetail = (listener: () => void): (() => void) => {
    this.detailListeners.add(listener);
    return () => this.detailListeners.delete(listener);
  };

  getReveal(artboardId: NodeId): ArtboardReveal | null {
    return this.reveals.get(artboardId) ?? null;
  }

  /** @internal Called by the artboard component's ref. */
  registerArtboard(id: NodeId, el: HTMLElement): () => void {
    this.artboardEls.set(id, el);
    // Its layer is first drawn at the zoom of the frame it mounts in.
    this.drawnAt.set(el, this.cameraValue.zoom);
    // A fresh mount waits hidden until its content is in, then fades in.
    this.readyAt.delete(id);
    el.dataset.pending = "";
    this.layoutVersion++;
    this.requestFrame();
    return () => {
      if (this.artboardEls.get(id) === el) {
        this.artboardEls.delete(id);
        this.readyAt.delete(id);
      }
      this.layoutVersion++;
      this.overviewDirty = true;
      this.requestFrame();
    };
  }

  /** @internal Called by each node component's ref. */
  registerNode(id: NodeId, el: HTMLElement | SVGElement): () => void {
    // SVG shapes share the HTML element API the engine uses (style, dataset,
    // animate); measuring checks the real type.
    this.nodeEls.set(id, el as HTMLElement);
    // A layer measured before it mounted must be measured again.
    this.layoutVersion++;
    return () => {
      if (this.nodeEls.get(id) === el) this.nodeEls.delete(id);
      this.layoutVersion++;
    };
  }

  private rebuildDetailEntries(): void {
    const ids = [...this.detailSet].sort(
      (a, b) => this.store.zIndexOf(a) - this.store.zIndexOf(b),
    );
    this.detailEntries = ids.map((id) => ({
      id,
      key: `${id}:${this.epochs.get(id) ?? 0}`,
    }));
    for (const listener of [...this.detailListeners]) listener();
  }

  private selectedArtboards(): Set<NodeId> {
    const out = new Set<NodeId>();
    for (const id of this.selection) {
      const artboard = this.store.artboardOf(id);
      if (artboard) out.add(artboard);
    }
    return out;
  }

  private plan(t: number): void {
    this.lodDirty = false;
    if (this.viewportSize.width <= 0 || !this.dom) return;
    const area = keepArea(this.cameraValue, this.viewportSize, this.lodConfig);
    const selected = this.selectedArtboards();
    const candidates = this.store.index.query(area).flatMap((id) => {
      const frame = this.store.getFrame(id);
      return frame
        ? [
            {
              id,
              frame,
              nodeCount: this.store.nodeCount(id),
              selected: selected.has(id),
            },
          ]
        : [];
    });
    const moving = t - this.lastCameraChange < 150 || this.interactions.panning;
    const plan = planDetail({
      camera: this.cameraValue,
      viewport: this.viewportSize,
      candidates,
      mounted: this.detailSet,
      moving,
      config: this.lodConfig,
    });
    // A hidden tab keeps no artboard DOM at all.
    const detail = this.suspended ? new Set<NodeId>() : plan.detail;
    this.deferred = this.suspended ? 0 : plan.deferred;
    let changed = detail.size !== this.detailSet.size;
    if (!changed)
      for (const id of detail) if (!this.detailSet.has(id)) changed = true;
    if (!changed) return;
    for (const id of this.detailSet) {
      if (detail.has(id)) continue;
      this.pending.unmounted++;
      this.reveals.delete(id);
      this.revealScheduler.remove(id);
      this.readyAt.delete(id);
      this.captureQueue.delete(id);
      if (this.capture?.id === id) this.capture = null;
    }
    for (const id of detail) {
      if (this.detailSet.has(id)) continue;
      this.pending.mounted++;
      // A new key per mount, so a quick leave and return still remounts
      // the artboard with its new reveal.
      this.epochs.set(id, (this.epochs.get(id) ?? 0) + 1);
      const order = this.store.subtreeBreadthFirst(id);
      if (order.length > 1) {
        const reveal = new ArtboardReveal(
          id,
          order,
          (nodeId) => this.store.getNode(nodeId)?.parentId ?? null,
          1,
        );
        this.reveals.set(id, reveal);
        this.revealScheduler.add(reveal);
      }
    }
    this.detailSet = detail;
    this.overviewDirty = true;
    this.chromeDirty = true;
    this.rebuildDetailEntries();
  }

  /** Reveal order: selected first, then nearest the viewport center. */
  private revealPriority = (id: NodeId): number => {
    const frame = this.store.getFrame(id);
    if (!frame) return 1e12;
    const c = this.cameraValue;
    const cx = (this.viewportSize.width / 2 - c.x) / c.zoom;
    const cy = (this.viewportSize.height / 2 - c.y) / c.zoom;
    const dx = Math.max(frame.x - cx, 0, cx - (frame.x + frame.width));
    const dy = Math.max(frame.y - cy, 0, cy - (frame.y + frame.height));
    const selected = this.selection.some(
      (s) => this.store.artboardOf(s) === id,
    );
    return (selected ? -1e9 : 0) + Math.hypot(dx, dy);
  };

  /** Artboards that became fully mounted fade in over their picture. */
  private markReady(t: number): boolean {
    let fading = false;
    for (const id of this.detailSet) {
      const at = this.readyAt.get(id);
      if (at !== undefined) {
        if (t - at < FADE_IN_MS + 40) fading = true;
        continue;
      }
      const el = this.artboardEls.get(id);
      if (!el) continue;
      const reveal = this.reveals.get(id);
      if (reveal && !reveal.complete) continue;
      this.readyAt.set(id, t);
      el.removeAttribute("data-pending");
      this.overviewDirty = true;
      this.chromeDirty = true;
      this.layoutVersion++;
      const preview = this.previews.peek(id);
      if (
        this.staleDrawings.has(id) ||
        !preview ||
        preview.version !== this.store.artboardVersion(id)
      )
        this.captureQueue.add(id);
      fading = true;
    }
    return fading;
  }

  // ------------------------------------------------------------- previews

  private scheduleCapture(): void {
    if (
      this.captureHandle !== null ||
      (!this.capture && this.captureQueue.size === 0)
    )
      return;
    const run = (deadline?: IdleDeadline) => {
      this.captureHandle = null;
      this.runCapture(deadline);
    };
    if (typeof requestIdleCallback === "function") {
      this.captureHandle = requestIdleCallback(run, { timeout: 1500 });
    } else {
      this.captureHandle = window.setTimeout(() => run(), 120);
    }
  }

  private cancelCapture(): void {
    if (this.captureHandle === null) return;
    if (typeof cancelIdleCallback === "function")
      cancelIdleCallback(this.captureHandle);
    else clearTimeout(this.captureHandle);
    this.captureHandle = null;
  }

  private runCapture(deadline?: IdleDeadline): void {
    const t = now();
    // Never compete with a moving camera or a running reveal.
    if (
      t - this.lastCameraChange < 300 ||
      this.revealScheduler.pending ||
      this.interactions.active
    ) {
      this.scheduleCapture();
      return;
    }
    const budget = Math.min(8, deadline ? deadline.timeRemaining() : 6);
    const until = t + Math.max(2, budget);
    try {
      this.captureSlice(until);
    } finally {
      this.pending.captureMs += now() - t;
    }
    this.scheduleCapture();
  }

  private captureSlice(until: number): void {
    while (now() < until) {
      if (!this.capture) {
        const next = this.captureQueue.values().next();
        if (next.done) break;
        const id = next.value;
        this.captureQueue.delete(id);
        const el = this.artboardEls.get(id);
        const frame = this.store.getFrame(id);
        if (!el || !frame || !this.readyAt.has(id)) continue;
        this.capture = {
          id,
          version: this.store.artboardVersion(id),
          gen: captureDisplayList(el, {
            width: frame.width,
            height: frame.height,
          }),
        };
      }
      const capture = this.capture;
      const step = capture.gen.next();
      if (!step.done) continue;
      this.capture = null;
      const frame = this.store.getFrame(capture.id);
      if (
        !frame ||
        this.store.artboardVersion(capture.id) !== capture.version
      ) {
        if (this.readyAt.has(capture.id)) this.captureQueue.add(capture.id);
        continue;
      }
      const background = this.artboardEls.get(capture.id)
        ? getComputedStyle(this.artboardEls.get(capture.id) as HTMLElement)
            .backgroundColor
        : undefined;
      const entry = rasterize(step.value, frame, capture.version, now(), {
        background:
          background && background !== "rgba(0, 0, 0, 0)"
            ? background
            : "#ffffff",
      });
      if (entry) {
        this.previews.set(capture.id, entry);
        this.staleDrawings.delete(capture.id);
        this.overviewDirty = true;
      }
    }
  }

  // ---------------------------------------------------------------- frame

  requestFrame = (): void => {
    if (!this.dom) {
      queueMicrotask(this.store.flush);
      return;
    }
    if (this.raf) return;
    this.raf = requestAnimationFrame(this.frame);
  };

  private frame = (t: number): void => {
    this.raf = 0;
    if (!this.dom) return;
    const start = now();
    this.frameTime = t;
    const interval = this.lastFrameAt > 0 ? t - this.lastFrameAt : 0;
    this.lastFrameAt = t;

    this.interactions.frame(t);
    this.tickCameraAnimation(t);
    this.followTick(t);
    this.flushedAt = now();
    this.store.flush();
    const moved = this.motionFx.tick(t).length;
    if (moved > 0) {
      this.pending.motions += moved;
      this.overviewDirty = true;
      this.chromeDirty = true;
    }
    if (this.cameraDirty) {
      this.cameraDirty = false;
      this.applyWorldTransform();
      if (!this.cameraNotifyPending && this.cameraListeners.size > 0) {
        this.cameraNotifyPending = true;
      }
    }
    if (this.lodDirty || this.deferred > 0) this.plan(t);
    if (this.revealScheduler.pending) {
      const moving = t - this.lastCameraChange < 150;
      const revealed = this.revealScheduler.tick(
        this.revealPriority,
        moving ? 0.5 : 1,
      );
      if (revealed > 0) {
        this.pending.revealed += revealed;
        this.layoutVersion++;
        this.chromeDirty = true;
      }
    }
    // React renders what changed above in a microtask queued before this
    // one, so the overlays below are drawn against the new DOM.
    queueMicrotask(() => this.paint(t, start, interval));
  };

  private paint(t: number, start: number, interval: number): void {
    if (!this.dom) return;
    this.motionFx.settle(this.flushedAt, t);
    const fading = this.markReady(t);
    this.agents.frame(t);
    const agentsBusy = this.agents.animating(t);
    if (this.overviewDirty || fading || this.motionFx.busy) {
      this.overviewDirty = false;
      this.paintOverview(t);
    }
    if (
      this.chromeDirty ||
      agentsBusy ||
      this.motionFx.busy ||
      this.interactions.active
    ) {
      this.chromeDirty = false;
      this.paintChrome(t);
    }
    if (this.cameraNotifyPending) {
      this.cameraNotifyPending = false;
      for (const listener of [...this.cameraListeners]) listener();
    }
    const rasterPending = this.settleRaster(t);
    const work = now() - start;
    this.recordNote(t, work);
    if (interval > 0) {
      this.recordFrame(interval, work);
      if (this.revealScheduler.pending)
        this.revealScheduler.observeFrame(interval);
    }
    if (this.captureQueue.size > 0 || this.capture) this.scheduleCapture();
    const more =
      this.cameraAnimation !== null ||
      this.revealScheduler.pending ||
      this.deferred > 0 ||
      fading ||
      agentsBusy ||
      this.motionFx.busy ||
      rasterPending ||
      this.interactions.active ||
      this.lodDirty ||
      t - this.lastCameraChange < 200 ||
      this.following !== null;
    if (more) this.requestFrame();
  }

  private overviewIds(): NodeId[] {
    const view = {
      x: -this.cameraValue.x / this.cameraValue.zoom,
      y: -this.cameraValue.y / this.cameraValue.zoom,
      width: this.viewportSize.width / this.cameraValue.zoom,
      height: this.viewportSize.height / this.cameraValue.zoom,
    };
    const ids = this.store.index.query(view);
    ids.sort((a, b) => this.store.zIndexOf(a) - this.store.zIndexOf(b));
    return ids;
  }

  private paintOverview(t: number): void {
    const canvas = this.dom?.overview;
    const ctx = canvas?.getContext("2d");
    if (!ctx) return;
    const items: OverviewItem[] = [];
    for (const id of this.overviewIds()) {
      const ready = this.readyAt.get(id);
      // Mounted artboards are drawn by the DOM once they have faded in.
      if (
        ready !== undefined &&
        (this.reducedMotion || t - ready > FADE_IN_MS + 20)
      )
        continue;
      const frame = this.displayFrame(id);
      if (!frame) continue;
      items.push({
        id,
        frame,
        alpha: this.motionFx.artboardAlpha(id, t),
        preview: this.previews.get(id, t),
      });
    }
    drawOverview(
      ctx,
      this.dpr,
      this.viewportSize,
      this.cameraValue,
      this.themeValue,
      items,
    );
  }

  private paintChrome(t: number): void {
    const canvas = this.dom?.chrome;
    const ctx = canvas?.getContext("2d");
    if (!ctx) return;
    const edit = this.modeValue === "edit";
    const artboards: ArtboardChrome[] = [];
    for (const id of this.overviewIds()) {
      const node = this.store.getNode(id);
      const frame = this.displayFrame(id);
      if (!node || !frame) continue;
      artboards.push({
        id,
        frame,
        name: node.name,
        selected: edit && this.selectionSet.has(id),
        tagWidth: this.agents.tagWidth(id),
      });
    }
    const selection: Rect[] = [];
    if (edit) {
      for (const id of this.selection) {
        const r = this.measure(id);
        if (r) selection.push(r);
      }
    }
    let handlesFor: Rect | null = null;
    let badge: { text: string; rect: Rect } | null = null;
    let bounds: Rect | null = null;
    if (edit && selection.length > 0) {
      bounds = unionRects(selection);
      if (bounds) {
        badge = {
          text: `${Math.round(bounds.width)} × ${Math.round(bounds.height)}`,
          rect: bounds,
        };
      }
      const single =
        this.selection.length === 1 ? this.selection[0] : undefined;
      if (single && this.isResizable(single)) handlesFor = selection[0] ?? null;
    }
    const hover =
      edit && this.hovered && !this.selectionSet.has(this.hovered)
        ? this.measure(this.hovered)
        : null;
    const writes: WriteChrome[] = [];
    for (const outline of this.agents.outlines(t)) {
      const rect = this.measure(outline.nodeId);
      if (!rect) continue;
      writes.push({
        rect,
        color: outline.color,
        alpha: outline.alpha,
        dashed: outline.dashed,
      });
    }
    this.labelHits = drawChrome(ctx, {
      camera: this.cameraValue,
      viewport: this.viewportSize,
      theme: this.themeValue,
      dpr: this.dpr,
      artboards,
      labels: true,
      hover,
      selection,
      selectionBounds: selection.length > 1 ? bounds : null,
      handlesFor,
      badge,
      marquee: edit ? this.overlay.marquee : null,
      guides: edit ? this.overlay.guides : [],
      writes,
    });
  }

  // ---------------------------------------------------------------- stats

  private recordFrame(interval: number, work: number): void {
    this.intervals[this.statIndex] = interval;
    this.works[this.statIndex] = work;
    this.statIndex = (this.statIndex + 1) % STATS_SIZE;
    this.statCount = Math.min(STATS_SIZE, this.statCount + 1);
  }

  private recordNote(t: number, workMs: number): void {
    const p = this.pending;
    // Reuse the ring's objects once it is full, so a frame allocates nothing.
    let note = this.notes[this.noteIndex];
    if (!note) {
      note = { ...p, t, workMs };
      this.notes.push(note);
    } else {
      note.t = t;
      note.workMs = workMs;
      note.mounted = p.mounted;
      note.unmounted = p.unmounted;
      note.revealed = p.revealed;
      note.captureMs = p.captureMs;
      note.redrawn = p.redrawn;
      note.motions = p.motions;
    }
    this.noteIndex = (this.noteIndex + 1) % NOTES_SIZE;
    p.mounted = 0;
    p.unmounted = 0;
    p.revealed = 0;
    p.captureMs = 0;
    p.redrawn = 0;
    p.motions = 0;
  }

  /**
   * The engine's notes on its recent frames, oldest first: what it mounted,
   * revealed, captured and animated in each. Pass `since` to get only the
   * frames after that time. For diagnostics and the benchmark; a host has no
   * need for it.
   */
  recentFrames(since = Number.NEGATIVE_INFINITY): FrameNote[] {
    const ordered =
      this.notes.length < NOTES_SIZE
        ? this.notes
        : [
            ...this.notes.slice(this.noteIndex),
            ...this.notes.slice(0, this.noteIndex),
          ];
    // Copies: the ring's objects are reused for later frames.
    return ordered
      .filter((note) => note.t > since)
      .map((note) => ({ ...note }));
  }

  resetStats(): void {
    this.statCount = 0;
    this.statIndex = 0;
  }

  getStats(): CanvasStats {
    const n = this.statCount;
    const intervals = this.intervals.slice(0, n).sort();
    const works = this.works.slice(0, n).sort();
    let slow = 0;
    for (let i = 0; i < n; i++) if ((intervals[i] ?? 0) > 16.7 + 1) slow++;
    let revealing = 0;
    for (const reveal of this.reveals.values())
      if (!reveal.complete) revealing++;
    return {
      frames: n,
      frameP50: percentile(intervals, 0.5),
      frameP95: percentile(intervals, 0.95),
      frameP99: percentile(intervals, 0.99),
      frameMax: n > 0 ? (intervals[n - 1] ?? 0) : 0,
      slowFrameShare: n > 0 ? slow / n : 0,
      workP50: percentile(works, 0.5),
      workP95: percentile(works, 0.95),
      workMax: n > 0 ? (works[n - 1] ?? 0) : 0,
      zoom: this.cameraValue.zoom,
      artboards: this.store.getArtboardIds().length,
      totalNodes: this.store.totalNodeCount(),
      mountedArtboards: this.detailSet.size,
      revealingArtboards: revealing,
      mountedNodes: this.nodeEls.size + this.artboardEls.size,
      deferredArtboards: this.deferred,
      previews: this.previews.count,
      previewBytes: this.previews.bytes,
      revealBudget: Math.round(this.revealScheduler.frameBudget),
    };
  }

  /** True when nothing is mounting, animating or waiting to mount. */
  get settled(): boolean {
    return (
      !this.revealScheduler.pending &&
      this.deferred === 0 &&
      !this.lodDirty &&
      this.cameraAnimation === null &&
      !this.motionFx.busy
    );
  }
}

function parsePx(value: unknown): number | null {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value !== "string") return null;
  const m = /^\s*(-?\d+(?:\.\d+)?)(px)?\s*$/.exec(value);
  return m?.[1] ? Number.parseFloat(m[1]) : null;
}
