import type { Patch } from "@delight/protocol";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, type Mock, test, vi } from "vitest";
import {
  amberFalcon,
  nodeCursor,
  PAGE_ID,
  presenceOf,
} from "@/features/presence/fixtures";
import { createPresenceStore } from "@/features/presence/store";
import { createManualScheduler } from "@/features/presence/testing";
import { AgentsAtWork } from "./agents-at-work";
import type {
  AgentCanvas,
  CanvasCamera,
  CanvasNavigation,
  CanvasRect,
} from "./types";

afterEach(() => {
  cleanup();
});

const ARTBOARD: CanvasRect = { x: 0, y: 0, width: 1280, height: 900 };

interface FakeCanvas extends AgentCanvas {
  rects: Map<string, CanvasRect>;
  ids: Set<string>;
  moveCamera(camera: CanvasCamera): void;
  navigate(kind: CanvasNavigation): void;
  changeStore(): void;
  holdArrivals: Mock<AgentCanvas["holdArrivals"]>;
  scrollIntoView: Mock<AgentCanvas["scrollIntoView"]>;
}

function fakeCanvas(): FakeCanvas {
  let camera: CanvasCamera = { x: 0, y: 0, zoom: 1 };
  const cameraListeners = new Set<() => void>();
  const navigationListeners = new Set<(kind: CanvasNavigation) => void>();
  const storeListeners = new Set<() => void>();
  const rects = new Map<string, CanvasRect>([
    ["ab_homedesktop1", ARTBOARD],
    ["n_header000001", { x: 100, y: 100, width: 200, height: 40 }],
  ]);
  const ids = new Set(rects.keys());
  return {
    rects,
    ids,
    store: {
      has: (id) => ids.has(id),
      onChange(listener) {
        storeListeners.add(listener);
        return () => storeListeners.delete(listener);
      },
    },
    getCamera: () => camera,
    subscribeCamera(listener) {
      cameraListeners.add(listener);
      return () => cameraListeners.delete(listener);
    },
    subscribeUserNavigation(listener) {
      navigationListeners.add(listener);
      return () => navigationListeners.delete(listener);
    },
    measure: (id) => rects.get(id) ?? null,
    displayFrame: (id) => (id === "ab_homedesktop1" ? ARTBOARD : undefined),
    isDrawn: (id) => rects.has(id),
    holdArrivals: vi.fn<AgentCanvas["holdArrivals"]>(() => () => undefined),
    scrollIntoView: vi.fn<AgentCanvas["scrollIntoView"]>(),
    moveCamera(next) {
      camera = next;
      for (const listener of Array.from(cameraListeners)) listener();
    },
    navigate(kind) {
      for (const listener of Array.from(navigationListeners)) listener(kind);
    },
    changeStore() {
      for (const listener of Array.from(storeListeners)) listener();
    },
  };
}

function setup(
  props: {
    followActorId?: string | null;
    agentMotion?: boolean;
    onUserNavigate?: () => void;
  } = {},
) {
  const scheduler = createManualScheduler();
  const presence = createPresenceStore({ scheduler });
  const canvas = fakeCanvas();
  const view = render(
    <AgentsAtWork
      agentMotion={props.agentMotion}
      canvas={canvas}
      followActorId={props.followActorId}
      onUserNavigate={props.onUserNavigate}
      pageId={PAGE_ID}
      presence={presence}
      scheduler={scheduler}
      selfActorId="act_myself000001"
    />,
  );
  return { scheduler, presence, canvas, view };
}

function cursor(): HTMLElement {
  return screen.getByTestId(`presence-cursor-${amberFalcon.id}`);
}

function patch(nodeId: string): Patch {
  return {
    subscriptionId: "sub_artboard0001",
    seq: 3,
    generation: 1,
    revision: 9,
    actorId: amberFalcon.id,
    cursor: nodeCursor(nodeId),
    changes: [],
  };
}

describe("AgentsAtWork", () => {
  test("shows each agent's cursor with its two-word name and follows the camera", () => {
    const { presence, canvas } = setup();
    act(() => {
      presence.upsert(
        presenceOf(amberFalcon, { cursor: nodeCursor("n_header000001") }),
      );
    });
    expect(cursor().textContent).toContain("Amber Falcon");
    expect(cursor().dataset.x).toBe("112");
    act(() => {
      canvas.moveCamera({ x: 40, y: 10, zoom: 2 });
    });
    expect(cursor().dataset.x).toBe("264");
    expect(cursor().dataset.y).toBe("234");
  });

  test("a new layer is laid out hidden while the cursor glides to it", () => {
    const { presence, canvas, scheduler } = setup();
    act(() => {
      presence.upsert(
        presenceOf(amberFalcon, { cursor: nodeCursor("n_header000001") }),
      );
    });
    const release = vi.fn();
    canvas.holdArrivals.mockReturnValue(release);
    const apply = vi.fn(() => {
      canvas.rects.set("n_card00000001", {
        x: 800,
        y: 400,
        width: 200,
        height: 120,
      });
      canvas.ids.add("n_card00000001");
    });
    act(() => {
      presence.upsert(
        presenceOf(amberFalcon, {
          cursor: nodeCursor("n_card00000001"),
          activity: "writing",
        }),
      );
      presence.receivePatch(patch("n_card00000001"), apply);
    });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(canvas.holdArrivals).toHaveBeenCalledWith(amberFalcon.id, 28);
    act(() => {
      scheduler.advance(400);
    });
    expect(cursor().dataset.x).toBe("812");
    expect(cursor().dataset.y).toBe("412");
    expect(release).toHaveBeenCalledTimes(1);
  });

  test("following pans to the agent's work, waiting for a node it is adding", () => {
    const { presence, canvas } = setup({ followActorId: amberFalcon.id });
    act(() => {
      presence.upsert(
        presenceOf(amberFalcon, { cursor: nodeCursor("n_header000001") }),
      );
    });
    expect(canvas.scrollIntoView).toHaveBeenLastCalledWith(["n_header000001"]);
    act(() => {
      presence.upsert(
        presenceOf(amberFalcon, { cursor: nodeCursor("n_card00000001") }),
      );
    });
    expect(canvas.scrollIntoView).toHaveBeenCalledTimes(1);
    canvas.ids.add("n_card00000001");
    act(() => {
      canvas.changeStore();
    });
    expect(canvas.scrollIntoView).toHaveBeenLastCalledWith(["n_card00000001"]);
    expect(canvas.scrollIntoView).toHaveBeenCalledTimes(2);
  });

  test("without following, the canvas never moves on its own", () => {
    const { presence, canvas } = setup();
    act(() => {
      presence.upsert(
        presenceOf(amberFalcon, { cursor: nodeCursor("n_header000001") }),
      );
    });
    expect(canvas.scrollIntoView).not.toHaveBeenCalled();
  });

  test("any pan, zoom or selection the person makes is reported", () => {
    const onUserNavigate = vi.fn();
    const { canvas } = setup({
      followActorId: amberFalcon.id,
      onUserNavigate,
    });
    for (const kind of ["zoom", "pan", "select"] as const) {
      canvas.navigate(kind);
    }
    expect(onUserNavigate).toHaveBeenCalledTimes(3);
  });

  test("with agent motion off, cursors fade in place and nothing is held", () => {
    const { presence, canvas } = setup({ agentMotion: false });
    act(() => {
      presence.upsert(
        presenceOf(amberFalcon, { cursor: nodeCursor("n_header000001") }),
      );
    });
    expect(cursor().dataset.motion).toBe("fade");
    expect(canvas.holdArrivals).not.toHaveBeenCalled();
  });

  test("disconnects the canvas from presence when it unmounts", () => {
    const { presence, canvas, view } = setup();
    view.unmount();
    presence.upsert(
      presenceOf(amberFalcon, { cursor: nodeCursor("n_card00000001") }),
    );
    const apply = vi.fn();
    presence.receivePatch(patch("n_card00000001"), apply);
    expect(canvas.holdArrivals).not.toHaveBeenCalled();
  });
});
