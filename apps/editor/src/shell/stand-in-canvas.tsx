import { trackKeyboardFocus } from "@delight/canvas";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ArtboardSummary, Collaborator, ShellData } from "@/data/model";
import { findNode } from "@/data/stand-in";
import { cn } from "@/lib/utils";
import { AGENT_BORDER, isWorking } from "@/shell/agent-identity";
import { AgentCursor, AgentTag, layoutAgentTags } from "@/shell/agent-overlays";
import {
  type CanvasController,
  type CanvasInsets,
  type CanvasSlotProps,
  nextZoomStep,
} from "@/shell/canvas-contract";
import { prefersReducedMotion } from "@/shell/preferences";
import { ArtboardContent } from "@/shell/stand-in-artboards";
import {
  boundsOf,
  centerOf,
  fitView,
  interpolateView,
  keepCenter,
  type Rect,
  type Size,
  type View,
  visibleRect,
  zoomAt,
} from "@/shell/viewport";

/**
 * A stand-in for the canvas engine. It fills the canvas slot with the same
 * props the real engine takes, so the shell can be built and reviewed on
 * its own: artboards from stand-in data, smooth pan and zoom, selection,
 * and agent overlays.
 *
 * The world moves with a single CSS transform that is written straight to
 * the DOM once per frame, so panning and zooming never re-render React.
 */

export interface StandInCanvasProps extends CanvasSlotProps {
  data: ShellData;
  /** Clicking an agent's tag on an artboard. */
  onAgentClick?(agentId: string): void;
}

const FIT_PADDING = 64;
const GLIDE_MS = 280;
const WRITE_STEP_MS = 1100;
const DRAG_SLOP = 5;

type Point = { x: number; y: number };

function frame(run: FrameRequestCallback): number {
  if (typeof requestAnimationFrame === "function") {
    return requestAnimationFrame(run);
  }
  return window.setTimeout(() => run(performance.now()), 16);
}

function cancelFrame(id: number): void {
  if (typeof cancelAnimationFrame === "function") cancelAnimationFrame(id);
  else window.clearTimeout(id);
}

/** The world rect of an element inside the world layer, in world pixels. */
function worldRectOf(element: HTMLElement, world: HTMLElement): Rect {
  let x = 0;
  let y = 0;
  let node: HTMLElement | null = element;
  while (node && node !== world) {
    x += node.offsetLeft;
    y += node.offsetTop;
    node = node.offsetParent as HTMLElement | null;
  }
  return { x, y, width: element.offsetWidth, height: element.offsetHeight };
}

function nodeElement(world: HTMLElement, id: string): HTMLElement | null {
  const escaped = id.replace(/["\\]/g, "\\$&");
  return world.querySelector<HTMLElement>(`[data-node-id="${escaped}"]`);
}

function artboardRect(artboard: ArtboardSummary): Rect {
  return {
    x: artboard.x,
    y: artboard.y,
    width: artboard.width,
    height: artboard.height,
  };
}

/** One viewport: the current view, frame-batched painting and glides. */
function createViewport(options: {
  root: () => HTMLElement | null;
  world: () => HTMLElement | null;
  insets: () => CanvasInsets;
  onZoom: (zoom: number) => void;
}) {
  let view: View = { x: 0, y: 0, zoom: 1 };
  let target: View | null = null;
  let paintFrame = 0;
  let glideFrame = 0;
  let settle: number | undefined;
  let reportedZoom = Number.NaN;

  const paint = () => {
    paintFrame = 0;
    const world = options.world();
    const root = options.root();
    if (!world || !root) return;
    world.style.transform = `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.zoom})`;
    root.style.setProperty("--zoom", String(view.zoom));
    root.style.setProperty("--unzoom", String(1 / view.zoom));
    layoutAgentTags(world, view.zoom);
    if (Math.abs(view.zoom - reportedZoom) > 1e-4) {
      reportedZoom = view.zoom;
      options.onZoom(Math.round(view.zoom * 10000) / 10000);
    }
  };

  /** Promotes the world to its own layer only while it moves. */
  const markMoving = () => {
    const world = options.world();
    if (!world) return;
    world.setAttribute("data-moving", "");
    window.clearTimeout(settle);
    settle = window.setTimeout(() => world.removeAttribute("data-moving"), 180);
  };

  const size = (): Size => {
    const root = options.root();
    return { width: root?.clientWidth ?? 0, height: root?.clientHeight ?? 0 };
  };

  const stop = () => {
    if (glideFrame) cancelFrame(glideFrame);
    glideFrame = 0;
    target = null;
  };

  return {
    get: () => view,
    /** Where the view is heading: the glide's end, or the view itself. */
    destination: () => target ?? view,
    size,
    visible: () => visibleRect(size(), options.insets()),
    stop,

    /** Moves at once. Gestures call this many times a frame; it paints once. */
    set(next: View, now = false) {
      stop();
      view = next;
      markMoving();
      if (now) {
        if (paintFrame) cancelFrame(paintFrame);
        paint();
      } else if (!paintFrame) {
        paintFrame = frame(paint);
      }
    },

    /** Glides to a view, or jumps there when motion is reduced. */
    glide(next: View, duration = GLIDE_MS) {
      stop();
      if (prefersReducedMotion() || duration <= 0) {
        view = next;
        paint();
        return;
      }
      const from = view;
      const visible = visibleRect(size(), options.insets());
      const start = performance.now();
      target = next;
      const step = (now: number) => {
        const progress = Math.min(1, (now - start) / duration);
        view = interpolateView(from, next, visible, progress);
        markMoving();
        paint();
        if (progress < 1) {
          glideFrame = frame(step);
        } else {
          view = next;
          glideFrame = 0;
          target = null;
          paint();
        }
      };
      glideFrame = frame(step);
    },

    dispose() {
      stop();
      if (paintFrame) cancelFrame(paintFrame);
      window.clearTimeout(settle);
    },
  };
}

type Viewport = ReturnType<typeof createViewport>;

/** Where an agent really is: the newest layer it touched on its artboard. */
function agentTarget(data: ShellData, agent: Collaborator): string | null {
  if (!agent.artboardId) return null;
  const entries = data.activity.filter((entry) => entry.actorId === agent.id);
  for (let i = entries.length - 1; i >= 0; i--) {
    const nodeId = entries[i]?.nodeId;
    if (!nodeId) continue;
    const found = findNode(data, nodeId);
    if (found?.artboard.id === agent.artboardId) return nodeId;
  }
  return agent.artboardId;
}

export function StandInCanvas(props: StandInCanvasProps) {
  const {
    data,
    pageId,
    tool,
    mode,
    presenting,
    insets,
    selection,
    followActorId,
    agentMotion,
  } = props;
  const page = data.pages.find((p) => p.id === pageId) ?? data.pages[0];
  const showChrome = mode === "edit" && !presenting;

  const rootRef = useRef<HTMLDivElement>(null);
  const worldRef = useRef<HTMLDivElement>(null);
  const propsRef = useRef(props);
  const insetsRef = useRef(insets);
  useLayoutEffect(() => {
    propsRef.current = props;
    insetsRef.current = props.insets;
  });

  const [viewport] = useState<Viewport>(() =>
    createViewport({
      root: () => rootRef.current,
      world: () => worldRef.current,
      insets: () => insetsRef.current,
      onZoom: (zoom) => propsRef.current.onZoomChange(zoom),
    }),
  );
  useEffect(() => () => viewport.dispose(), [viewport]);

  // Agent tags come, go and change width as agents work, so they are
  // restacked after every render as well as whenever the zoom changes.
  useLayoutEffect(() => {
    const world = worldRef.current;
    if (world) layoutAgentTags(world, viewport.get().zoom);
  });

  // The writing agent places invoice rows one at a time, so its work is
  // visible as it lands. With agent animation off it is all there at once.
  const writer = data.collaborators.find(
    (c) =>
      c.kind === "agent" &&
      c.state === "writing" &&
      c.artboardId === "ab-billing",
  );
  const animateWrites = agentMotion && !prefersReducedMotion();
  const [writtenRows, setWrittenRows] = useState(() =>
    writer && animateWrites ? 0 : 3,
  );
  useEffect(() => {
    if (!animateWrites) {
      setWrittenRows(3);
      return;
    }
    if (writtenRows >= 3) return;
    const timer = window.setTimeout(
      () => setWrittenRows((rows) => Math.min(3, rows + 1)),
      writtenRows === 0 ? 700 : WRITE_STEP_MS,
    );
    return () => window.clearTimeout(timer);
  }, [animateWrites, writtenRows]);

  const agents = useMemo(
    () =>
      data.collaborators.filter(
        (c) =>
          c.kind === "agent" &&
          isWorking(c) &&
          page?.artboards.some((a) => a.id === c.artboardId),
      ),
    [data.collaborators, page],
  );

  // Agent cursors sit on the layer each agent is working on, measured
  // after layout; when that changes, the cursor glides there.
  const [cursors, setCursors] = useState<Record<string, Point>>({});
  useLayoutEffect(() => {
    const world = worldRef.current;
    if (!world) return;
    const next: Record<string, Point> = {};
    for (const agent of agents) {
      const targetId =
        agent.id === writer?.id
          ? writtenRows > 0
            ? `billing-row-${writtenRows}`
            : "billing-invoices"
          : agentTarget(data, agent);
      const element = targetId ? nodeElement(world, targetId) : null;
      if (!element) continue;
      const rect = worldRectOf(element, world);
      next[agent.id] = {
        x: rect.x + Math.min(rect.width * 0.62, rect.width - 12),
        y: rect.y + rect.height * 0.62,
      };
    }
    setCursors((previous) => {
      const same =
        Object.keys(previous).length === Object.keys(next).length &&
        Object.entries(next).every(
          ([id, point]) =>
            previous[id]?.x === point.x && previous[id]?.y === point.y,
        );
      return same ? previous : next;
    });
  }, [agents, data, writer, writtenRows]);

  // Selection outlines are attributes on the layer elements, set directly,
  // so selecting never re-renders the artboards. A new page or a newly
  // written layer needs them set again.
  // biome-ignore lint/correctness/useExhaustiveDependencies: pageId and writtenRows change which elements exist
  useLayoutEffect(() => {
    const world = worldRef.current;
    if (!world) return;
    for (const element of world.querySelectorAll("[data-selected]")) {
      element.removeAttribute("data-selected");
    }
    for (const id of selection) {
      nodeElement(world, id)?.setAttribute("data-selected", "");
    }
  }, [selection, pageId, writtenRows]);

  /* ---------- fitting ---------- */

  const rectOf = (id: string): Rect | null => {
    const world = worldRef.current;
    const element = world ? nodeElement(world, id) : null;
    if (world && element) return worldRectOf(element, world);
    const found = findNode(data, id);
    return found && found.artboard.id === id
      ? artboardRect(found.artboard)
      : null;
  };

  const pageView = (): View | null => {
    const bounds = boundsOf(page?.artboards.map(artboardRect) ?? []);
    if (!bounds) return null;
    return fitView(bounds, viewport.visible(), FIT_PADDING, 1);
  };

  const pageViewRef = useRef(pageView);
  const rectOfRef = useRef(rectOf);
  useLayoutEffect(() => {
    pageViewRef.current = pageView;
    rectOfRef.current = rectOf;
  });

  const controllerRef = useRef<CanvasController | null>(null);
  controllerRef.current ??= {
    zoomIn() {
      const v = viewport.destination();
      viewport.glide(
        zoomAt(v, centerOf(viewport.visible()), nextZoomStep(v.zoom, 1)),
      );
    },
    zoomOut() {
      const v = viewport.destination();
      viewport.glide(
        zoomAt(v, centerOf(viewport.visible()), nextZoomStep(v.zoom, -1)),
      );
    },
    zoomTo(zoom) {
      viewport.glide(
        zoomAt(viewport.destination(), centerOf(viewport.visible()), zoom),
      );
    },
    fitPage() {
      const view = pageViewRef.current();
      if (view) viewport.glide(view);
    },
    fitSelection() {
      const rects = propsRef.current.selection
        .map((id) => rectOfRef.current(id))
        .filter((r): r is Rect => r !== null);
      const bounds = boundsOf(rects);
      if (!bounds) {
        controllerRef.current?.fitPage();
        return;
      }
      viewport.glide(fitView(bounds, viewport.visible(), FIT_PADDING, 4));
    },
    reveal(nodeId) {
      const rect = rectOfRef.current(nodeId);
      if (!rect) return;
      const view = viewport.destination();
      const visible = viewport.visible();
      const margin = 24;
      const screen = {
        x: rect.x * view.zoom + view.x,
        y: rect.y * view.zoom + view.y,
        width: rect.width * view.zoom,
        height: rect.height * view.zoom,
      };
      const inside =
        screen.x >= visible.x + margin &&
        screen.y >= visible.y + margin &&
        screen.x + screen.width <= visible.x + visible.width - margin &&
        screen.y + screen.height <= visible.y + visible.height - margin;
      if (inside) return;
      viewport.glide(fitView(rect, visible, FIT_PADDING * 1.5, view.zoom));
    },
  };
  // The controller is created once, so the shell gets it once.
  // biome-ignore lint/correctness/useExhaustiveDependencies: mount only
  useEffect(() => {
    props.onReady(controllerRef.current);
    return () => propsRef.current.onReady(null);
  }, []);

  // A new page starts fitted, without a glide.
  const sizedRef = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: refit when the page changes
  useLayoutEffect(() => {
    if (!sizedRef.current) return;
    const view = pageViewRef.current();
    if (view) viewport.set(view, true);
  }, [pageId, viewport]);

  // The first real size fits the page; later resizes of the host pane keep
  // the same point in the middle, so zoom and selection survive.
  useEffect(() => {
    const root = rootRef.current;
    if (!root) return;
    let previous: Size = { width: root.clientWidth, height: root.clientHeight };
    const fitFirst = () => {
      if (sizedRef.current || previous.width === 0) return;
      sizedRef.current = true;
      const view = pageViewRef.current();
      if (view) viewport.set(view, true);
    };
    fitFirst();
    if (typeof ResizeObserver === "undefined") {
      sizedRef.current = true;
      const view = pageViewRef.current();
      if (view) viewport.set(view, true);
      return;
    }
    const observer = new ResizeObserver(() => {
      const next = { width: root.clientWidth, height: root.clientHeight };
      if (!sizedRef.current) {
        previous = next;
        fitFirst();
        return;
      }
      const shift = keepCenter(
        viewport.get(),
        visibleRect(previous, insetsRef.current),
        visibleRect(next, insetsRef.current),
      );
      previous = next;
      viewport.set(shift, true);
    });
    observer.observe(root);
    return () => observer.disconnect();
  }, [viewport]);

  // Follow keeps the agent's artboard in view, refitting when a drawer or
  // the sheet changes how much of the canvas is visible.
  const followRect = useMemo(() => {
    if (!followActorId) return null;
    const agent = data.collaborators.find((c) => c.id === followActorId);
    const artboard = page?.artboards.find((a) => a.id === agent?.artboardId);
    return artboard ? artboardRect(artboard) : null;
  }, [followActorId, data.collaborators, page]);
  useEffect(() => {
    if (!followRect) return;
    const visible = visibleRect(viewport.size(), {
      top: insets.top,
      right: insets.right,
      bottom: insets.bottom,
      left: insets.left,
    });
    viewport.glide(fitView(followRect, visible, FIT_PADDING * 1.5, 1), 360);
  }, [
    followRect,
    insets.top,
    insets.right,
    insets.bottom,
    insets.left,
    viewport,
  ]);

  /* ---------- input ---------- */

  useEffect(() => {
    const root = rootRef.current;
    const world = worldRef.current;
    if (!root || !world) return;

    // The canvas is an ARIA application that pans with the arrow keys, so
    // it takes focus. The tab stop is set here rather than in JSX because
    // the linter only counts widget roles as interactive.
    root.tabIndex = 0;

    const pointers = new Map<number, Point>();
    let spaceHeld = false;
    let hovered: Element | null = null;
    let gesture:
      | { kind: "pan"; last: Point }
      | {
          kind: "pinch";
          startDistance: number;
          startMid: Point;
          startView: View;
        }
      | {
          kind: "press";
          start: Point;
          target: Element | null;
          touch: boolean;
          additive: boolean;
        }
      | null = null;

    const local = (event: { clientX: number; clientY: number }): Point => {
      const rect = root.getBoundingClientRect();
      return { x: event.clientX - rect.left, y: event.clientY - rect.top };
    };

    const navigated = () => propsRef.current.onUserNavigate();

    const setHovered = (element: Element | null) => {
      if (hovered === element) return;
      hovered?.removeAttribute("data-hovered");
      hovered = element;
      hovered?.setAttribute("data-hovered", "");
    };

    const startPinch = () => {
      const [a, b] = [...pointers.values()];
      if (!a || !b) return;
      gesture = {
        kind: "pinch",
        startDistance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
        startMid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 },
        startView: viewport.get(),
      };
      root.setAttribute("data-panning", "");
      navigated();
    };

    const startPan = (at: Point) => {
      gesture = { kind: "pan", last: at };
      root.setAttribute("data-panning", "");
      setHovered(null);
      navigated();
    };

    const select = (target: Element | null, additive: boolean) => {
      const {
        selection: current,
        onSelectionChange,
        mode: currentMode,
      } = propsRef.current;
      if (currentMode !== "edit") return;
      const hit = target?.closest<HTMLElement>(
        "[data-select-id], [data-node-id]",
      );
      const id = hit?.dataset.selectId ?? hit?.dataset.nodeId ?? null;
      navigated();
      if (!id) {
        if (current.length > 0 && !additive) onSelectionChange([]);
        return;
      }
      if (additive) {
        onSelectionChange(
          current.includes(id)
            ? current.filter((s) => s !== id)
            : [...current, id],
        );
      } else {
        onSelectionChange([id]);
      }
    };

    const onPointerDown = (event: PointerEvent) => {
      if ((event.target as Element).closest("button")) return;
      root.focus({ preventScroll: true });
      const at = local(event);
      pointers.set(event.pointerId, at);
      root.setPointerCapture?.(event.pointerId);
      viewport.stop();

      if (pointers.size === 2) {
        startPinch();
        return;
      }
      if (pointers.size > 2) return;

      const { tool: currentTool } = propsRef.current;
      if (currentTool === "pan" || event.button === 1 || spaceHeld) {
        event.preventDefault();
        startPan(at);
        return;
      }
      if (event.button !== 0) return;
      gesture = {
        kind: "press",
        start: at,
        target: event.target as Element,
        touch: event.pointerType === "touch",
        additive: event.shiftKey || event.metaKey || event.ctrlKey,
      };
    };

    const onPointerMove = (event: PointerEvent) => {
      if (!pointers.has(event.pointerId)) {
        const { tool: currentTool, mode: currentMode } = propsRef.current;
        if (
          event.pointerType === "mouse" &&
          currentTool === "select" &&
          currentMode === "edit" &&
          !spaceHeld
        ) {
          setHovered(
            (event.target as Element).closest("[data-node-id]") ?? null,
          );
        }
        return;
      }
      const at = local(event);
      pointers.set(event.pointerId, at);

      if (gesture?.kind === "pinch") {
        const [a, b] = [...pointers.values()];
        if (!a || !b) return;
        const distance = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
        const mid = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
        const { startView, startMid, startDistance } = gesture;
        const zoomed = zoomAt(
          startView,
          startMid,
          startView.zoom * (distance / startDistance),
        );
        viewport.set({
          ...zoomed,
          x: zoomed.x + mid.x - startMid.x,
          y: zoomed.y + mid.y - startMid.y,
        });
        return;
      }

      if (gesture?.kind === "pan") {
        const view = viewport.get();
        viewport.set({
          ...view,
          x: view.x + at.x - gesture.last.x,
          y: view.y + at.y - gesture.last.y,
        });
        gesture.last = at;
        return;
      }

      if (gesture?.kind === "press") {
        const moved = Math.hypot(
          at.x - gesture.start.x,
          at.y - gesture.start.y,
        );
        // On touch, one finger pans; a tap still selects.
        if (moved > DRAG_SLOP && gesture.touch) startPan(at);
      }
    };

    const endPointer = (event: PointerEvent, cancelled: boolean) => {
      if (!pointers.has(event.pointerId)) return;
      pointers.delete(event.pointerId);
      root.releasePointerCapture?.(event.pointerId);

      if (gesture?.kind === "press") {
        const at = local(event);
        const moved = Math.hypot(
          at.x - gesture.start.x,
          at.y - gesture.start.y,
        );
        if (!cancelled && moved <= DRAG_SLOP) {
          const { tool: currentTool, onToolChange } = propsRef.current;
          if (currentTool === "select") {
            select(gesture.target, gesture.additive);
          } else {
            // Drawing lands with the canvas engine; for now a click with a
            // drawing tool hands back to Select.
            onToolChange("select");
          }
        }
        gesture = null;
      } else if (gesture?.kind === "pinch" && pointers.size === 1) {
        const [remaining] = [...pointers.values()];
        if (remaining) gesture = { kind: "pan", last: remaining };
      } else if (pointers.size === 0) {
        gesture = null;
      }

      if (pointers.size === 0) {
        gesture = null;
        root.removeAttribute("data-panning");
      }
    };

    const onPointerUp = (event: PointerEvent) => endPointer(event, false);
    const onPointerCancel = (event: PointerEvent) => endPointer(event, true);
    const onPointerLeave = () => setHovered(null);

    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      viewport.stop();
      const unit =
        event.deltaMode === 1
          ? 16
          : event.deltaMode === 2
            ? root.clientHeight
            : 1;
      const dx = event.deltaX * unit;
      const dy = event.deltaY * unit;
      const view = viewport.get();
      if (event.ctrlKey || event.metaKey) {
        const step = Math.max(-60, Math.min(60, dy));
        viewport.set(
          zoomAt(view, local(event), view.zoom * Math.exp(-step * 0.01)),
        );
      } else {
        const [panX, panY] = event.shiftKey && dx === 0 ? [dy, 0] : [dx, dy];
        viewport.set({ ...view, x: view.x - panX, y: view.y - panY });
      }
      navigated();
    };

    // Safari's own pinch would zoom the whole page.
    const preventGesture = (event: Event) => event.preventDefault();

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.target !== root) return;
      const step = event.shiftKey ? 240 : 48;
      const moves: Record<string, Point> = {
        ArrowLeft: { x: step, y: 0 },
        ArrowRight: { x: -step, y: 0 },
        ArrowUp: { x: 0, y: step },
        ArrowDown: { x: 0, y: -step },
      };
      const move = moves[event.key];
      if (move) {
        event.preventDefault();
        const view = viewport.destination();
        viewport.glide(
          { ...view, x: view.x + move.x, y: view.y + move.y },
          140,
        );
        navigated();
      }
    };

    // Holding Space pans while the canvas or the page itself has focus.
    const onWindowKeyDown = (event: KeyboardEvent) => {
      if (event.code !== "Space" || event.repeat) return;
      if (event.target !== root && event.target !== document.body) return;
      event.preventDefault();
      spaceHeld = true;
      root.setAttribute("data-space", "");
      setHovered(null);
    };
    const onWindowKeyUp = (event: KeyboardEvent) => {
      if (event.code !== "Space") return;
      spaceHeld = false;
      root.removeAttribute("data-space");
    };
    const onBlur = () => {
      spaceHeld = false;
      root.removeAttribute("data-space");
    };

    root.addEventListener("pointerdown", onPointerDown);
    root.addEventListener("pointermove", onPointerMove);
    root.addEventListener("pointerup", onPointerUp);
    root.addEventListener("pointercancel", onPointerCancel);
    root.addEventListener("pointerleave", onPointerLeave);
    root.addEventListener("wheel", onWheel, { passive: false });
    root.addEventListener("gesturestart", preventGesture);
    root.addEventListener("gesturechange", preventGesture);
    root.addEventListener("keydown", onKeyDown);
    window.addEventListener("keydown", onWindowKeyDown);
    window.addEventListener("keyup", onWindowKeyUp);
    window.addEventListener("blur", onBlur);
    // The focus ring shows only when focus came by Tab, never after a click.
    const stopFocusRing = trackKeyboardFocus(root);
    return () => {
      stopFocusRing();
      root.removeEventListener("pointerdown", onPointerDown);
      root.removeEventListener("pointermove", onPointerMove);
      root.removeEventListener("pointerup", onPointerUp);
      root.removeEventListener("pointercancel", onPointerCancel);
      root.removeEventListener("pointerleave", onPointerLeave);
      root.removeEventListener("wheel", onWheel);
      root.removeEventListener("gesturestart", preventGesture);
      root.removeEventListener("gesturechange", preventGesture);
      root.removeEventListener("keydown", onKeyDown);
      window.removeEventListener("keydown", onWindowKeyDown);
      window.removeEventListener("keyup", onWindowKeyUp);
      window.removeEventListener("blur", onBlur);
      setHovered(null);
    };
  }, [viewport]);

  /* ---------- render ---------- */

  const cursorClass =
    tool === "pan"
      ? "cursor-grab"
      : tool === "text"
        ? "cursor-text"
        : tool === "select"
          ? "cursor-default"
          : "cursor-crosshair";

  return (
    <div
      ref={rootRef}
      role="application"
      aria-roledescription="canvas"
      aria-label={`Canvas, ${page?.name ?? "page"}`}
      aria-describedby="canvas-help"
      data-mode={showChrome ? "edit" : "preview"}
      className={cn(
        "delight-canvas absolute inset-0 touch-none select-none overflow-hidden bg-canvas outline-none data-keyboard-focus:focus:outline-2 data-keyboard-focus:focus:outline-ring data-keyboard-focus:focus:-outline-offset-2 data-panning:cursor-grabbing data-space:cursor-grab",
        cursorClass,
      )}
    >
      <p id="canvas-help" className="sr-only">
        Arrow keys pan the canvas. Choose layers from the Layers panel.
      </p>
      <div
        ref={worldRef}
        data-world=""
        className="absolute top-0 left-0 origin-top-left"
      >
        {page?.artboards.map((artboard) => {
          const working = agents.filter((a) => a.artboardId === artboard.id);
          return (
            <div
              key={artboard.id}
              className="absolute"
              style={{
                left: artboard.x,
                top: artboard.y,
                width: artboard.width,
                height: artboard.height,
              }}
            >
              <div
                data-node-id={artboard.id}
                className="delight-artboard absolute inset-0 overflow-hidden"
              >
                <ArtboardContent
                  artboard={artboard}
                  writtenRows={writtenRows}
                  writerSlot={writer?.colorSlot ?? 1}
                />
              </div>
              {showChrome ? (
                <div
                  data-artboard-label=""
                  data-select-id={artboard.id}
                  className="absolute bottom-full left-0 origin-bottom-left scale-(--unzoom) whitespace-nowrap pb-1.5 font-medium text-muted-foreground text-xs"
                >
                  {artboard.name}
                </div>
              ) : null}
              {showChrome
                ? working.map((agent, index) => (
                    <AgentPresence
                      key={agent.id}
                      agent={agent}
                      artboard={artboard}
                      stacked={index}
                      onClick={() => propsRef.current.onAgentClick?.(agent.id)}
                    />
                  ))
                : null}
            </div>
          );
        })}
        {showChrome
          ? agents.map((agent) => {
              const point = cursors[agent.id];
              if (!point) return null;
              return (
                <AgentCursor
                  key={agent.id}
                  name={agent.name}
                  slot={agent.colorSlot ?? 1}
                  x={point.x}
                  y={point.y}
                />
              );
            })
          : null}
      </div>
    </div>
  );
}

/** A working agent's quiet outline around its artboard, and its tag. */
function AgentPresence({
  agent,
  artboard,
  stacked,
  onClick,
}: {
  agent: Collaborator;
  artboard: ArtboardSummary;
  stacked: number;
  onClick: () => void;
}) {
  const slot = agent.colorSlot ?? 1;
  return (
    <>
      {stacked === 0 ? (
        <span
          aria-hidden="true"
          data-agent-overlay=""
          className={cn(
            "pointer-events-none absolute inset-0 animate-agent-in border-solid opacity-60",
            AGENT_BORDER[slot],
          )}
          style={{ borderWidth: "calc(1.5px * var(--unzoom))" }}
        />
      ) : null}
      <AgentTag
        agent={agent}
        onClick={onClick}
        anchor={{ x: artboard.x + artboard.width, y: artboard.y }}
      />
    </>
  );
}
