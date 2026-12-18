import { INHERITED_TEXT_PROPS } from "./dom";
import { delightEase, lerpRect, rectsEqual } from "./geometry";
import type { CanvasOp, ChangeOrigin, NodeId, Rect } from "./types";

export const MOVE_MS = 320;
export const ARRIVE_MS = 200;
export const LEAVE_MS = 160;
export const MOVE_EASING = "cubic-bezier(0.2, 0.8, 0.2, 1)";
/** Arrivals start this much smaller and grow to full size as they fade in. */
export const ARRIVE_SCALE = 0.96;
/**
 * Layers one write adds arrive one after another, this far apart, so a
 * batch reads as a few quick steps instead of everything flashing at once.
 */
export const ARRIVE_STAGGER_MS = 24;
/** At most this many steps; later layers arrive with the last step. */
export const ARRIVE_STAGGER_STEPS = 6;
/** The longest a hold on an actor's arrivals lasts if nobody releases it. */
export const MAX_HOLD_MS = 1000;

/** Most elements copied for a flight between artboards or a fade-out. */
const MAX_GHOST_NODES = 400;

export interface MotionHost {
  reducedMotion(): boolean;
  nodeElement(id: NodeId): HTMLElement | undefined;
  artboardElement(id: NodeId): HTMLElement | undefined;
  artboardOf(id: NodeId): NodeId | undefined;
  /** Page rect of a mounted node, from layout (transforms ignored). */
  measure(id: NodeId): Rect | null;
  frameOf(artboardId: NodeId): Rect | undefined;
  /** Page-space layer above artboards, inside the camera transform. */
  flightLayer(): HTMLElement | null;
  requestFrame(): void;
}

interface PendingMove {
  from: Rect;
  fromArtboard: NodeId | undefined;
  ghost: HTMLElement | null;
  started: number;
}

interface ArtboardTween {
  from: Rect;
  to: Rect;
  start: number;
}

interface Arrival {
  /** When the layer was added. */
  at: number;
  /** The actor that added it, when known. */
  actor: string | undefined;
  /** How long after the others of its write it starts. */
  delay: number;
  /**
   * The hold on its actor when it came in, if any. A later hold never keeps
   * it back longer.
   */
  hold?: number;
}

interface HeldArrival {
  el: HTMLElement;
  actor: string;
  /** The hold it waits for. */
  token: number;
  delay: number;
  /** Keeps the layer invisible while it waits. */
  hiding: Animation | null;
}

interface Hold {
  id: number;
  timer: ReturnType<typeof setTimeout> | null;
}

function isAgentOrigin(origin: ChangeOrigin): boolean {
  return origin.kind === "remote";
}

function originActor(origin: ChangeOrigin): string | undefined {
  return origin.kind === "remote"
    ? (origin.actorId ?? origin.agentId)
    : undefined;
}

/** Arrival keyframes: a fade with a slight grow, on transform-free props. */
function arriveKeyframes(el: HTMLElement): Keyframe[] {
  // `scale` is its own property, so it never fights the layer's own
  // transform. A layer that sets `scale` itself only fades.
  if (el.style.scale !== "" && el.style.scale !== "none") {
    return [{ opacity: 0 }, { opacity: 1 }];
  }
  return [
    { opacity: 0, scale: String(ARRIVE_SCALE) },
    { opacity: 1, scale: "1" },
  ];
}

function tooLarge(el: Element, limit: number): boolean {
  return el.getElementsByTagName("*").length > limit;
}

/**
 * Motion for changes made by agents and other people. Elements an agent
 * adds fade in; elements it moves glide from where they were; elements it
 * moves to another artboard fly there as a copy; artboards it moves slide.
 * Changes the person makes themselves are never animated.
 *
 * Every animation uses transform and opacity only, through the Web
 * Animations API, so the compositor runs it without layout.
 */
export class Motion {
  private moves = new Map<NodeId, PendingMove>();
  private arrivals = new Map<NodeId, Arrival>();
  private held = new Map<NodeId, HeldArrival>();
  private holds = new Map<string, Hold[]>();
  private holdSeq = 0;
  private artboardArrivals = new Map<NodeId, number>();
  private artboardTweens = new Map<NodeId, ArtboardTween>();
  private artboardStarted = new Set<NodeId>();
  private animations = 0;

  constructor(private readonly host: MotionHost) {}

  get busy(): boolean {
    return (
      this.animations > 0 ||
      this.artboardTweens.size > 0 ||
      this.artboardArrivals.size > 0
    );
  }

  /** Before an agent's ops apply: note where moved things are right now. */
  beforeApply(
    ops: readonly CanvasOp[],
    origin: ChangeOrigin,
    now: number,
  ): void {
    if (!isAgentOrigin(origin) || this.host.reducedMotion()) return;
    for (const op of ops) {
      if (op.op === "move") {
        this.captureMove(op.id, now, op.parentId);
      } else if (op.op === "update") {
        const patch = op.patch;
        const artboardFrame = this.host.frameOf(op.id);
        if (
          artboardFrame &&
          patch.frame &&
          !rectsEqual(artboardFrame, patch.frame)
        ) {
          const from = this.artboardFrame(op.id, now) ?? artboardFrame;
          this.artboardTweens.set(op.id, { from, to: patch.frame, start: now });
          this.host.requestFrame();
        } else if (
          !artboardFrame &&
          (patch.style || patch.className !== undefined)
        ) {
          this.captureMove(op.id, now, undefined);
        }
      } else if (op.op === "delete") {
        this.fadeOut(op.id);
      }
    }
  }

  /** After an agent's ops apply: note what it added. */
  afterApply(
    insertedRoots: readonly NodeId[],
    origin: ChangeOrigin,
    now: number,
  ): void {
    if (!isAgentOrigin(origin) || this.host.reducedMotion()) return;
    const actor = originActor(origin);
    let step = 0;
    for (const id of insertedRoots) {
      if (this.host.frameOf(id)) {
        this.artboardArrivals.set(id, now);
      } else {
        const delay = Math.min(step, ARRIVE_STAGGER_STEPS) * ARRIVE_STAGGER_MS;
        step++;
        const hold =
          actor === undefined ? undefined : this.holds.get(actor)?.at(-1)?.id;
        this.arrivals.set(id, { at: now, actor, delay, hold });
      }
    }
    if (insertedRoots.length > 0) this.host.requestFrame();
  }

  /**
   * Keeps the layers `actor` adds invisible until the returned function is
   * called, or `maxMs` passes. The editor uses this to let an agent's
   * cursor reach a new layer before the layer arrives: the change is
   * already laid out, so the cursor knows where to go, but nobody sees it
   * until the cursor lands. With reduced motion nothing is held.
   */
  hold(actor: string, maxMs = MAX_HOLD_MS): () => void {
    if (this.host.reducedMotion()) return () => {};
    const token: Hold = { id: ++this.holdSeq, timer: null };
    const tokens = this.holds.get(actor) ?? [];
    tokens.push(token);
    this.holds.set(actor, tokens);
    const release = () => this.releaseHold(actor, token);
    if (typeof setTimeout === "function") {
      token.timer = setTimeout(
        release,
        Math.max(0, Math.min(maxMs, MAX_HOLD_MS)),
      );
    }
    return release;
  }

  /** Whether anything `actor` adds is being held back right now. */
  isHolding(actor: string): boolean {
    return this.holds.has(actor);
  }

  private releaseHold(actor: string, token: Hold): void {
    if (token.timer !== null) clearTimeout(token.timer);
    token.timer = null;
    const tokens = this.holds.get(actor);
    if (!tokens) return;
    const index = tokens.indexOf(token);
    if (index < 0) return;
    tokens.splice(index, 1);
    if (tokens.length === 0) this.holds.delete(actor);
    for (const [id, item] of this.held) {
      if (item.actor !== actor || item.token !== token.id) continue;
      this.held.delete(id);
      item.hiding?.cancel();
      if (item.el.isConnected) this.arrive(item.el, item.delay);
    }
    this.host.requestFrame();
  }

  private arrive(el: HTMLElement, delay: number): void {
    this.run(el, arriveKeyframes(el), ARRIVE_MS, "ease-out", undefined, {
      delay,
      fill: delay > 0 ? "backwards" : "none",
    });
  }

  private hide(el: HTMLElement): Animation | null {
    if (typeof el.animate !== "function") return null;
    try {
      return el.animate([{ opacity: 0 }, { opacity: 0 }], {
        duration: MAX_HOLD_MS + ARRIVE_MS,
        fill: "both",
      });
    } catch {
      return null;
    }
  }

  private captureMove(
    id: NodeId,
    now: number,
    newParent: NodeId | null | undefined,
  ): void {
    const el = this.host.nodeElement(id);
    if (!el) return;
    const from = this.host.measure(id);
    if (!from) return;
    const fromArtboard = this.host.artboardOf(id);
    let ghost: HTMLElement | null = null;
    const toArtboard =
      newParent === undefined
        ? fromArtboard
        : newParent === null
          ? undefined
          : (this.host.artboardOf(newParent) ?? newParent);
    if (toArtboard !== fromArtboard) ghost = this.makeGhost(el, from);
    this.moves.set(id, { from, fromArtboard, ghost, started: now });
  }

  private makeGhost(el: HTMLElement, at: Rect): HTMLElement | null {
    const layer = this.host.flightLayer();
    if (!layer || tooLarge(el, MAX_GHOST_NODES)) return null;
    const ghost = el.cloneNode(true) as HTMLElement;
    const cs = getComputedStyle(el);
    for (const prop of INHERITED_TEXT_PROPS) {
      ghost.style.setProperty(prop, cs.getPropertyValue(prop));
    }
    ghost.removeAttribute("data-node-id");
    for (const child of ghost.querySelectorAll("[data-node-id]")) {
      child.removeAttribute("data-node-id");
    }
    ghost.style.position = "absolute";
    ghost.style.left = `${at.x}px`;
    ghost.style.top = `${at.y}px`;
    ghost.style.width = `${at.width}px`;
    ghost.style.height = `${at.height}px`;
    ghost.style.margin = "0";
    ghost.style.translate = "none";
    ghost.style.pointerEvents = "none";
    ghost.setAttribute("aria-hidden", "true");
    layer.appendChild(ghost);
    return ghost;
  }

  private fadeOut(id: NodeId): void {
    const el = this.host.nodeElement(id);
    const at = el ? this.host.measure(id) : null;
    if (!el || !at) return;
    const ghost = this.makeGhost(el, at);
    if (!ghost) return;
    this.run(ghost, [{ opacity: 1 }, { opacity: 0 }], LEAVE_MS, "ease-in", () =>
      ghost.remove(),
    );
  }

  /**
   * After React has rendered a flush: start the animations waiting for it.
   * Anything captured before `flushedAt` whose element still isn't there
   * never rendered (its artboard isn't mounted, say); a copy in flight then
   * fades out where it is instead of hanging there.
   */
  settle(flushedAt: number, now: number): void {
    for (const [id, arrival] of this.arrivals) {
      if (arrival.at > flushedAt) continue;
      this.arrivals.delete(id);
      const el = this.host.nodeElement(id);
      if (!el) continue;
      const actor = arrival.actor;
      const token =
        actor === undefined || arrival.hold === undefined
          ? undefined
          : this.holds.get(actor)?.find((held) => held.id === arrival.hold);
      if (actor !== undefined && token !== undefined) {
        this.held.get(id)?.hiding?.cancel();
        this.held.set(id, {
          el,
          actor,
          token: token.id,
          delay: arrival.delay,
          hiding: this.hide(el),
        });
        continue;
      }
      this.arrive(el, arrival.delay);
    }
    for (const [id, at] of this.artboardArrivals) {
      if (at > flushedAt || this.artboardStarted.has(id)) continue;
      const el = this.host.artboardElement(id);
      if (el) {
        this.artboardStarted.add(id);
        this.run(el, [{ opacity: 0 }, { opacity: 1 }], ARRIVE_MS, "ease-out");
      }
    }
    for (const [id, move] of this.moves) {
      if (move.started > flushedAt) continue;
      this.moves.delete(id);
      const el = this.host.nodeElement(id);
      const to = el ? this.host.measure(id) : null;
      if (!el || !to || now - move.started > 1000) {
        const ghost = move.ghost;
        if (ghost) {
          this.run(
            ghost,
            [{ opacity: 1 }, { opacity: 0 }],
            LEAVE_MS,
            "ease-in",
            () => ghost.remove(),
          );
        }
        continue;
      }
      this.finishMove(el, move, to);
    }
  }

  private finishMove(el: HTMLElement, move: PendingMove, to: Rect): void {
    if (move.ghost) {
      const ghost = move.ghost;
      const dx = to.x - move.from.x;
      const dy = to.y - move.from.y;
      // The element waits, hidden, at its new place while its copy flies in.
      this.run(el, [{ opacity: 0 }, { opacity: 0 }], MOVE_MS, "linear");
      this.run(
        ghost,
        [
          { transform: "translate(0px, 0px)" },
          { transform: `translate(${dx}px, ${dy}px)` },
        ],
        MOVE_MS,
        MOVE_EASING,
        () => ghost.remove(),
      );
      return;
    }
    const dx = move.from.x - to.x;
    const dy = move.from.y - to.y;
    if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
    this.run(
      el,
      [
        { transform: `translate(${dx}px, ${dy}px)` },
        { transform: "translate(0px, 0px)" },
      ],
      MOVE_MS,
      MOVE_EASING,
      undefined,
      "add",
    );
  }

  /** The frame an artboard is drawn at right now, mid-slide or not. */
  artboardFrame(id: NodeId, now: number): Rect | undefined {
    const tween = this.artboardTweens.get(id);
    if (!tween) return undefined;
    const t = (now - tween.start) / MOVE_MS;
    if (t >= 1) return undefined;
    return lerpRect(tween.from, tween.to, delightEase(Math.max(0, t)));
  }

  /** 0 to 1 opacity for an artboard an agent just added. */
  artboardAlpha(id: NodeId, now: number): number {
    const at = this.artboardArrivals.get(id);
    if (at === undefined) return 1;
    const t = (now - at) / ARRIVE_MS;
    if (t >= 1) return 1;
    return Math.max(0, 1 - (1 - t) * (1 - t));
  }

  /** Advance artboard slides; returns the artboards whose frame moved. */
  tick(now: number): NodeId[] {
    const moved: NodeId[] = [];
    for (const [id, tween] of this.artboardTweens) {
      moved.push(id);
      const el = this.host.artboardElement(id);
      const current = this.artboardFrame(id, now);
      if (!current) {
        this.artboardTweens.delete(id);
        if (el) el.style.translate = "";
        continue;
      }
      if (el) {
        el.style.translate = `${current.x - tween.to.x}px ${current.y - tween.to.y}px`;
      }
    }
    for (const [id, at] of this.artboardArrivals) {
      if (now - at >= ARRIVE_MS) {
        this.artboardArrivals.delete(id);
        this.artboardStarted.delete(id);
      }
    }
    return moved;
  }

  private run(
    el: HTMLElement,
    keyframes: Keyframe[],
    duration: number,
    easing: string,
    done?: () => void,
    composite?: CompositeOperation | KeyframeAnimationOptions,
  ): void {
    if (typeof el.animate !== "function") {
      done?.();
      return;
    }
    const extra: KeyframeAnimationOptions =
      typeof composite === "string" ? { composite } : (composite ?? {});
    try {
      const animation = el.animate(keyframes, {
        duration,
        easing,
        ...extra,
      });
      this.animations++;
      const finish = () => {
        this.animations--;
        done?.();
      };
      animation.addEventListener("finish", finish, { once: true });
      animation.addEventListener("cancel", finish, { once: true });
    } catch {
      done?.();
    }
  }

  clear(): void {
    for (const move of this.moves.values()) move.ghost?.remove();
    this.moves.clear();
    this.arrivals.clear();
    for (const item of this.held.values()) item.hiding?.cancel();
    this.held.clear();
    for (const tokens of this.holds.values()) {
      for (const token of tokens) {
        if (token.timer !== null) clearTimeout(token.timer);
      }
    }
    this.holds.clear();
    this.artboardArrivals.clear();
    this.artboardTweens.clear();
    this.artboardStarted.clear();
  }
}
