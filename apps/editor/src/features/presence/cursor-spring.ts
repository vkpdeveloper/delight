// The agent cursor's motion: a critically damped spring per axis, solved in
// closed form so every frame is exact whatever the frame rate. A new target
// mid-flight keeps the current position and velocity, so the cursor never
// jumps; each axis is held between where the move started and its target,
// so it never overshoots off the artboard; and it always lands by
// `springs.cursor.settleMs`.

import { useEffect, useLayoutEffect, useRef } from "react";
import { springs } from "./motion";
import type { FrameScheduler, Point } from "./types";

/** Closer than this (in canvas pixels) counts as arrived. */
const LAND_DISTANCE = 0.5;
/** Slower than this (canvas pixels per second) counts as stopped. */
const LAND_SPEED = 4;

export interface CursorSample {
  position: Point;
  velocity: Point;
  landed: boolean;
}

export interface CursorSpringOptions {
  omega?: number;
  settleMs?: number;
}

interface AxisState {
  position: number;
  velocity: number;
}

function solveAxis(
  from: number,
  to: number,
  velocity: number,
  seconds: number,
  omega: number,
): AxisState {
  const offset = from - to;
  const b = velocity + omega * offset;
  const decay = Math.exp(-omega * seconds);
  let position = to + (offset + b * seconds) * decay;
  let speed = (velocity - omega * b * seconds) * decay;
  const low = Math.min(from, to);
  const high = Math.max(from, to);
  if (position < low) {
    position = low;
    speed = 0;
  } else if (position > high) {
    position = high;
    speed = 0;
  }
  return { position, velocity: speed };
}

export class CursorSpring {
  private origin: Point;
  private target: Point;
  private velocity: Point = { x: 0, y: 0 };
  private startedAt: number;
  private settled = true;
  private readonly omega: number;
  private readonly settleMs: number;

  constructor(position: Point, now: number, options: CursorSpringOptions = {}) {
    this.origin = { x: position.x, y: position.y };
    this.target = { x: position.x, y: position.y };
    this.startedAt = now;
    this.omega = options.omega ?? springs.cursor.omega;
    this.settleMs = options.settleMs ?? springs.cursor.settleMs;
  }

  /** Where the cursor is heading. */
  get destination(): Point {
    return { x: this.target.x, y: this.target.y };
  }

  /** Whether the cursor has arrived and stopped. */
  get landed(): boolean {
    return this.settled;
  }

  /** Starts travelling to `target` from wherever the cursor is at `now`. */
  setTarget(target: Point, now: number): void {
    if (
      this.settled &&
      target.x === this.target.x &&
      target.y === this.target.y
    ) {
      return;
    }
    const current = this.sample(now);
    this.origin = current.position;
    this.velocity = current.velocity;
    this.target = { x: target.x, y: target.y };
    this.startedAt = now;
    this.settled = false;
  }

  /** Puts the cursor at `position` at once, with no travel. */
  jumpTo(position: Point, now: number): void {
    this.origin = { x: position.x, y: position.y };
    this.target = { x: position.x, y: position.y };
    this.velocity = { x: 0, y: 0 };
    this.startedAt = now;
    this.settled = true;
  }

  /** The cursor's position at `now`. Lands (and stays) once it arrives. */
  sample(now: number): CursorSample {
    if (this.settled) {
      return {
        position: { x: this.target.x, y: this.target.y },
        velocity: { x: 0, y: 0 },
        landed: true,
      };
    }
    const elapsed = Math.max(0, now - this.startedAt);
    const seconds = elapsed / 1000;
    const x = solveAxis(
      this.origin.x,
      this.target.x,
      this.velocity.x,
      seconds,
      this.omega,
    );
    const y = solveAxis(
      this.origin.y,
      this.target.y,
      this.velocity.y,
      seconds,
      this.omega,
    );
    const close =
      Math.abs(x.position - this.target.x) < LAND_DISTANCE &&
      Math.abs(y.position - this.target.y) < LAND_DISTANCE &&
      Math.hypot(x.velocity, y.velocity) < LAND_SPEED;
    if (elapsed >= this.settleMs || close) {
      this.jumpTo(this.target, now);
      return {
        position: { x: this.target.x, y: this.target.y },
        velocity: { x: 0, y: 0 },
        landed: true,
      };
    }
    return {
      position: { x: x.position, y: y.position },
      velocity: { x: x.velocity, y: y.velocity },
      landed: false,
    };
  }
}

/** Where the cursor should go, with a key that changes when the target does. */
export interface CursorGoal {
  x: number;
  y: number;
  key: string;
}

export interface UseCursorSpringOptions {
  scheduler: FrameScheduler;
  /** Jump to each target instead of travelling. */
  reducedMotion: boolean;
  /** Called with the canvas position on every frame that moves the cursor. */
  onFrame: (position: Point) => void;
  /** Called once each time the cursor reaches a new target. */
  onLand: () => void;
}

/**
 * Moves a cursor to `goal` on the spring, writing positions through
 * `onFrame` rather than React state so a moving cursor costs no renders.
 * The first goal is shown in place with no travel; later goals glide. Frames
 * run only while the cursor is moving, so a quiet page schedules nothing.
 */
export function useCursorSpring(
  goal: CursorGoal,
  options: UseCursorSpringOptions,
): void {
  const optionsRef = useRef(options);
  optionsRef.current = options;
  const springRef = useRef<CursorSpring | null>(null);
  const frameRef = useRef<number | null>(null);
  const { x, y, key } = goal;

  useLayoutEffect(() => {
    const { scheduler, reducedMotion, onFrame, onLand } = optionsRef.current;
    const target = { x, y };
    const now = scheduler.now();
    const spring = springRef.current;
    if (spring === null || reducedMotion || key === "") {
      if (frameRef.current !== null) {
        scheduler.cancelFrame(frameRef.current);
        frameRef.current = null;
      }
      springRef.current = new CursorSpring(target, now);
      onFrame(target);
      onLand();
      return;
    }
    spring.setTarget(target, now);
    if (spring.landed) {
      onLand();
      return;
    }
    if (frameRef.current !== null) {
      return;
    }
    const step = () => {
      const current = optionsRef.current;
      const active = springRef.current;
      if (active === null) {
        frameRef.current = null;
        return;
      }
      const sample = active.sample(current.scheduler.now());
      current.onFrame(sample.position);
      if (sample.landed) {
        frameRef.current = null;
        current.onLand();
        return;
      }
      frameRef.current = current.scheduler.requestFrame(step);
    };
    frameRef.current = scheduler.requestFrame(step);
  }, [x, y, key]);

  useEffect(() => {
    return () => {
      if (frameRef.current !== null) {
        optionsRef.current.scheduler.cancelFrame(frameRef.current);
        frameRef.current = null;
      }
    };
  }, []);
}
