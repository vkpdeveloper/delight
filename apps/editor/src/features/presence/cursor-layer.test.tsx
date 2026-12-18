import type { Patch } from "@delight/protocol";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, test, vi } from "vitest";
import { CursorLayer } from "./cursor-layer";
import {
  ARTBOARD_ID,
  amberFalcon,
  cobaltHeron,
  mayaChen,
  nodeCursor,
  PROJECT_ID,
  pointCursor,
  presenceOf,
} from "./fixtures";
import { createPresenceStore } from "./store";
import { createManualScheduler } from "./testing";
import type { Box, CanvasTransform, Point } from "./types";

afterEach(() => {
  cleanup();
});

const BOXES: Record<string, Box> = {
  n_header000001: { x: 100, y: 100, width: 200, height: 40 },
  n_hero00000001: { x: 100, y: 300, width: 600, height: 240 },
  n_footer000001: { x: 500, y: 700, width: 400, height: 60 },
};
const ARTBOARD: Box = { x: 0, y: 0, width: 1280, height: 900 };
const IDENTITY: CanvasTransform = { x: 0, y: 0, scale: 1 };

/** Where a cursor rests on each fixture node (12 px inside the box). */
const REST: Record<string, Point> = {
  n_header000001: { x: 112, y: 112 },
  n_hero00000001: { x: 112, y: 312 },
  n_footer000001: { x: 512, y: 712 },
};

function setup(
  options: {
    reducedMotion?: boolean;
    transform?: CanvasTransform;
    writeDelayMs?: number;
  } = {},
) {
  const scheduler = createManualScheduler();
  const store = createPresenceStore({
    scheduler,
    writeDelayMs: options.writeDelayMs,
  });
  const boxes = { ...BOXES };
  const view = render(
    <CursorLayer
      reducedMotion={options.reducedMotion ?? false}
      resolveArtboardBox={(artboardId) =>
        artboardId === ARTBOARD_ID ? ARTBOARD : undefined
      }
      resolveNodeBox={(_artboardId, nodeId) => boxes[nodeId]}
      scheduler={scheduler}
      selfActorId="act_myself000001"
      store={store}
      transform={options.transform ?? IDENTITY}
    />,
  );
  return { scheduler, store, boxes, view };
}

function cursorOf(actorId: string): HTMLElement {
  return screen.getByTestId(`presence-cursor-${actorId}`);
}

function positionOf(actorId: string): Point {
  const element = cursorOf(actorId);
  return { x: Number(element.dataset.x), y: Number(element.dataset.y) };
}

function distance(a: Point, b: Point): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

describe("CursorLayer", () => {
  test("an agent's cursor reaches each new target without jumps", () => {
    const { scheduler, store } = setup();
    act(() => {
      store.upsert(
        presenceOf(amberFalcon, { cursor: nodeCursor("n_header000001") }),
      );
    });
    // The first position is shown in place, with no travel from nowhere.
    expect(positionOf(amberFalcon.id)).toEqual(REST.n_header000001);

    for (const nodeId of [
      "n_footer000001",
      "n_hero00000001",
      "n_header000001",
    ]) {
      const start = positionOf(amberFalcon.id);
      const target = REST[nodeId];
      const trip = distance(start, target);
      act(() => {
        store.upsert(presenceOf(amberFalcon, { cursor: nodeCursor(nodeId) }));
      });
      let previous = start;
      for (let frame = 0; frame < 24; frame += 1) {
        act(() => {
          scheduler.advance(16);
        });
        const current = positionOf(amberFalcon.id);
        expect(distance(current, previous)).toBeLessThan(trip * 0.35);
        expect(distance(current, target)).toBeLessThanOrEqual(
          distance(previous, target) + 0.001,
        );
        previous = current;
      }
      expect(previous).toEqual(target);
    }
    // Nothing keeps running once the cursor has landed.
    expect(scheduler.pendingFrames()).toBe(0);
  });

  test("on a write, the cursor moves on the presence update before the patch is applied", () => {
    const { scheduler, store } = setup();
    act(() => {
      store.upsert(
        presenceOf(amberFalcon, { cursor: nodeCursor("n_header000001") }),
      );
    });
    const start = positionOf(amberFalcon.id);
    const applied = vi.fn();
    const patch: Patch = {
      subscriptionId: "sub_artboard0001",
      seq: 7,
      generation: 1,
      revision: 30,
      operationId: "op_0193f2a4",
      actorId: amberFalcon.id,
      cursor: nodeCursor("n_footer000001"),
      changes: [],
    };
    act(() => {
      store.applyServerMessage({
        type: "presenceUpserted",
        projectId: PROJECT_ID,
        state: presenceOf(amberFalcon, {
          cursor: nodeCursor("n_footer000001"),
          activity: "writing",
          label: "Adding the footer",
        }),
      });
      store.receivePatch(patch, applied);
    });
    expect(applied).not.toHaveBeenCalled();
    expect(cursorOf(amberFalcon.id).textContent).toContain("Adding the footer");

    act(() => {
      scheduler.advance(16);
    });
    expect(distance(positionOf(amberFalcon.id), start)).toBeGreaterThan(0);
    expect(applied).not.toHaveBeenCalled();

    // The change arrives no later than 80 ms after the patch.
    act(() => {
      scheduler.advance(64);
    });
    expect(applied).toHaveBeenCalledTimes(1);
    act(() => {
      scheduler.advance(400);
    });
    expect(positionOf(amberFalcon.id)).toEqual(REST.n_footer000001);
    expect(applied).toHaveBeenCalledTimes(1);
  });

  test("a cursor that lands first lets the write through at once", () => {
    const { scheduler, store } = setup();
    act(() => {
      store.upsert(
        presenceOf(amberFalcon, { cursor: nodeCursor("n_header000001") }),
      );
    });
    act(() => {
      store.upsert(
        presenceOf(amberFalcon, { cursor: nodeCursor("n_hero00000001") }),
      );
    });
    act(() => {
      scheduler.advance(400);
    });
    const applied = vi.fn();
    act(() => {
      store.receivePatch(
        {
          subscriptionId: "sub_artboard0001",
          seq: 8,
          generation: 1,
          revision: 31,
          actorId: amberFalcon.id,
          changes: [],
        },
        applied,
      );
    });
    expect(applied).toHaveBeenCalledTimes(1);
  });

  test("a new node waits on its artboard, then the cursor glides to it", () => {
    const { scheduler, store, boxes, view } = setup();
    act(() => {
      store.upsert(
        presenceOf(amberFalcon, { cursor: nodeCursor("n_header000001") }),
      );
    });
    const applied = vi.fn(() => {
      boxes.n_card00000001 = { x: 800, y: 400, width: 200, height: 120 };
    });
    act(() => {
      store.upsert(
        presenceOf(amberFalcon, {
          cursor: nodeCursor("n_card00000001"),
          activity: "writing",
          label: "Adding a card",
        }),
      );
      store.receivePatch(
        {
          subscriptionId: "sub_artboard0001",
          seq: 9,
          generation: 1,
          revision: 32,
          actorId: amberFalcon.id,
          cursor: nodeCursor("n_card00000001"),
          changes: [],
        },
        applied,
      );
    });
    act(() => {
      scheduler.advance(80);
    });
    expect(applied).toHaveBeenCalledTimes(1);
    // The editor re-renders once the node is drawn.
    view.rerender(
      <CursorLayer
        reducedMotion={false}
        resolveArtboardBox={() => ARTBOARD}
        resolveNodeBox={(_artboardId, nodeId) => boxes[nodeId]}
        scheduler={scheduler}
        store={store}
        transform={IDENTITY}
      />,
    );
    act(() => {
      scheduler.advance(400);
    });
    expect(positionOf(amberFalcon.id)).toEqual({ x: 812, y: 412 });
  });

  test("two agents on one artboard keep their colors, names, marks and labels apart", () => {
    const { store } = setup();
    act(() => {
      store.upsert(
        presenceOf(amberFalcon, {
          cursor: nodeCursor("n_header000001"),
          activity: "writing",
          label: "Setting the title",
        }),
      );
      store.upsert(
        presenceOf(cobaltHeron, {
          cursor: nodeCursor("n_header000001"),
          activity: "inspecting",
          label: "Checking contrast",
        }),
      );
    });
    const amber = cursorOf(amberFalcon.id);
    const cobalt = cursorOf(cobaltHeron.id);
    expect(amber.dataset.color).toBe(amberFalcon.color);
    expect(cobalt.dataset.color).toBe(cobaltHeron.color);
    expect(amber.textContent).toContain("Amber Falcon");
    expect(cobalt.textContent).toContain("Cobalt Heron");
    expect(amber.querySelector('[data-client-kind="codex"]')).not.toBeNull();
    expect(
      cobalt.querySelector('[data-client-kind="claudeCode"]'),
    ).not.toBeNull();
    // The label shows the model as a person would say it.
    expect(amber.querySelector("[data-cursor-model]")?.textContent).toBe(
      "GPT-6.3 Astra",
    );
    expect(cobalt.querySelector("[data-cursor-model]")?.textContent).toBe(
      "Claude Sonnet 4.5",
    );
    expect(amber.querySelector("[data-cursor-pointer] path")).not.toBeNull();
    // Same spot, so one label stacks below the other.
    expect(amber.dataset.labelOffset).not.toBe(cobalt.dataset.labelOffset);

    // Keyboard focus moves between them, and focus shows the details.
    const labels = screen.getAllByRole("button");
    expect(labels).toHaveLength(2);
    for (const label of labels) {
      expect(label.tabIndex).toBe(0);
    }
    const amberLabel = screen.getByRole("button", { name: /Amber Falcon/ });
    act(() => {
      amberLabel.focus();
    });
    expect(screen.getByRole("tooltip").textContent).toContain("GPT-6.3 Astra");
    const cobaltLabel = screen.getByRole("button", { name: /Cobalt Heron/ });
    act(() => {
      cobaltLabel.focus();
    });
    const tip = screen.getByRole("tooltip");
    expect(tip.textContent).toContain("Claude Sonnet 4.5");
    expect(tip.textContent).not.toContain("medium");
  });

  test("a person's cursor has no client mark", () => {
    const { store } = setup();
    act(() => {
      store.upsert(presenceOf(mayaChen, { cursor: pointCursor(40, 50) }));
    });
    const maya = cursorOf(mayaChen.id);
    expect(maya.textContent).toContain("Maya Chen");
    expect(maya.querySelector("[data-client-kind]")).toBeNull();
    expect(positionOf(mayaChen.id)).toEqual({ x: 40, y: 50 });
  });

  test("no cursor without a real position, and never for yourself", () => {
    const { store } = setup();
    act(() => {
      store.upsert(presenceOf(cobaltHeron));
      store.upsert(
        presenceOf(amberFalcon, {
          cursor: nodeCursor("n_missing00001", "ab_elsewhere001"),
        }),
      );
      store.upsert(
        presenceOf(
          { ...mayaChen, id: "act_myself000001" },
          { cursor: pointCursor(5, 5) },
        ),
      );
    });
    expect(
      screen.queryByTestId(`presence-cursor-${cobaltHeron.id}`),
    ).toBeNull();
    expect(
      screen.queryByTestId(`presence-cursor-${amberFalcon.id}`),
    ).toBeNull();
    expect(screen.queryByTestId("presence-cursor-act_myself000001")).toBeNull();
  });

  test("presence disappears on presenceRemoved", () => {
    const { scheduler, store } = setup();
    act(() => {
      store.upsert(
        presenceOf(amberFalcon, { cursor: nodeCursor("n_header000001") }),
      );
    });
    act(() => {
      store.applyServerMessage({
        type: "presenceRemoved",
        projectId: PROJECT_ID,
        actorId: amberFalcon.id,
      });
    });
    expect(cursorOf(amberFalcon.id).dataset.leaving).toBe("true");
    act(() => {
      scheduler.advance(120);
    });
    expect(
      screen.queryByTestId(`presence-cursor-${amberFalcon.id}`),
    ).toBeNull();
  });

  test("reduced motion swaps travel for a fade in place", () => {
    const { scheduler, store } = setup({ reducedMotion: true });
    act(() => {
      store.upsert(
        presenceOf(amberFalcon, { cursor: nodeCursor("n_header000001") }),
      );
    });
    const applied = vi.fn();
    act(() => {
      store.upsert(
        presenceOf(amberFalcon, {
          cursor: nodeCursor("n_footer000001"),
          activity: "writing",
        }),
      );
      store.receivePatch(
        {
          subscriptionId: "sub_artboard0001",
          seq: 10,
          generation: 1,
          revision: 33,
          actorId: amberFalcon.id,
          changes: [],
        },
        applied,
      );
    });
    // No travel: the cursor is already there, and nothing is animating.
    expect(positionOf(amberFalcon.id)).toEqual(REST.n_footer000001);
    expect(cursorOf(amberFalcon.id).dataset.motion).toBe("fade");
    expect(scheduler.pendingFrames()).toBe(0);
    expect(applied).toHaveBeenCalledTimes(1);
  });

  test("cursors follow pan and zoom without travelling", () => {
    const { store, view, scheduler } = setup();
    act(() => {
      store.upsert(
        presenceOf(amberFalcon, { cursor: nodeCursor("n_header000001") }),
      );
    });
    view.rerender(
      <CursorLayer
        reducedMotion={false}
        resolveArtboardBox={() => ARTBOARD}
        resolveNodeBox={(_artboardId, nodeId) => BOXES[nodeId]}
        scheduler={scheduler}
        store={store}
        transform={{ x: 50, y: -20, scale: 2 }}
      />,
    );
    expect(positionOf(amberFalcon.id)).toEqual({ x: 274, y: 204 });
    expect(scheduler.pendingFrames()).toBe(0);
  });

  test("a cursor waiting on its artboard sets off once the node is drawn, and waiting there is not landing", () => {
    const { scheduler, store, boxes } = setup({ writeDelayMs: 1000 });
    act(() => {
      store.upsert(
        presenceOf(amberFalcon, { cursor: nodeCursor("n_header000001") }),
      );
    });
    const applied = vi.fn(() => {
      boxes.n_card00000001 = { x: 800, y: 400, width: 200, height: 120 };
    });
    act(() => {
      store.upsert(
        presenceOf(amberFalcon, {
          cursor: nodeCursor("n_card00000001"),
          activity: "writing",
        }),
      );
      store.receivePatch(
        {
          subscriptionId: "sub_artboard0001",
          seq: 11,
          generation: 1,
          revision: 34,
          actorId: amberFalcon.id,
          cursor: nodeCursor("n_card00000001"),
          changes: [],
        },
        applied,
      );
    });
    act(() => {
      scheduler.advance(400);
    });
    // Parked on the artboard's corner, but the write still waits.
    expect(positionOf(amberFalcon.id)).toEqual({ x: 24, y: 24 });
    expect(cursorOf(amberFalcon.id).dataset.pending).toBe("true");
    expect(applied).not.toHaveBeenCalled();

    act(() => {
      scheduler.advance(600);
    });
    expect(applied).toHaveBeenCalledTimes(1);
    // No re-render from outside: the layer notices the node on its own.
    act(() => {
      scheduler.advance(400);
    });
    expect(positionOf(amberFalcon.id)).toEqual({ x: 812, y: 412 });
    expect(cursorOf(amberFalcon.id).dataset.pending).toBeUndefined();
    expect(scheduler.pendingFrames()).toBe(0);
  });

  test("with the canvas connected, a new node is laid out at once and shown when the cursor lands", () => {
    const { scheduler, store, boxes } = setup();
    const release = vi.fn();
    const hold = vi.fn(() => release);
    store.setArrivalGate({
      isDrawn: (_artboardId, nodeId) => boxes[nodeId] !== undefined,
      hold,
    });
    act(() => {
      store.upsert(
        presenceOf(amberFalcon, { cursor: nodeCursor("n_header000001") }),
      );
    });
    const applied = vi.fn(() => {
      boxes.n_card00000001 = { x: 800, y: 400, width: 200, height: 120 };
    });
    act(() => {
      store.upsert(
        presenceOf(amberFalcon, {
          cursor: nodeCursor("n_card00000001"),
          activity: "writing",
        }),
      );
      store.receivePatch(
        {
          subscriptionId: "sub_artboard0001",
          seq: 12,
          generation: 1,
          revision: 35,
          actorId: amberFalcon.id,
          cursor: nodeCursor("n_card00000001"),
          changes: [],
        },
        applied,
      );
    });
    expect(applied).toHaveBeenCalledTimes(1);
    expect(hold).toHaveBeenCalledWith(amberFalcon.id, 28);
    act(() => {
      scheduler.advance(32);
    });
    expect(release).not.toHaveBeenCalled();
    act(() => {
      scheduler.advance(400);
    });
    expect(positionOf(amberFalcon.id)).toEqual({ x: 812, y: 412 });
    expect(release).toHaveBeenCalledTimes(1);
  });
});
