import type { CursorTarget, Point, Rect } from "@delight/protocol";
import { type MotionValue, useMotionValue } from "motion/react";
import { useEffect, useRef, useState } from "react";
import { type MotionClock, systemClock } from "./clock";
import { useReducedMotion } from "./reduced-motion";
import { criticalOmegaFor } from "./spring";
import { cursorTravel } from "./tokens";

/**
 * An agent's cursor travelling between presence updates.
 *
 * The cursor follows a critically damped spring whose frequency is chosen
 * from the distance, so it always lands between `cursorTravel.minMs` and
 * `cursorTravel.maxMs` after it sets off and never overshoots: the spring
 * cannot cross its target, any velocity left from an earlier move that
 * would carry it past is trimmed, and every point is clamped to the
 * artboard it works in. The first position is a jump, because a cursor
 * that has not been anywhere yet has nowhere to travel from.
 */

export interface CursorSpringOptions {
  /** Called on every frame with the cursor's new position. */
  onFrame: (point: Point) => void;
  /** Called when the cursor reaches its target. */
  onLand?: () => void;
  clock?: MotionClock;
  /** Returns true while motion is reduced: the cursor then jumps. */
  reduced?: () => boolean;
}

interface Flight {
  target: Point;
  /** Where the cursor started, relative to the target. */
  offset: Point;
  /** Its starting velocity, in pixels per second. */
  velocity: Point;
  omega: number;
  startedAt: number;
  /** When it should have landed, as a safety net for odd velocities. */
  deadline: number;
}

/** How long a move of `distance` pixels takes, in milliseconds. */
export function cursorTravelMs(distance: number): number {
  const { minMs, maxMs, fullDistance } = cursorTravel;
  const share = Math.min(1, Math.max(0, distance / fullDistance));
  return minMs + (maxMs - minMs) * share;
}

function clampPoint(point: Point, bounds?: Rect): Point {
  if (!bounds) return point;
  return {
    x: Math.min(bounds.x + bounds.width, Math.max(bounds.x, point.x)),
    y: Math.min(bounds.y + bounds.height, Math.max(bounds.y, point.y)),
  };
}

/** Trims a starting velocity that would carry the spring past zero. */
function safeVelocity(offset: number, velocity: number, omega: number) {
  if (offset * velocity < 0 && Math.abs(velocity) > omega * Math.abs(offset)) {
    return -omega * offset;
  }
  return velocity;
}

export class CursorSpring {
  private readonly clock: MotionClock;
  private readonly options: CursorSpringOptions;
  private position: Point | undefined;
  private bounds: Rect | undefined;
  private flight: Flight | undefined;
  private frame: number | undefined;

  constructor(options: CursorSpringOptions) {
    this.options = options;
    this.clock = options.clock ?? systemClock;
  }

  /** Where the cursor is now, or undefined before its first target. */
  get current(): Point | undefined {
    return this.position;
  }

  /** True when the cursor is at rest on its target. */
  get landed(): boolean {
    return this.flight === undefined;
  }

  /** Where the cursor is heading, or where it rests. */
  get target(): Point | undefined {
    return this.flight?.target ?? this.position;
  }

  /**
   * Sends the cursor to `point`, kept inside `bounds` (the artboard it
   * works in) all the way there.
   */
  moveTo(point: Point, bounds?: Rect): void {
    this.bounds = bounds;
    const target = clampPoint(point, bounds);
    const reduced = this.options.reduced?.() ?? false;
    if (!this.position || reduced) {
      this.jumpTo(target, bounds);
      return;
    }
    if (
      this.flight &&
      this.flight.target.x === target.x &&
      this.flight.target.y === target.y
    ) {
      return;
    }
    const now = this.clock.now();
    const state = this.sample(now);
    const offset = { x: state.at.x - target.x, y: state.at.y - target.y };
    const distance = Math.hypot(offset.x, offset.y);
    if (distance < cursorTravel.landDistance) {
      this.jumpTo(target, bounds);
      return;
    }
    const travelMs = cursorTravelMs(distance);
    const omega = criticalOmegaFor(
      distance,
      travelMs,
      cursorTravel.landDistance / 2,
    );
    this.flight = {
      target,
      offset,
      velocity: {
        x: safeVelocity(offset.x, state.velocity.x, omega),
        y: safeVelocity(offset.y, state.velocity.y, omega),
      },
      omega,
      startedAt: now,
      deadline: now + travelMs + 200,
    };
    this.schedule();
  }

  /** Puts the cursor straight on `point` and reports that it landed. */
  jumpTo(point: Point, bounds?: Rect): void {
    this.cancelFrame();
    this.bounds = bounds;
    this.flight = undefined;
    this.position = clampPoint(point, bounds);
    this.options.onFrame(this.position);
    this.options.onLand?.();
  }

  /** Stops any travel where the cursor is, without reporting a landing. */
  stop(): void {
    this.cancelFrame();
    this.flight = undefined;
  }

  private sample(now: number): { at: Point; velocity: Point } {
    const flight = this.flight;
    const at = this.position ?? { x: 0, y: 0 };
    if (!flight) return { at, velocity: { x: 0, y: 0 } };
    const t = Math.max(0, now - flight.startedAt) / 1000;
    const decay = Math.exp(-flight.omega * t);
    const axis = (offset: number, velocity: number, target: number) => {
      const lead = velocity + flight.omega * offset;
      return {
        at: target + (offset + lead * t) * decay,
        velocity: (velocity - flight.omega * lead * t) * decay,
      };
    };
    const x = axis(flight.offset.x, flight.velocity.x, flight.target.x);
    const y = axis(flight.offset.y, flight.velocity.y, flight.target.y);
    return {
      at: clampPoint({ x: x.at, y: y.at }, this.bounds),
      velocity: { x: x.velocity, y: y.velocity },
    };
  }

  private schedule(): void {
    if (this.frame !== undefined) return;
    this.frame = this.clock.requestFrame((time) => {
      this.frame = undefined;
      this.tick(time);
    });
  }

  private cancelFrame(): void {
    if (this.frame === undefined) return;
    this.clock.cancelFrame(this.frame);
    this.frame = undefined;
  }

  private tick(time: number): void {
    const flight = this.flight;
    if (!flight) return;
    const { at } = this.sample(time);
    const left = Math.hypot(at.x - flight.target.x, at.y - flight.target.y);
    if (left < cursorTravel.landDistance || time >= flight.deadline) {
      this.jumpTo(flight.target, this.bounds);
      return;
    }
    this.position = at;
    this.options.onFrame(at);
    this.schedule();
  }
}

/** Where a cursor target is on screen, and the artboard it must stay in. */
export interface ResolvedCursor {
  point: Point;
  bounds?: Rect;
}

export interface UseCursorSpringOptions {
  /**
   * Turns a presence cursor into a point: a `point` target's own x and y,
   * or where a `node` target's node is. Return undefined while it is not
   * known yet; the cursor then stays where it is.
   */
  resolve: (target: CursorTarget) => ResolvedCursor | undefined;
  /** Called each time the cursor lands on a target. */
  onLand?: (target: CursorTarget) => void;
  clock?: MotionClock;
  /** Overrides the reduced-motion preference, mainly for tests. */
  reduced?: boolean;
}

export interface CursorSpringState {
  /** Bind these to the cursor element's `style` as `x` and `y`. */
  x: MotionValue<number>;
  y: MotionValue<number>;
  /** False until the cursor has had a position to show. */
  visible: boolean;
  /** True while the cursor rests on its latest target. */
  landed: boolean;
}

function cursorKey(target: CursorTarget | undefined): string {
  if (!target) return "";
  if (target.kind === "node") {
    return `node:${target.artboardId}:${target.nodeId}`;
  }
  return `point:${target.artboardId}:${target.x}:${target.y}`;
}

/**
 * Moves an agent's cursor smoothly to each new presence cursor. Position
 * changes go straight to motion values, so the cursor moves every frame
 * without re-rendering React.
 */
export function useCursorSpring(
  target: CursorTarget | undefined,
  options: UseCursorSpringOptions,
): CursorSpringState {
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const [visible, setVisible] = useState(false);
  const [landed, setLanded] = useState(true);
  const preferReduced = useReducedMotion();
  const reduced = options.reduced ?? preferReduced;

  const latest = useRef({ target, options, reduced });
  latest.current = { target, options, reduced };

  const springRef = useRef<CursorSpring | undefined>(undefined);
  if (!springRef.current) {
    springRef.current = new CursorSpring({
      clock: options.clock,
      reduced: () => latest.current.reduced,
      onFrame: (point) => {
        x.set(point.x);
        y.set(point.y);
      },
      onLand: () => {
        setLanded(true);
        const { target: landedOn, options: current } = latest.current;
        if (landedOn) current.onLand?.(landedOn);
      },
    });
  }

  const key = cursorKey(target);
  useEffect(() => {
    const spring = springRef.current;
    const current = latest.current.target;
    if (!spring || key === "" || !current) return;
    const resolved = latest.current.options.resolve(current);
    if (!resolved) return;
    setVisible(true);
    spring.moveTo(resolved.point, resolved.bounds);
    if (!spring.landed) setLanded(false);
  }, [key]);

  useEffect(() => () => springRef.current?.stop(), []);

  return { x, y, visible, landed };
}
