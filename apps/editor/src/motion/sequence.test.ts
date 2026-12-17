import type { ActorId, CursorTarget } from "@delight/protocol";
import { describe, expect, it } from "vitest";
import { createManualClock } from "./clock";
import {
  createAgentWriteSequencer,
  isSameCursorTarget,
  type SequencedPatch,
} from "./sequence";
import {
  amberFalcon,
  atPoint,
  cobaltHeron,
  onNode,
  person,
} from "./testing/fixtures";

interface TestPatch extends SequencedPatch {
  name: string;
}

const outline = "sub_outline0001";
const artboard = "sub_artboard001";

function setup(options: { motionOn?: boolean } = {}) {
  const clock = createManualClock();
  const events: { at: number; what: string }[] = [];
  const moves: { actorId: ActorId; target: CursorTarget; at: number }[] = [];
  const sequencer = createAgentWriteSequencer<TestPatch>({
    clock,
    motionOn: () => options.motionOn ?? true,
    moveCursor: (actorId, target) => {
      moves.push({ actorId, target, at: clock.now() });
      events.push({ at: clock.now(), what: `cursor ${actorId}` });
    },
    arrive: (patch) => events.push({ at: clock.now(), what: patch.name }),
  });
  const arrivals = () =>
    events.filter((event) => !event.what.startsWith("cursor"));
  return { clock, events, moves, sequencer, arrivals };
}

function agentPatch(
  name: string,
  cursor: CursorTarget,
  subscriptionId = artboard,
  actorId: ActorId = amberFalcon.id,
): TestPatch {
  return { name, subscriptionId, actorId, cursor };
}

describe("sequenceAgentWrite", () => {
  it("starts the cursor on the presence update, before the change", () => {
    const { clock, events, sequencer } = setup();
    sequencer.presence({ actor: amberFalcon, cursor: onNode("n_title0001") });
    clock.advance(30);
    sequencer.patch(agentPatch("title", onNode("n_title0001")));
    clock.advance(200);
    expect(events.map((event) => event.what)).toEqual([
      `cursor ${amberFalcon.id}`,
      "title",
    ]);
    expect(events[0]?.at).toBe(0);
  });

  it("starts the change when the cursor lands, if that is first", () => {
    const { clock, sequencer, arrivals } = setup();
    sequencer.presence({ actor: amberFalcon, cursor: onNode("n_title0001") });
    clock.advance(10);
    sequencer.patch(agentPatch("title", onNode("n_title0001")));
    clock.advance(30);
    expect(arrivals()).toEqual([]);
    sequencer.cursorLanded(amberFalcon.id);
    expect(arrivals()).toEqual([{ at: 40, what: "title" }]);
  });

  it("starts the change 80 ms after the patch at the latest", () => {
    const { clock, sequencer, arrivals } = setup();
    sequencer.presence({ actor: amberFalcon, cursor: onNode("n_title0001") });
    clock.advance(5);
    sequencer.patch(agentPatch("title", onNode("n_title0001")));
    clock.advance(79);
    expect(arrivals()).toEqual([]);
    clock.advance(1);
    expect(arrivals()).toEqual([{ at: 85, what: "title" }]);
  });

  it("never starts a change later than 80 ms after its patch", () => {
    const { clock, sequencer, arrivals } = setup();
    const sent: Record<string, number> = {};
    for (let index = 0; index < 20; index++) {
      const node = `n_row00000${index}`;
      sequencer.presence({ actor: amberFalcon, cursor: onNode(node) });
      clock.advance((index * 7) % 23);
      sent[node] = clock.now();
      sequencer.patch(agentPatch(node, onNode(node)));
      clock.advance((index * 13) % 41);
      if (index % 3 === 0) sequencer.cursorLanded(amberFalcon.id);
    }
    clock.advance(200);
    expect(arrivals()).toHaveLength(20);
    for (const arrival of arrivals()) {
      const patchedAt = sent[arrival.what] ?? Number.NaN;
      expect(arrival.at).toBeGreaterThanOrEqual(patchedAt);
      expect(arrival.at - patchedAt).toBeLessThanOrEqual(80);
    }
  });

  it("starts the cursor from a patch that had no presence", () => {
    const { clock, moves, sequencer, arrivals } = setup();
    clock.advance(12);
    sequencer.patch(agentPatch("title", onNode("n_title0001")));
    expect(moves).toEqual([
      { actorId: amberFalcon.id, target: onNode("n_title0001"), at: 12 },
    ]);
    expect(arrivals()).toEqual([]);
    clock.advance(80);
    expect(arrivals()).toEqual([{ at: 92, what: "title" }]);
  });

  it("does not restart a cursor already heading to the same place", () => {
    const { clock, moves, sequencer } = setup();
    sequencer.presence({ actor: amberFalcon, cursor: onNode("n_title0001") });
    clock.advance(20);
    sequencer.patch(agentPatch("title", onNode("n_title0001")));
    sequencer.patch(agentPatch("title", onNode("n_title0001"), outline));
    expect(moves).toHaveLength(1);
  });

  it("lets later changes through at once once the cursor has landed", () => {
    const { clock, sequencer, arrivals } = setup();
    sequencer.presence({ actor: amberFalcon, cursor: onNode("n_title0001") });
    sequencer.cursorLanded(amberFalcon.id);
    clock.advance(20);
    sequencer.patch(agentPatch("title", onNode("n_title0001")));
    expect(arrivals()).toEqual([{ at: 20, what: "title" }]);
  });

  it("keeps each subscription's patches in the order they arrived", () => {
    const { clock, sequencer, arrivals } = setup();
    sequencer.presence({ actor: amberFalcon, cursor: onNode("n_title0001") });
    sequencer.patch(agentPatch("amber", onNode("n_title0001")));
    clock.advance(10);
    // Cobalt Heron's cursor is already in place, but its patch waits for
    // Amber Falcon's, which came first on the same subscription.
    sequencer.presence({ actor: cobaltHeron, cursor: atPoint(10, 10) });
    sequencer.cursorLanded(cobaltHeron.id);
    sequencer.patch({
      name: "cobalt",
      subscriptionId: artboard,
      actorId: cobaltHeron.id,
      cursor: atPoint(10, 10),
    });
    sequencer.patch({ name: "person", subscriptionId: artboard });
    expect(arrivals()).toEqual([]);
    clock.advance(70);
    expect(arrivals().map((arrival) => arrival.what)).toEqual([
      "amber",
      "cobalt",
      "person",
    ]);
    expect(arrivals()[0]?.at).toBe(80);
  });

  it("lets a patch with no cursor through at once", () => {
    const { sequencer, arrivals } = setup();
    sequencer.patch({ name: "mine", subscriptionId: outline });
    expect(arrivals()).toEqual([{ at: 0, what: "mine" }]);
  });

  it("ignores presence updates from people", () => {
    const { moves, sequencer } = setup();
    sequencer.presence({ actor: person, cursor: atPoint(1, 2) });
    expect(moves).toEqual([]);
  });

  it("lets changes through at once while agent motion is off", () => {
    const { sequencer, arrivals } = setup({ motionOn: false });
    sequencer.presence({ actor: amberFalcon, cursor: onNode("n_title0001") });
    sequencer.patch(agentPatch("title", onNode("n_title0001")));
    expect(arrivals()).toEqual([{ at: 0, what: "title" }]);
  });

  it("releases everything on flush and nothing after dispose", () => {
    const { clock, sequencer, arrivals } = setup();
    sequencer.presence({ actor: amberFalcon, cursor: onNode("n_a00000001") });
    sequencer.patch(agentPatch("a", onNode("n_a00000001")));
    sequencer.flush();
    expect(arrivals()).toHaveLength(1);
    sequencer.presence({ actor: amberFalcon, cursor: onNode("n_b00000001") });
    sequencer.patch(agentPatch("b", onNode("n_b00000001")));
    sequencer.dispose();
    clock.advance(200);
    expect(arrivals()).toHaveLength(1);
  });

  it("compares cursor targets by place", () => {
    const node = onNode("n_a00000001");
    expect(isSameCursorTarget(node, onNode("n_a00000001"))).toBe(true);
    expect(isSameCursorTarget(node, atPoint(0, 0))).toBe(false);
    expect(isSameCursorTarget(atPoint(1, 2), atPoint(1, 2))).toBe(true);
    expect(isSameCursorTarget(atPoint(1, 2), atPoint(2, 1))).toBe(false);
  });
});
