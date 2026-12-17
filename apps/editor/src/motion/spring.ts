import type { SpringToken } from "./tokens";

/**
 * Spring maths shared by the cursor and by CSS and Web Animations, which
 * cannot run a spring themselves but can follow its curve as a `linear()`
 * easing.
 */

/**
 * How far a spring released from rest has travelled towards its target
 * after `t` seconds, from 0 at the start to 1 at rest.
 */
export function springProgress(spring: SpringToken, t: number): number {
  if (t <= 0) return 0;
  const omega = Math.sqrt(spring.stiffness / spring.mass);
  const zeta = spring.damping / criticalDampingOf(spring);
  if (Math.abs(zeta - 1) < 1e-6) {
    return 1 - Math.exp(-omega * t) * (1 + omega * t);
  }
  const decay = zeta * omega;
  if (zeta < 1) {
    const damped = omega * Math.sqrt(1 - zeta * zeta);
    const wave =
      Math.cos(damped * t) + (decay / damped) * Math.sin(damped * t);
    return 1 - Math.exp(-decay * t) * wave;
  }
  const root = omega * Math.sqrt(zeta * zeta - 1);
  const fast = -decay - root;
  const slow = -decay + root;
  const left = fast * Math.exp(slow * t) - slow * Math.exp(fast * t);
  return 1 - left / (fast - slow);
}

function criticalDampingOf(spring: SpringToken): number {
  return 2 * Math.sqrt(spring.stiffness * spring.mass);
}

/**
 * How long, in milliseconds, a spring takes to come within `precision` of
 * its target and stay there.
 */
export function springDurationMs(
  spring: SpringToken,
  precision = 0.001,
): number {
  const stepMs = 4;
  let settledSince = -1;
  for (let ms = 0; ms <= 5000; ms += stepMs) {
    const off = Math.abs(1 - springProgress(spring, ms / 1000));
    if (off <= precision) {
      if (settledSince < 0) settledSince = ms;
      if (ms - settledSince >= 100) return settledSince;
    } else {
      settledSince = -1;
    }
  }
  return 5000;
}

/**
 * A spring as a CSS `linear()` easing and the duration to run it over, for
 * CSS transitions and Web Animations on the compositor.
 */
export function springEasing(
  spring: SpringToken,
  points = 32,
): { easing: string; durationMs: number } {
  const durationMs = springDurationMs(spring);
  const stops: string[] = [];
  for (let index = 0; index <= points; index++) {
    const value =
      index === points
        ? 1
        : springProgress(spring, ((index / points) * durationMs) / 1000);
    stops.push(String(Math.round(value * 10_000) / 10_000));
  }
  return { easing: `linear(${stops.join(", ")})`, durationMs };
}

/** Whether this browser understands `linear()` easings. */
export function supportsLinearEasing(): boolean {
  return (
    typeof CSS !== "undefined" &&
    typeof CSS.supports === "function" &&
    CSS.supports("transition-timing-function", "linear(0, 1)")
  );
}

/**
 * The natural frequency (radians per second) at which a critically damped
 * spring released from rest `distance` away comes within `within` of its
 * target after exactly `ms` milliseconds.
 *
 * The distance left is `distance * (1 + w t) e^(-w t)`, so this solves
 * `(1 + x) e^(-x) = within / distance` for `x = w t` by Newton's method.
 */
export function criticalOmegaFor(
  distance: number,
  ms: number,
  within: number,
): number {
  const ratio = within / distance;
  if (!(ratio < 1) || ms <= 0) return Number.POSITIVE_INFINITY;
  const target = Math.log(ratio);
  let x = Math.max(1, -target);
  for (let step = 0; step < 50; step++) {
    const value = Math.log(1 + x) - x - target;
    const slope = 1 / (1 + x) - 1;
    const next = x - value / slope;
    if (Math.abs(next - x) < 1e-9) {
      x = next;
      break;
    }
    x = Math.max(next, 1e-6);
  }
  return x / (ms / 1000);
}
