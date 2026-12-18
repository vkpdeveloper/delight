import { normalizeWheelDelta, wheelZoomFactor } from "./camera";
import { isEditableTarget, originalTarget } from "./dom";
import type { AlignEdge, CanvasEngine } from "./engine";
import { trackKeyboardFocus } from "./focus-ring";
import {
  expandRect,
  rectFromPoints,
  rectsIntersect,
  unionRects,
} from "./geometry";
import {
  nextSibling,
  resolveClick,
  resolveDrillIn,
  selectChildren,
  selectParents,
  type TraversalTree,
} from "./selection";
import {
  cursorForHandle,
  type Guide,
  type ResizeHandle,
  resizeRect,
  snapMove,
} from "./snapping";
import type { CanvasOp, NodeId, Point, Rect, StyleValue } from "./types";

type Style = Readonly<Record<string, StyleValue>> | undefined;

type Position = ReturnType<CanvasEngine["positionOf"]>;

/** Host UI placed over the canvas (a follow pill, a toolbar) keeps its own input. */
function fromHostUi(e: Event): boolean {
  const target = e.target as Element | null;
  return Boolean(target?.closest?.("[data-canvas-ui]"));
}

interface MoveItem {
  id: NodeId;
  start: NonNullable<Position>;
  rect: Rect;
  style: Style;
}

type Gesture =
  | { kind: "none" }
  | { kind: "pan"; pointerId: number; last: Point }
  | {
      kind: "pending";
      pointerId: number;
      start: Point;
      /** What a drag turns into. */
      then: "move" | "marquee-artboard" | "marquee-canvas" | "none";
      scope: NodeId | null;
      /** Selection to apply on release without a drag, if any. */
      clickSelection: NodeId[] | null;
      additive: boolean;
      base: NodeId[];
    }
  | {
      kind: "marquee";
      pointerId: number;
      startPage: Point;
      scope: NodeId | null;
      base: NodeId[];
      additive: boolean;
    }
  | {
      kind: "move";
      pointerId: number;
      startPage: Point;
      items: MoveItem[];
      bounds: Rect;
      candidates: Rect[];
      gestureId: string;
      moved: boolean;
    }
  | {
      kind: "resize";
      pointerId: number;
      startPage: Point;
      id: NodeId;
      handle: ResizeHandle;
      rect: Rect;
      start: NonNullable<Position>;
      style: Style;
      candidates: Rect[];
      gestureId: string;
      moved: boolean;
    };

const DRAG_THRESHOLD = 3;

const ALIGN_KEYS: Record<string, AlignEdge> = {
  KeyA: "left",
  KeyD: "right",
  KeyW: "top",
  KeyS: "bottom",
  KeyH: "hcenter",
  KeyV: "vcenter",
};
const SNAP_PX = 6;

/**
 * Pointer, wheel and keyboard handling. Pointer moves only record where the
 * pointer is; the work they cause (hit tests, drags, guides) runs once per
 * frame from `frame`, so a fast mouse never does more work than the screen
 * can show.
 */
export class Interactions {
  private root: HTMLElement | null = null;
  private world: HTMLElement | null = null;
  private gesture: Gesture = { kind: "none" };
  private pointer: Point | null = null;
  private pointerModifiers = { shift: false, alt: false, meta: false };
  private hoverDirty = false;
  private spaceDown = false;
  private touches = new Map<number, Point>();
  private pinch: {
    startDistance: number;
    startZoom: number;
    anchor: Point;
  } | null = null;
  private safariZoom: number | null = null;
  private removers: (() => void)[] = [];

  constructor(private readonly engine: CanvasEngine) {}

  /** A drag, pan or pinch is under way. */
  get active(): boolean {
    return (
      (this.gesture.kind !== "none" && this.gesture.kind !== "pending") ||
      this.pinch !== null
    );
  }

  get panning(): boolean {
    return this.gesture.kind === "pan" || this.pinch !== null;
  }

  attach(root: HTMLElement, world: HTMLElement): void {
    this.root = root;
    this.world = world;
    const on = <K extends keyof HTMLElementEventMap>(
      target: HTMLElement | Window,
      type: K,
      handler: (e: HTMLElementEventMap[K]) => void,
      options?: AddEventListenerOptions,
    ) => {
      // Everything these handlers change is the person's own doing.
      const wrapped = (e: Event) => {
        this.engine.asUserInput(() => handler(e as HTMLElementEventMap[K]));
      };
      target.addEventListener(type, wrapped, options);
      this.removers.push(() =>
        target.removeEventListener(type, wrapped, options),
      );
    };
    on(root, "pointerdown", this.onPointerDown);
    on(root, "pointermove", this.onPointerMove);
    on(root, "pointerup", this.onPointerUp);
    on(root, "pointercancel", this.onPointerCancel);
    on(root, "pointerleave", this.onPointerLeave);
    on(root, "dblclick", this.onDoubleClick);
    on(root, "contextmenu", this.onContextMenu);
    // The canvas zoom handler is the one wheel listener that can't be passive.
    on(root, "wheel", this.onWheel, { passive: false });
    on(root, "keydown", this.onKeyDown);
    on(root, "keyup", this.onKeyUp);
    on(window, "blur", this.onBlur);
    // The focus ring shows only when focus came by Tab, never after a click.
    this.removers.push(trackKeyboardFocus(root));
    // Safari sends trackpad pinch as gesture events.
    const gestureStart = (e: Event) => {
      e.preventDefault();
      this.safariZoom = this.engine.getCamera().zoom;
    };
    const gestureChange = (e: Event) => {
      e.preventDefault();
      const g = e as Event & {
        scale?: number;
        clientX?: number;
        clientY?: number;
      };
      if (this.safariZoom === null || typeof g.scale !== "number") return;
      const p = this.engine.clientToViewport(g.clientX ?? 0, g.clientY ?? 0);
      this.engine.zoomAt(p, this.safariZoom * g.scale);
    };
    const gestureEnd = (e: Event) => {
      e.preventDefault();
      this.safariZoom = null;
    };
    root.addEventListener("gesturestart", gestureStart);
    root.addEventListener("gesturechange", gestureChange);
    root.addEventListener("gestureend", gestureEnd);
    this.removers.push(() => {
      root.removeEventListener("gesturestart", gestureStart);
      root.removeEventListener("gesturechange", gestureChange);
      root.removeEventListener("gestureend", gestureEnd);
    });
    // In Preview, links don't navigate and forms don't submit.
    const stopLinks = (e: Event) => {
      // The path reaches into instance drawings, where `target` can't.
      const link = e
        .composedPath()
        .some((item) => item instanceof Element && item.matches("a[href]"));
      if (link) e.preventDefault();
    };
    const stopSubmit = (e: Event) => e.preventDefault();
    world.addEventListener("click", stopLinks, true);
    world.addEventListener("submit", stopSubmit, true);
    const touched = (e: Event) => {
      const el = (e.target as Element | null)?.closest?.(
        "[data-artboard-id]",
      ) as HTMLElement | null;
      const id = el?.dataset.artboardId;
      if (id) this.engine.markTouched(id);
    };
    world.addEventListener("input", touched, true);
    world.addEventListener("pointerdown", touched, true);
    this.removers.push(() => {
      world.removeEventListener("click", stopLinks, true);
      world.removeEventListener("submit", stopSubmit, true);
      world.removeEventListener("input", touched, true);
      world.removeEventListener("pointerdown", touched, true);
    });
    this.syncCursor();
  }

  detach(): void {
    for (const remove of this.removers) remove();
    this.removers = [];
    this.cancel();
    this.root = null;
    this.world = null;
  }

  /** Drop any gesture in progress, keeping what it already changed. */
  cancel(): void {
    if (this.gesture.kind === "move" || this.gesture.kind === "resize")
      this.finishEdit();
    this.gesture = { kind: "none" };
    this.pinch = null;
    this.touches.clear();
    this.engine.setOverlay(null, []);
    this.syncCursor();
  }

  syncCursor(handle?: ResizeHandle | null): void {
    const root = this.root;
    if (!root) return;
    let cursor = "";
    if (this.gesture.kind === "pan") cursor = "grabbing";
    else if (this.spaceDown || this.engine.tool === "pan") cursor = "grab";
    else if (this.gesture.kind === "resize")
      cursor = cursorForHandle(this.gesture.handle);
    else if (handle) cursor = cursorForHandle(handle);
    if (root.style.cursor !== cursor) root.style.cursor = cursor;
  }

  // ------------------------------------------------------------- per frame

  frame(_t: number): void {
    const g = this.gesture;
    const p = this.pointer;
    if (!p) return;
    // A marquee selects as the frame runs, after the pointer handler has
    // returned; it is still the person's own selection.
    if (g.kind === "marquee")
      this.engine.asUserInput(() => this.updateMarquee(g, p));
    else if (g.kind === "move") this.updateMove(g, p);
    else if (g.kind === "resize") this.updateResize(g, p);
    else if (g.kind === "none" && this.hoverDirty) {
      this.hoverDirty = false;
      if (
        this.engine.mode !== "edit" ||
        this.spaceDown ||
        this.engine.tool === "pan"
      ) {
        this.engine.setHover(null);
        return;
      }
      const handle = this.engine.handleAt(p);
      this.syncCursor(handle?.handle ?? null);
      if (handle) {
        this.engine.setHover(null);
        return;
      }
      const hit = this.engine.hitTest(p);
      const label = this.engine.labelAt(p);
      if (label) {
        this.engine.setHover(label);
        return;
      }
      if (hit.path.length === 0) {
        this.engine.setHover(null);
        return;
      }
      const selection = this.engine.getSelection();
      const result = resolveClick(
        hit.path,
        selection,
        { toggle: false, deep: this.pointerModifiers.meta },
        this.parentOf,
      );
      this.engine.setHover(result.target);
    }
  }

  private parentOf = (id: NodeId): NodeId | null =>
    this.engine.store.getNode(id)?.parentId ?? null;

  private tree: TraversalTree = {
    parentOf: this.parentOf,
    childrenOf: (id) => this.engine.store.getNode(id)?.children ?? [],
    siblingsOf: (id) => this.engine.store.siblingsOf(id),
    isSelectable: (id) => {
      const node = this.engine.store.getNode(id);
      return Boolean(node && !node.hidden && !node.locked);
    },
  };

  // --------------------------------------------------------------- pointer

  private point(e: PointerEvent | MouseEvent): Point {
    return this.engine.clientToViewport(e.clientX, e.clientY);
  }

  private onPointerDown = (e: PointerEvent): void => {
    if (fromHostUi(e)) return;
    const root = this.root;
    if (!root) return;
    const p = this.point(e);
    this.pointer = p;
    this.pointerModifiers = {
      shift: e.shiftKey,
      alt: e.altKey,
      meta: e.metaKey || e.ctrlKey,
    };
    const preview = this.engine.mode === "preview";

    if (e.pointerType === "touch") {
      this.touches.set(e.pointerId, p);
      root.setPointerCapture(e.pointerId);
      if (this.touches.size === 2) {
        this.gesture = { kind: "none" };
        this.startPinch();
        return;
      }
      if (!preview || this.spaceDown) {
        this.gesture = { kind: "pan", pointerId: e.pointerId, last: p };
        this.tapStart = { p, t: e.timeStamp };
      }
      return;
    }

    const panRequested =
      e.button === 1 ||
      (e.button === 0 && (this.spaceDown || this.engine.tool === "pan"));
    if (panRequested) {
      e.preventDefault();
      root.setPointerCapture(e.pointerId);
      this.gesture = { kind: "pan", pointerId: e.pointerId, last: p };
      this.engine.stopFollowing();
      this.syncCursor();
      return;
    }
    if (preview || e.button !== 0) return;

    // Edit mode, primary button.
    if (!isEditableTarget(originalTarget(e))) {
      e.preventDefault();
      root.focus({ preventScroll: true });
    }
    root.setPointerCapture(e.pointerId);
    this.engine.stopFollowing();
    const shift = e.shiftKey;
    const deep = e.metaKey || e.ctrlKey;
    const selection = [...this.engine.getSelection()];

    const handle = this.engine.handleAt(p);
    if (handle) {
      this.startResize(e.pointerId, p, handle.id, handle.handle);
      return;
    }

    const label = this.engine.labelAt(p);
    if (label) {
      const next = shift
        ? selection.includes(label)
          ? selection.filter((id) => id !== label)
          : [...selection.filter((id) => this.parentOf(id) === null), label]
        : selection.includes(label)
          ? selection
          : [label];
      this.engine.setSelection(next);
      this.gesture = this.pending(
        e.pointerId,
        p,
        "move",
        null,
        null,
        false,
        [],
      );
      return;
    }

    const hit = this.engine.hitTest(p);
    if (!hit.artboardId) {
      if (!shift) this.engine.setSelection([]);
      this.gesture = this.pending(
        e.pointerId,
        p,
        "marquee-canvas",
        null,
        null,
        shift,
        shift ? selection : [],
      );
      return;
    }
    if (hit.path.length === 1) {
      const artboardId = hit.artboardId;
      if (this.engine.isSelected(artboardId) && !shift) {
        this.gesture = this.pending(
          e.pointerId,
          p,
          "move",
          null,
          null,
          false,
          [],
        );
        return;
      }
      const click = shift
        ? selection.includes(artboardId)
          ? selection.filter((id) => id !== artboardId)
          : [
              ...selection.filter((id) => this.parentOf(id) === null),
              artboardId,
            ]
        : [artboardId];
      this.gesture = this.pending(
        e.pointerId,
        p,
        "marquee-artboard",
        artboardId,
        click,
        shift,
        shift ? selection.filter((id) => this.parentOf(id) === artboardId) : [],
      );
      return;
    }

    const result = resolveClick(
      hit.path,
      selection,
      { toggle: shift, deep },
      this.parentOf,
    );
    const alreadySelected =
      result.target !== null && selection.includes(result.target);
    if (!alreadySelected || shift) this.engine.setSelection(result.selection);
    // Clicking one of several selected layers selects just it on release,
    // so a drag can still move them all.
    const clickSelection =
      alreadySelected && !shift && selection.length > 1 && result.target
        ? [result.target]
        : null;
    this.gesture = this.pending(
      e.pointerId,
      p,
      "move",
      null,
      clickSelection,
      false,
      [],
    );
  };

  private tapStart: { p: Point; t: number } | null = null;

  private pending(
    pointerId: number,
    start: Point,
    then: "move" | "marquee-artboard" | "marquee-canvas" | "none",
    scope: NodeId | null,
    clickSelection: NodeId[] | null,
    additive: boolean,
    base: NodeId[],
  ): Gesture {
    return {
      kind: "pending",
      pointerId,
      start,
      then,
      scope,
      clickSelection,
      additive,
      base,
    };
  }

  private onPointerMove = (e: PointerEvent): void => {
    const p = this.point(e);
    this.pointer = p;
    this.pointerModifiers = {
      shift: e.shiftKey,
      alt: e.altKey,
      meta: e.metaKey || e.ctrlKey,
    };
    if (e.pointerType === "touch" && this.touches.has(e.pointerId)) {
      this.touches.set(e.pointerId, p);
      if (this.pinch) {
        this.updatePinch();
        return;
      }
    }
    const g = this.gesture;
    if (g.kind === "pan" && g.pointerId === e.pointerId) {
      this.engine.panBy(p.x - g.last.x, p.y - g.last.y);
      g.last = p;
      return;
    }
    if (g.kind === "pending" && g.pointerId === e.pointerId) {
      if (Math.hypot(p.x - g.start.x, p.y - g.start.y) < DRAG_THRESHOLD) return;
      this.startDrag(g);
      this.engine.requestFrame();
      return;
    }
    if (g.kind === "marquee" || g.kind === "move" || g.kind === "resize") {
      this.engine.requestFrame();
      return;
    }
    this.hoverDirty = true;
    this.engine.requestFrame();
  };

  private startDrag(g: Extract<Gesture, { kind: "pending" }>): void {
    const startPage = this.engine.screenToPage(g.start);
    if (g.then === "move") {
      const move = this.startMove(g.pointerId, startPage);
      this.gesture = move ?? { kind: "none" };
      return;
    }
    if (g.then === "marquee-artboard" || g.then === "marquee-canvas") {
      this.gesture = {
        kind: "marquee",
        pointerId: g.pointerId,
        startPage,
        scope: g.then === "marquee-artboard" ? g.scope : null,
        base: g.base,
        additive: g.additive,
      };
      return;
    }
    this.gesture = { kind: "none" };
  }

  private onPointerUp = (e: PointerEvent): void => {
    const root = this.root;
    if (root?.hasPointerCapture(e.pointerId))
      root.releasePointerCapture(e.pointerId);
    if (e.pointerType === "touch") {
      this.touches.delete(e.pointerId);
      if (this.pinch) {
        if (this.touches.size < 2) this.pinch = null;
        this.gesture = { kind: "none" };
        return;
      }
      const tap = this.tapStart;
      this.tapStart = null;
      if (tap && this.engine.mode === "edit") {
        const p = this.point(e);
        if (
          Math.hypot(p.x - tap.p.x, p.y - tap.p.y) < 8 &&
          e.timeStamp - tap.t < 400
        ) {
          const hit = this.engine.hitTest(p);
          const result = resolveClick(
            hit.path,
            this.engine.getSelection(),
            { toggle: false, deep: false },
            this.parentOf,
          );
          this.engine.setSelection(result.selection);
        }
      }
      this.gesture = { kind: "none" };
      return;
    }
    const g = this.gesture;
    if (g.kind === "pending" && g.pointerId === e.pointerId) {
      if (g.clickSelection) this.engine.setSelection(g.clickSelection);
    } else if (g.kind === "move" || g.kind === "resize") {
      this.finishEdit();
    } else if (g.kind === "marquee") {
      this.engine.setOverlay(null, []);
    }
    this.gesture = { kind: "none" };
    this.hoverDirty = true;
    this.syncCursor();
    this.engine.requestFrame();
  };

  private onPointerCancel = (e: PointerEvent): void => {
    this.touches.delete(e.pointerId);
    this.cancel();
  };

  private onPointerLeave = (): void => {
    if (this.gesture.kind === "none") {
      this.pointer = null;
      this.engine.setHover(null);
    }
  };

  private onDoubleClick = (e: MouseEvent): void => {
    if (fromHostUi(e)) return;
    if (this.engine.mode !== "edit" || this.spaceDown) return;
    const p = this.point(e);
    const hit = this.engine.hitTest(p);
    if (hit.path.length === 0) return;
    const selection = this.engine.getSelection();
    const only = selection.length === 1 ? selection[0] : undefined;
    const onlyNode = only ? this.engine.store.getNode(only) : undefined;
    if (only && onlyNode?.kind === "text" && hit.path.includes(only)) {
      this.engine.emitIntent({ type: "edit-text", id: only });
      return;
    }
    const next = resolveDrillIn(hit.path, selection);
    if (!next) return;
    this.engine.setSelection([next]);
    if (
      this.engine.store.getNode(next)?.kind === "text" &&
      next === hit.path[hit.path.length - 1]
    ) {
      this.engine.emitIntent({ type: "edit-text", id: next });
    }
  };

  private onContextMenu = (e: MouseEvent): void => {
    if (fromHostUi(e)) return;
    if (this.engine.mode !== "edit") return;
    e.preventDefault();
    const p = this.point(e);
    const hit = this.engine.hitTest(p);
    let selection = [...this.engine.getSelection()];
    if (hit.path.length > 0) {
      const result = resolveClick(
        hit.path,
        selection,
        { toggle: false, deep: e.metaKey || e.ctrlKey },
        this.parentOf,
      );
      if (result.target && !selection.includes(result.target)) {
        selection = result.selection;
        this.engine.setSelection(selection);
      }
    }
    this.engine.emitIntent({ type: "context-menu", ids: selection, screen: p });
  };

  // ----------------------------------------------------------------- touch

  private startPinch(): void {
    const [a, b] = [...this.touches.values()];
    if (!a || !b) return;
    const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    this.pinch = {
      startDistance: Math.max(1, Math.hypot(a.x - b.x, a.y - b.y)),
      startZoom: this.engine.getCamera().zoom,
      anchor: this.engine.screenToPage(center),
    };
    this.engine.stopFollowing();
  }

  private updatePinch(): void {
    const pinch = this.pinch;
    const [a, b] = [...this.touches.values()];
    if (!pinch || !a || !b) return;
    const center = { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 };
    const distance = Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
    const zoom = pinch.startZoom * (distance / pinch.startDistance);
    // Keep the page point that started under the fingers under them.
    this.engine.moveCameraDirectly({
      zoom,
      x: center.x - pinch.anchor.x * zoom,
      y: center.y - pinch.anchor.y * zoom,
    });
  }

  // ----------------------------------------------------------------- wheel

  private onWheel = (e: WheelEvent): void => {
    if (fromHostUi(e)) return;
    const root = this.root;
    if (!root) return;
    const zoomKey = e.ctrlKey || e.metaKey;
    if (!zoomKey && this.engine.mode === "preview" && this.contentCanScroll(e))
      return;
    e.preventDefault();
    const p = this.point(e);
    const page = this.engine.viewport.height;
    const dx = normalizeWheelDelta(e.deltaX, e.deltaMode, page);
    const dy = normalizeWheelDelta(e.deltaY, e.deltaMode, page);
    if (zoomKey) {
      // Trackpad pinch arrives as ctrl+wheel with small, fractional deltas.
      const pinch =
        e.ctrlKey &&
        !this.ctrlHeld &&
        (Math.abs(dy) < 50 || !Number.isInteger(dy));
      const camera = this.engine.getCamera();
      this.engine.zoomAt(p, camera.zoom * wheelZoomFactor(dy, pinch));
      return;
    }
    if (e.shiftKey && dx === 0) this.engine.panBy(-dy, 0);
    else this.engine.panBy(-dx, -dy);
  };

  private ctrlHeld = false;

  /** In Preview, let a scrollable element inside an artboard take the wheel. */
  private contentCanScroll(e: WheelEvent): boolean {
    // The path reaches into instance drawings, where `target` can't.
    for (const el of e.composedPath()) {
      if (el === this.world) break;
      if (el instanceof HTMLElement) {
        const style = getComputedStyle(el);
        const y =
          /(auto|scroll)/.test(style.overflowY) &&
          el.scrollHeight > el.clientHeight;
        const x =
          /(auto|scroll)/.test(style.overflowX) &&
          el.scrollWidth > el.clientWidth;
        if (y && e.deltaY !== 0) {
          const atTop = el.scrollTop <= 0 && e.deltaY < 0;
          const atBottom =
            el.scrollTop + el.clientHeight >= el.scrollHeight - 1 &&
            e.deltaY > 0;
          if (!atTop && !atBottom) return true;
        }
        if (x && e.deltaX !== 0) {
          const atLeft = el.scrollLeft <= 0 && e.deltaX < 0;
          const atRight =
            el.scrollLeft + el.clientWidth >= el.scrollWidth - 1 &&
            e.deltaX > 0;
          if (!atLeft && !atRight) return true;
        }
        if (el.dataset.artboardId) return false;
      }
    }
    return false;
  }

  // -------------------------------------------------------------- keyboard

  private onKeyDown = (e: KeyboardEvent): void => {
    if (fromHostUi(e)) return;
    if (e.key === "Control") this.ctrlHeld = true;
    if (isEditableTarget(originalTarget(e))) return;
    const engine = this.engine;
    const mod = e.metaKey || e.ctrlKey;
    const key = e.key;

    if (key === " " && !e.repeat) {
      this.spaceDown = true;
      this.syncCursor();
      e.preventDefault();
      return;
    }
    if (key === " ") {
      e.preventDefault();
      return;
    }

    // Zoom shortcuts work in both modes.
    if ((mod && (key === "=" || key === "+")) || (!mod && key === "+")) {
      e.preventDefault();
      engine.zoomIn(this.pointer ?? undefined);
      return;
    }
    if ((mod && (key === "-" || key === "_")) || (!mod && key === "-")) {
      e.preventDefault();
      engine.zoomOut(this.pointer ?? undefined);
      return;
    }
    if ((mod && key === "0") || (e.shiftKey && (key === "0" || key === ")"))) {
      e.preventDefault();
      engine.actualSize();
      return;
    }
    if (e.shiftKey && (key === "1" || key === "!")) {
      e.preventDefault();
      engine.fitPage();
      return;
    }
    if (e.shiftKey && (key === "2" || key === "@")) {
      e.preventDefault();
      engine.fitSelection();
      return;
    }
    if (engine.mode !== "edit") return;

    const selection = engine.getSelection();
    if (key.startsWith("Arrow")) {
      if (selection.length === 0) return;
      e.preventDefault();
      const step = e.shiftKey ? 10 : 1;
      const dx = key === "ArrowLeft" ? -step : key === "ArrowRight" ? step : 0;
      const dy = key === "ArrowUp" ? -step : key === "ArrowDown" ? step : 0;
      engine.nudge(dx, dy);
      return;
    }
    if (key === "Enter") {
      if (selection.length === 0) return;
      e.preventDefault();
      const next = e.shiftKey
        ? selectParents(selection, this.tree)
        : selectChildren(selection, this.tree);
      if (next.length > 0) engine.setSelection(next, { reveal: true });
      return;
    }
    if (key === "Escape") {
      if (this.gesture.kind !== "none") {
        this.cancel();
        e.preventDefault();
        return;
      }
      if (selection.length === 0) {
        engine.stopFollowing();
        return;
      }
      e.preventDefault();
      engine.setSelection(selectParents(selection, this.tree));
      return;
    }
    if (key === "Tab") {
      // Tab steps through siblings and, past the last one (or Shift+Tab
      // before the first), lets the browser move focus out of the canvas,
      // so keyboard users are never trapped here.
      if (selection.length === 0) {
        if (e.shiftKey) return;
        const first = engine.store.getArtboardIds()[0];
        if (!first) return;
        e.preventDefault();
        engine.setSelection([first], { reveal: true });
        return;
      }
      const next = nextSibling(selection, this.tree, e.shiftKey ? -1 : 1);
      if (next === null) return;
      e.preventDefault();
      engine.setSelection(next, { reveal: true });
      return;
    }
    // Alt+A, D, W, S, H, V align; Alt+Shift+H and V distribute. Read the
    // physical key, since Alt changes the typed character on a Mac.
    if (e.altKey && !mod && selection.length > 0) {
      const edge = ALIGN_KEYS[e.code];
      if (edge && !e.shiftKey) {
        e.preventDefault();
        engine.alignSelection(edge);
        return;
      }
      if (e.shiftKey && (e.code === "KeyH" || e.code === "KeyV")) {
        e.preventDefault();
        engine.distributeSelection(
          e.code === "KeyH" ? "horizontal" : "vertical",
        );
        return;
      }
    }
    if (mod && key.toLowerCase() === "a") {
      e.preventDefault();
      const anchor = selection[0];
      const ids = anchor
        ? engine.store.siblingsOf(anchor)
        : engine.store.getArtboardIds();
      engine.setSelection(ids.filter((id) => this.tree.isSelectable(id)));
      return;
    }
    if (mod && key.toLowerCase() === "d") {
      e.preventDefault();
      engine.duplicateSelection();
      return;
    }
    if (key === "Delete" || key === "Backspace") {
      if (selection.length === 0) return;
      e.preventDefault();
      engine.deleteSelection();
    }
  };

  private onKeyUp = (e: KeyboardEvent): void => {
    if (e.key === "Control") this.ctrlHeld = false;
    if (e.key === " ") {
      this.spaceDown = false;
      this.syncCursor();
    }
  };

  private onBlur = (): void => {
    this.spaceDown = false;
    this.ctrlHeld = false;
    if (this.gesture.kind === "pan") this.gesture = { kind: "none" };
    this.syncCursor();
  };

  // ------------------------------------------------------------- marquee

  private updateMarquee(
    g: Extract<Gesture, { kind: "marquee" }>,
    p: Point,
  ): void {
    const engine = this.engine;
    const current = engine.screenToPage(p);
    const area = rectFromPoints(g.startPage, current);
    engine.setOverlay(area, []);
    const hits: NodeId[] = [];
    if (g.scope === null) {
      for (const id of engine.store.index.query(area)) {
        const frame = engine.displayFrame(id);
        const node = engine.store.getNode(id);
        if (frame && node && !node.locked && rectsIntersect(frame, area))
          hits.push(id);
      }
    } else {
      const parent = engine.store.getNode(g.scope);
      for (const child of parent?.children ?? []) {
        if (!this.tree.isSelectable(child)) continue;
        const r = engine.measure(child);
        if (r && rectsIntersect(r, area)) hits.push(child);
      }
    }
    if (!g.additive) {
      engine.setSelection(hits, { announce: false });
      return;
    }
    const next = [...g.base];
    for (const id of hits) if (!next.includes(id)) next.push(id);
    engine.setSelection(next, { announce: false });
  }

  // ---------------------------------------------------------------- move

  private startMove(pointerId: number, startPage: Point): Gesture | null {
    const engine = this.engine;
    const ids = engine
      .getSelection()
      .filter((id) => !engine.store.getNode(id)?.locked);
    const items: MoveItem[] = [];
    for (const id of ids) {
      const start = engine.positionOf(id);
      const rect = engine.measure(id);
      if (!start || !rect) continue;
      items.push({ id, start, rect, style: engine.store.getNode(id)?.style });
    }
    if (items.length === 0) {
      const flow = ids.filter(
        (id) => engine.store.getNode(id)?.parentId !== null,
      );
      if (flow.length > 0) this.syncCursorNotAllowed();
      return null;
    }
    const bounds = unionRects(items.map((i) => i.rect));
    if (!bounds) return null;
    return {
      kind: "move",
      pointerId,
      startPage,
      items,
      bounds,
      candidates: this.snapCandidates(
        items.map((i) => i.id),
        bounds,
      ),
      gestureId: engine.newGestureId(),
      moved: false,
    };
  }

  private syncCursorNotAllowed(): void {
    if (this.root) this.root.style.cursor = "not-allowed";
  }

  /** Rects to snap to: nearby artboards for artboards, siblings and parent for layers. */
  private snapCandidates(ids: readonly NodeId[], bounds: Rect): Rect[] {
    const engine = this.engine;
    const moving = new Set(ids);
    const out: Rect[] = [];
    const first = ids[0];
    const parentId = first ? this.parentOf(first) : null;
    if (parentId === null) {
      const view = engine.viewport;
      const zoom = engine.getCamera().zoom;
      const area = expandRect(bounds, view.width / zoom, view.height / zoom);
      for (const id of engine.store.index.query(area)) {
        if (moving.has(id)) continue;
        const frame = engine.displayFrame(id);
        if (frame) out.push(frame);
        if (out.length > 200) break;
      }
      return out;
    }
    const parentRect = engine.measure(parentId);
    if (parentRect) out.push(parentRect);
    const siblings = engine.store.getNode(parentId)?.children ?? [];
    for (const id of siblings.slice(0, 80)) {
      if (moving.has(id)) continue;
      const r = engine.measure(id);
      if (r) out.push(r);
    }
    return out;
  }

  private updateMove(g: Extract<Gesture, { kind: "move" }>, p: Point): void {
    const engine = this.engine;
    const page = engine.screenToPage(p);
    let dx = page.x - g.startPage.x;
    let dy = page.y - g.startPage.y;
    if (this.pointerModifiers.shift) {
      if (Math.abs(dx) > Math.abs(dy)) dy = 0;
      else dx = 0;
    }
    let guides: Guide[] = [];
    if (!this.pointerModifiers.meta) {
      const moved = { ...g.bounds, x: g.bounds.x + dx, y: g.bounds.y + dy };
      const snap = snapMove(
        moved,
        g.candidates,
        SNAP_PX / engine.getCamera().zoom,
      );
      dx += snap.dx;
      dy += snap.dy;
      guides = snap.guides;
    }
    dx = Math.round(dx);
    dy = Math.round(dy);
    const ops: CanvasOp[] = [];
    for (const item of g.items) {
      const op = engine.moveOp(item.id, dx, dy, item.start);
      if (op) ops.push(op);
    }
    if (dx !== 0 || dy !== 0) g.moved = true;
    engine.store.apply(ops, { kind: "local" });
    engine.setOverlay(null, guides);
  }

  // -------------------------------------------------------------- resize

  private startResize(
    pointerId: number,
    p: Point,
    id: NodeId,
    handle: ResizeHandle,
  ): void {
    const engine = this.engine;
    const start = engine.positionOf(id);
    const rect = engine.measure(id);
    if (!start || !rect) return;
    this.gesture = {
      kind: "resize",
      pointerId,
      startPage: engine.screenToPage(p),
      id,
      handle,
      rect,
      start,
      style: engine.store.getNode(id)?.style,
      candidates: this.snapCandidates([id], rect),
      gestureId: engine.newGestureId(),
      moved: false,
    };
    this.syncCursor();
  }

  private updateResize(
    g: Extract<Gesture, { kind: "resize" }>,
    p: Point,
  ): void {
    const engine = this.engine;
    const page = engine.screenToPage(p);
    const { rect, guides } = resizeRect(
      g.rect,
      g.handle,
      page.x - g.startPage.x,
      page.y - g.startPage.y,
      {
        keepAspect: this.pointerModifiers.shift,
        fromCenter: this.pointerModifiers.alt,
        candidates: this.pointerModifiers.meta ? [] : g.candidates,
        threshold: SNAP_PX / engine.getCamera().zoom,
      },
    );
    const op = this.resizeOp(g, rect);
    if (!op) return;
    g.moved = true;
    engine.store.apply([op], { kind: "local" });
    engine.setOverlay(null, guides);
  }

  private resizeOp(
    g: Extract<Gesture, { kind: "resize" }>,
    rect: Rect,
  ): CanvasOp | null {
    const node = this.engine.store.getNode(g.id);
    if (!node) return null;
    if (g.start.kind === "artboard")
      return { op: "update", id: g.id, patch: { frame: rect } };
    return {
      op: "update",
      id: g.id,
      patch: {
        style: {
          ...node.style,
          left: Math.round(g.start.left + (rect.x - g.rect.x)),
          top: Math.round(g.start.top + (rect.y - g.rect.y)),
          width: rect.width,
          height: rect.height,
        },
      },
    };
  }

  /** End a move or resize: report the final state as one commit. */
  private finishEdit(): void {
    const engine = this.engine;
    const g = this.gesture;
    engine.setOverlay(null, []);
    if (g.kind === "move" && g.moved) {
      const ops: CanvasOp[] = [];
      const inverse: CanvasOp[] = [];
      for (const item of g.items) {
        const node = engine.store.getNode(item.id);
        if (!node) continue;
        if (item.start.kind === "artboard") {
          ops.push({ op: "update", id: item.id, patch: { frame: node.frame } });
          inverse.push({
            op: "update",
            id: item.id,
            patch: { frame: item.start.frame },
          });
        } else {
          ops.push({ op: "update", id: item.id, patch: { style: node.style } });
          inverse.push({
            op: "update",
            id: item.id,
            patch: { style: item.style },
          });
        }
      }
      const label =
        g.items.length === 1
          ? `Move ${engine.store.getNode(g.items[0]?.id ?? "")?.name ?? "layer"}`
          : `Move ${g.items.length} layers`;
      engine.emitCommit({ ops, inverse, label, gestureId: g.gestureId });
    } else if (g.kind === "resize" && g.moved) {
      const node = engine.store.getNode(g.id);
      if (node) {
        const ops: CanvasOp[] =
          g.start.kind === "artboard"
            ? [{ op: "update", id: g.id, patch: { frame: node.frame } }]
            : [{ op: "update", id: g.id, patch: { style: node.style } }];
        const inverse: CanvasOp[] =
          g.start.kind === "artboard"
            ? [{ op: "update", id: g.id, patch: { frame: g.start.frame } }]
            : [{ op: "update", id: g.id, patch: { style: g.style } }];
        engine.emitCommit({
          ops,
          inverse,
          label: `Resize ${node.name}`,
          gestureId: g.gestureId,
        });
      }
    }
    this.gesture = { kind: "none" };
  }
}
