import { describe, expect, test, vi } from "vitest";
import { amberFalcon, cobaltHeron, nodeCursor, presenceOf } from "./fixtures";
import { createFollowController, createFollowLocator } from "./follow";
import { createPresenceStore } from "./store";
import { createManualScheduler } from "./testing";
import type { Box } from "./types";

const BOXES: Record<string, Box> = {
  n_header000001: { x: 100, y: 100, width: 200, height: 40 },
  n_footer000001: { x: 100, y: 800, width: 200, height: 40 },
};
const ARTBOARD: Box = { x: 0, y: 0, width: 1280, height: 900 };

function setup() {
  const store = createPresenceStore({ scheduler: createManualScheduler() });
  const reveal = vi.fn();
  const controller = createFollowController({
    store,
    locate: createFollowLocator(
      (_artboardId, nodeId) => BOXES[nodeId],
      () => ARTBOARD,
    ),
    reveal,
  });
  return { store, reveal, controller };
}

describe("follow agent", () => {
  test("keeps the followed agent's work in view", () => {
    const { store, reveal, controller } = setup();
    store.upsert(
      presenceOf(amberFalcon, { cursor: nodeCursor("n_header000001") }),
    );
    controller.follow(amberFalcon.id);
    expect(controller.following()).toBe(amberFalcon.id);
    expect(reveal).toHaveBeenLastCalledWith(BOXES.n_header000001);
    store.upsert(
      presenceOf(amberFalcon, { cursor: nodeCursor("n_footer000001") }),
    );
    expect(reveal).toHaveBeenLastCalledWith(BOXES.n_footer000001);
    expect(reveal).toHaveBeenCalledTimes(2);
  });

  test("ends at once on a manual pan and never moves the view again", () => {
    const { store, reveal, controller } = setup();
    store.upsert(
      presenceOf(amberFalcon, { cursor: nodeCursor("n_header000001") }),
    );
    controller.follow(amberFalcon.id);
    controller.endOnManualInput("pan");
    expect(controller.following()).toBeUndefined();
    store.upsert(
      presenceOf(amberFalcon, { cursor: nodeCursor("n_footer000001") }),
    );
    expect(reveal).toHaveBeenCalledTimes(1);
  });

  test("zoom and selection end following too", () => {
    for (const input of ["zoom", "select"] as const) {
      const { store, controller } = setup();
      store.upsert(presenceOf(amberFalcon));
      controller.follow(amberFalcon.id);
      controller.endOnManualInput(input);
      expect(controller.following()).toBeUndefined();
    }
  });

  test("other agents' work never moves the view", () => {
    const { store, reveal, controller } = setup();
    store.upsert(
      presenceOf(amberFalcon, { cursor: nodeCursor("n_header000001") }),
    );
    store.upsert(
      presenceOf(cobaltHeron, { cursor: nodeCursor("n_footer000001") }),
    );
    expect(reveal).not.toHaveBeenCalled();
    controller.follow(amberFalcon.id);
    reveal.mockClear();
    store.upsert(
      presenceOf(cobaltHeron, { cursor: nodeCursor("n_header000001") }),
    );
    expect(reveal).not.toHaveBeenCalled();
  });

  test("stops when the followed agent leaves", () => {
    const { store, controller } = setup();
    store.upsert(presenceOf(amberFalcon));
    controller.follow(amberFalcon.id);
    store.remove(amberFalcon.id);
    expect(controller.following()).toBeUndefined();
  });
});
