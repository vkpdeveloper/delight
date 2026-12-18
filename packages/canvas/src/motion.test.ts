import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ARRIVE_MS,
  ARRIVE_SCALE,
  ARRIVE_STAGGER_MS,
  ARRIVE_STAGGER_STEPS,
  Motion,
  type MotionHost,
} from "./motion";
import type { ChangeOrigin, NodeId } from "./types";

interface Call {
  id: string;
  keyframes: Keyframe[];
  options: KeyframeAnimationOptions;
  animation: { cancelled: boolean };
}

/** A stand-in element that records the animations started on it. */
function fakeElement(id: string, calls: Call[]): HTMLElement {
  const listeners = new Map<string, () => void>();
  return {
    style: { scale: "" },
    isConnected: true,
    animate(keyframes: Keyframe[], options: KeyframeAnimationOptions) {
      const animation = {
        cancelled: false,
        cancel() {
          animation.cancelled = true;
          listeners.get("cancel")?.();
        },
        addEventListener(type: string, run: () => void) {
          listeners.set(type, run);
        },
      };
      calls.push({ id, keyframes, options, animation });
      return animation;
    },
  } as unknown as HTMLElement;
}

function setup(reduced = false) {
  const calls: Call[] = [];
  const elements = new Map<NodeId, HTMLElement>();
  const host: MotionHost = {
    reducedMotion: () => reduced,
    nodeElement: (id) => elements.get(id),
    artboardElement: () => undefined,
    artboardOf: () => "ab_1",
    measure: () => null,
    frameOf: () => undefined,
    flightLayer: () => null,
    requestFrame: () => {},
  };
  const motion = new Motion(host);
  const mount = (...ids: NodeId[]) => {
    for (const id of ids) elements.set(id, fakeElement(id, calls));
  };
  return { motion, calls, mount };
}

const agent: ChangeOrigin = { kind: "remote", actorId: "act_amber" };

describe("agent arrivals", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("fades and grows a new layer in, on opacity and scale only", () => {
    const { motion, calls, mount } = setup();
    motion.afterApply(["n_a"], agent, 10);
    mount("n_a");
    motion.settle(20, 20);
    expect(calls).toHaveLength(1);
    const call = calls[0];
    expect(call?.options.duration).toBe(ARRIVE_MS);
    expect(call?.keyframes).toEqual([
      { opacity: 0, scale: String(ARRIVE_SCALE) },
      { opacity: 1, scale: "1" },
    ]);
    for (const frame of call?.keyframes ?? []) {
      for (const key of Object.keys(frame)) {
        expect(["opacity", "scale"]).toContain(key);
      }
    }
  });

  it("lets a batch arrive in a few quick steps, not all at once", () => {
    const { motion, calls, mount } = setup();
    const ids = Array.from({ length: 10 }, (_, i) => `n_${i}`);
    motion.afterApply(ids, agent, 10);
    mount(...ids);
    motion.settle(20, 20);
    const delays = calls.map((call) => call.options.delay ?? 0);
    expect(delays[0]).toBe(0);
    expect(delays[1]).toBe(ARRIVE_STAGGER_MS);
    expect(Math.max(...delays)).toBe(ARRIVE_STAGGER_STEPS * ARRIVE_STAGGER_MS);
    // A delayed layer stays hidden until its step starts.
    expect(calls[1]?.options.fill).toBe("backwards");
  });

  it("keeps an actor's new layer hidden until its hold is released", () => {
    const { motion, calls, mount } = setup();
    const release = motion.hold("act_amber", 500);
    motion.afterApply(["n_a"], agent, 10);
    mount("n_a");
    motion.settle(20, 20);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.keyframes).toEqual([{ opacity: 0 }, { opacity: 0 }]);
    release();
    expect(calls[0]?.animation.cancelled).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[1]?.keyframes[1]).toEqual({ opacity: 1, scale: "1" });
  });

  it("releases a hold on its own when nobody does", () => {
    const { motion, calls, mount } = setup();
    motion.hold("act_amber", 60);
    motion.afterApply(["n_a"], agent, 10);
    mount("n_a");
    motion.settle(20, 20);
    expect(calls).toHaveLength(1);
    vi.advanceTimersByTime(59);
    expect(calls).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(calls).toHaveLength(2);
    expect(motion.isHolding("act_amber")).toBe(false);
  });

  it("never holds another actor's layers", () => {
    const { motion, calls, mount } = setup();
    motion.hold("act_cobalt", 500);
    motion.afterApply(["n_a"], agent, 10);
    mount("n_a");
    motion.settle(20, 20);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.keyframes[1]).toEqual({ opacity: 1, scale: "1" });
  });

  it("changes everything at once with reduced motion", () => {
    const { motion, calls, mount } = setup(true);
    const release = motion.hold("act_amber", 500);
    motion.afterApply(["n_a"], agent, 10);
    mount("n_a");
    motion.settle(20, 20);
    release();
    expect(calls).toHaveLength(0);
    expect(motion.isHolding("act_amber")).toBe(false);
  });

  it("does not animate the person's own changes", () => {
    const { motion, calls, mount } = setup();
    motion.afterApply(["n_a"], { kind: "local" }, 10);
    mount("n_a");
    motion.settle(20, 20);
    expect(calls).toHaveLength(0);
  });
});
