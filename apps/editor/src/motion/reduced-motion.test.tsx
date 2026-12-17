// @vitest-environment jsdom
import { act, cleanup, render, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createManualClock } from "./clock";
import { CursorSpring, useCursorSpring } from "./cursor-spring";
import { animateLayout, glideElement, playLayoutDelta } from "./layout";
import { Presence } from "./presence";
import {
  arrive,
  glide,
  instantTransition,
  leave,
  presenceMotion,
} from "./presets";
import {
  isAgentMotionOn,
  isReducedMotion,
  useAgentMotion,
  useReducedMotion,
} from "./reduced-motion";
import { MotionRoot } from "./root";
import { createAgentWriteSequencer, type SequencedPatch } from "./sequence";
import { amberFalcon, onNode } from "./testing/fixtures";
import { type ReducedMotionStub, stubReducedMotion } from "./testing/media";
import type { MotionPreset, PresenceKind } from "./types";

type NamedPatch = SequencedPatch & { name: string };

const kinds: PresenceKind[] = ["panel", "drawer", "sheet", "popover"];

/** A reduced preset moves nothing and changes at once. */
function expectReduced(preset: MotionPreset) {
  for (const target of [preset.initial, preset.animate, preset.exit]) {
    expect(Object.keys(target).sort()).toEqual(
      "transition" in target ? ["opacity", "transition"] : ["opacity"],
    );
  }
  expect(preset.animate.transition).toEqual(instantTransition);
  expect(preset.exit.transition).toEqual(instantTransition);
}

function fakeElement() {
  const element = document.createElement("div");
  const animate = vi.fn();
  element.animate = animate;
  return { element, animate };
}

let media: ReducedMotionStub;

beforeEach(() => {
  media = stubReducedMotion(true);
});

afterEach(() => {
  cleanup();
  media.restore();
  document.documentElement.removeAttribute("data-motion");
  document.documentElement.removeAttribute("data-agent-motion");
});

describe("reduced motion", () => {
  it("is read from the media query", () => {
    expect(isReducedMotion()).toBe(true);
    expect(renderHook(() => useReducedMotion()).result.current).toBe(true);
    media.set(false);
    expect(isReducedMotion()).toBe(false);
  });

  it("follows the media query as it changes", () => {
    const { result } = renderHook(() => useReducedMotion());
    act(() => media.set(false));
    expect(result.current).toBe(false);
    act(() => media.set(true));
    expect(result.current).toBe(true);
  });

  it("is also read from the editor's own setting", async () => {
    media.set(false);
    const { result } = renderHook(() => useReducedMotion());
    expect(result.current).toBe(false);
    await act(async () => {
      document.documentElement.dataset.motion = "reduced";
    });
    expect(result.current).toBe(true);
    expect(isReducedMotion()).toBe(true);
  });

  it("turns agent motion off, and the editor can turn only that off", () => {
    expect(isAgentMotionOn()).toBe(false);
    expect(renderHook(() => useAgentMotion()).result.current).toBe(false);
    media.set(false);
    expect(isAgentMotionOn()).toBe(true);
    document.documentElement.dataset.agentMotion = "off";
    expect(isAgentMotionOn()).toBe(false);
    expect(isReducedMotion()).toBe(false);
  });

  it("gives every presence kind its reduced variant", () => {
    const reduced = renderHook(() => useReducedMotion()).result.current;
    for (const kind of kinds) {
      expectReduced(presenceMotion(kind, { reduced }));
      expectReduced(presenceMotion(kind, { reduced, side: "right" }));
    }
  });

  it("gives arrive, leave and glide their reduced variants", () => {
    const reduced = renderHook(() => useReducedMotion()).result.current;
    expectReduced(arrive({ reduced }));
    expect(leave({ reduced })).toEqual({
      opacity: 0,
      transition: instantTransition,
    });
    expect(glide({ reduced })).toEqual(instantTransition);
  });

  it("makes layout animations instant", () => {
    const { element, animate } = fakeElement();
    const first = { x: 0, y: 0, width: 10, height: 10 };
    const moved = { x: 200, y: 40, width: 10, height: 10 };
    expect(animateLayout(element, first)).toBeNull();
    expect(glideElement(element, first, moved)).toBeNull();
    const delta = { x: 50, y: 0, scaleX: 1, scaleY: 1 };
    expect(playLayoutDelta(element, delta)).toBeNull();
    expect(animate).not.toHaveBeenCalled();
  });

  it("makes the cursor jump straight to its target", () => {
    const clock = createManualClock();
    const landings: number[] = [];
    const spring = new CursorSpring({
      clock,
      reduced: isReducedMotion,
      onFrame: () => undefined,
      onLand: () => landings.push(clock.now()),
    });
    spring.moveTo({ x: 0, y: 0 });
    spring.moveTo({ x: 600, y: 300 });
    expect(spring.current).toEqual({ x: 600, y: 300 });
    expect(landings).toEqual([0, 0]);
  });

  it("makes the cursor hook jump too", () => {
    const clock = createManualClock();
    const resolve = () => ({ point: { x: 300, y: 120 } });
    const { result, rerender } = renderHook(
      ({ nodeId }) => useCursorSpring(onNode(nodeId), { resolve, clock }),
      { initialProps: { nodeId: "n_first0001" } },
    );
    expect(result.current.visible).toBe(true);
    rerender({ nodeId: "n_second001" });
    expect(result.current.landed).toBe(true);
    expect(result.current.x.get()).toBe(300);
  });

  it("lets an agent's change through without waiting for its cursor", () => {
    const clock = createManualClock();
    const arrived: string[] = [];
    const sequencer = createAgentWriteSequencer<NamedPatch>({
      clock,
      moveCursor: () => undefined,
      arrive: (patch) => arrived.push(patch.name),
    });
    sequencer.presence({ actor: amberFalcon, cursor: onNode("n_title0001") });
    sequencer.patch({
      name: "title",
      subscriptionId: "sub_artboard001",
      actorId: amberFalcon.id,
      cursor: onNode("n_title0001"),
    });
    expect(arrived).toEqual(["title"]);
  });

  it("still shows and hides presence content", async () => {
    const view = render(
      <MotionRoot>
        <Presence show kind="panel" aria-label="Layers">
          Layers
        </Presence>
      </MotionRoot>,
    );
    expect(view.getByLabelText("Layers").textContent).toBe("Layers");
    view.rerender(
      <MotionRoot>
        <Presence show={false} kind="panel" aria-label="Layers">
          Layers
        </Presence>
      </MotionRoot>,
    );
    await vi.waitFor(() => expect(view.queryByLabelText("Layers")).toBeNull());
  });
});
