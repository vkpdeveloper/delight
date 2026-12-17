import type { Patch, ServerMessage } from "@delight/protocol";
import { describe, expect, test, vi } from "vitest";
import {
  amberFalcon,
  cobaltHeron,
  mayaChen,
  nodeCursor,
  PROJECT_ID,
  presenceOf,
} from "./fixtures";
import { createPresenceStore } from "./store";
import { createManualScheduler } from "./testing";

function patchFrom(actorId: string): Patch {
  return {
    subscriptionId: "sub_artboard0001",
    seq: 4,
    generation: 1,
    revision: 12,
    operationId: "op_0193f2a4",
    actorId,
    cursor: nodeCursor("n_footer000001"),
    changes: [],
  };
}

describe("createPresenceStore", () => {
  test("applies presence messages and fades removed actors out", () => {
    const scheduler = createManualScheduler();
    const store = createPresenceStore({ scheduler });
    const listener = vi.fn();
    store.subscribe(listener);

    const upserted: ServerMessage = {
      type: "presenceUpserted",
      projectId: PROJECT_ID,
      state: presenceOf(amberFalcon, { cursor: nodeCursor("n_header000001") }),
    };
    expect(store.applyServerMessage(upserted)).toBe(true);
    expect(store.getEntries().map((entry) => entry.state.actor.id)).toEqual([
      amberFalcon.id,
    ]);
    expect(listener).toHaveBeenCalledTimes(1);

    const removed: ServerMessage = {
      type: "presenceRemoved",
      projectId: PROJECT_ID,
      actorId: amberFalcon.id,
    };
    store.applyServerMessage(removed);
    expect(store.get(amberFalcon.id)?.leaving).toBe(true);
    scheduler.advance(120);
    expect(store.get(amberFalcon.id)).toBeUndefined();
    expect(store.getEntries()).toEqual([]);
  });

  test("a presence snapshot replaces everyone", () => {
    const store = createPresenceStore({ scheduler: createManualScheduler() });
    store.upsert(presenceOf(mayaChen));
    const subscribed: ServerMessage = {
      type: "subscribed",
      requestId: "req_1",
      subscriptionId: "sub_presence0001",
      seq: 0,
      generation: 1,
      snapshot: {
        kind: "presence",
        presence: [presenceOf(amberFalcon), presenceOf(cobaltHeron)],
      },
    };
    expect(store.applyServerMessage(subscribed)).toBe(true);
    expect(store.getEntries().map((entry) => entry.state.actor.id)).toEqual([
      amberFalcon.id,
      cobaltHeron.id,
    ]);
  });

  test("the entries array keeps its identity until presence changes", () => {
    const store = createPresenceStore({ scheduler: createManualScheduler() });
    store.upsert(presenceOf(mayaChen));
    const first = store.getEntries();
    expect(store.getEntries()).toBe(first);
    store.upsert(presenceOf(amberFalcon));
    expect(store.getEntries()).not.toBe(first);
  });

  test("holds an agent's patch until its cursor lands", () => {
    const scheduler = createManualScheduler();
    const store = createPresenceStore({ scheduler });
    store.upsert(
      presenceOf(amberFalcon, {
        cursor: nodeCursor("n_footer000001"),
        activity: "writing",
        label: "Adding the footer",
      }),
    );
    const apply = vi.fn();
    store.receivePatch(patchFrom(amberFalcon.id), apply);
    expect(apply).not.toHaveBeenCalled();
    store.cursorLanded(amberFalcon.id);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  test("a removed agent's held patch is applied at once", () => {
    const scheduler = createManualScheduler();
    const store = createPresenceStore({ scheduler });
    store.upsert(
      presenceOf(amberFalcon, { cursor: nodeCursor("n_a00000001") }),
    );
    const apply = vi.fn();
    store.receivePatch(patchFrom(amberFalcon.id), apply);
    store.remove(amberFalcon.id);
    expect(apply).toHaveBeenCalledTimes(1);
  });
});
