import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { springDurationMs, springEasing, springProgress } from "./spring";
import {
  agentTimings,
  criticalDamping,
  cssEasing,
  durations,
  easings,
  springs,
} from "./tokens";

// Under jsdom, import.meta.url is not a file URL, so read from the folder.
const here = import.meta.dirname ?? resolve(process.cwd(), "src/motion");
const css = readFileSync(resolve(here, "motion.css"), "utf8");

/** The custom properties in one block of motion.css. */
function properties(block: string): Map<string, string> {
  const found = new Map<string, string>();
  for (const match of block.matchAll(/(--motion-[a-z-]+):\s*([^;]+);/g)) {
    found.set(match[1] ?? "", (match[2] ?? "").trim());
  }
  return found;
}

function block(selector: string): string {
  const start = css.indexOf(selector);
  expect(start).toBeGreaterThanOrEqual(0);
  return css.slice(start, css.indexOf("}", start));
}

function kebab(name: string): string {
  return name.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
}

describe("motion tokens", () => {
  it("has the durations the build plan names", () => {
    expect(durations).toEqual({ instant: 0, fast: 120, base: 180, slow: 280 });
  });

  it("matches motion.css", () => {
    const root = properties(block(":root {"));
    for (const [name, ms] of Object.entries(durations)) {
      expect(root.get(`--motion-duration-${name}`)).toBe(`${ms}ms`);
    }
    for (const [name, curve] of Object.entries(easings)) {
      expect(root.get(`--motion-ease-${name}`)).toBe(cssEasing(curve));
    }
    for (const [name, spring] of Object.entries(springs)) {
      for (const [part, value] of Object.entries(spring)) {
        expect(root.get(`--motion-spring-${name}-${part}`)).toBe(String(value));
      }
    }
    expect(root.get("--motion-agent-lead")).toBe(`${agentTimings.maxLeadMs}ms`);
    for (const key of ["contentFadeMs", "outlineHoldMs", "outlineFadeMs"]) {
      const ms = agentTimings[key as keyof typeof agentTimings];
      const name = kebab(key.replace(/Ms$/, ""));
      expect(root.get(`--motion-agent-${name}`)).toBe(`${ms}ms`);
    }
  });

  it("zeroes every duration under reduced motion", () => {
    for (const selector of [
      "@media (prefers-reduced-motion: reduce)",
      ':root[data-motion="reduced"]',
    ]) {
      const reduced = properties(block(selector));
      expect(reduced.size).toBeGreaterThan(0);
      for (const name of ["fast", "base", "slow"]) {
        expect(reduced.get(`--motion-duration-${name}`)).toBe("0ms");
      }
      expect(reduced.get("--motion-agent-content-fade")).toBe("0ms");
    }
  });

  it("never lets a spring overshoot", () => {
    for (const spring of Object.values(springs)) {
      expect(spring.damping).toBeGreaterThanOrEqual(criticalDamping(spring));
      let previous = 0;
      for (let ms = 0; ms <= 1000; ms += 4) {
        const progress = springProgress(spring, ms / 1000);
        expect(progress).toBeLessThanOrEqual(1);
        expect(progress).toBeGreaterThanOrEqual(previous);
        previous = progress;
      }
    }
  });

  it("settles every spring in under half a second", () => {
    for (const spring of Object.values(springs)) {
      expect(springDurationMs(spring)).toBeLessThan(500);
    }
  });

  it("writes springs as linear() easings for CSS and Web Animations", () => {
    const { easing, durationMs } = springEasing(springs.panel);
    expect(easing.startsWith("linear(0, ")).toBe(true);
    expect(easing.endsWith(", 1)")).toBe(true);
    expect(durationMs).toBe(springDurationMs(springs.panel));
  });
});
