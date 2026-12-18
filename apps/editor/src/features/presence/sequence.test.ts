import { describe, expect, test, vi } from "vitest";
import {
  sequenceAgentWrite,
  WRITE_APPLY_DEADLINE_MS,
  WRITE_ARRIVAL_DELAY_MS,
  WRITE_PAINT_BUDGET_MS,
  WRITE_REVEAL_BUDGET_MS,
  WRITE_REVEAL_DEADLINE_MS,
} from "./sequence";
import { createManualScheduler } from "./testing";

const AGENT = "act_amberfalcon01";
const OTHER = "act_cobaltheron01";

describe("sequenceAgentWrite", () => {
  test("applies the write as soon as the cursor lands", () => {
    const scheduler = createManualScheduler();
    const sequencer = sequenceAgentWrite({ scheduler });
    const apply = vi.fn();
    sequencer.presence(AGENT);
    sequencer.patch(AGENT, apply);
    scheduler.advance(32);
    expect(apply).not.toHaveBeenCalled();
    sequencer.landed(AGENT);
    expect(apply).toHaveBeenCalledTimes(1);
    scheduler.advance(200);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  test("applies the write 80 ms after the patch if the cursor is still moving", () => {
    expect(WRITE_ARRIVAL_DELAY_MS).toBe(80);
    const scheduler = createManualScheduler();
    const sequencer = sequenceAgentWrite({ scheduler });
    const apply = vi.fn();
    sequencer.presence(AGENT);
    scheduler.advance(20);
    sequencer.patch(AGENT, apply);
    scheduler.advance(79);
    expect(apply).not.toHaveBeenCalled();
    scheduler.advance(1);
    expect(apply).toHaveBeenCalledTimes(1);
    sequencer.landed(AGENT);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  test("applies at once when the cursor already landed or no agent cursor moved", () => {
    const scheduler = createManualScheduler();
    const sequencer = sequenceAgentWrite({ scheduler });
    const landedWrite = vi.fn();
    sequencer.presence(AGENT);
    sequencer.landed(AGENT);
    sequencer.patch(AGENT, landedWrite);
    expect(landedWrite).toHaveBeenCalledTimes(1);
    const anonymous = vi.fn();
    sequencer.patch(undefined, anonymous);
    expect(anonymous).toHaveBeenCalledTimes(1);
  });

  test("keeps patches in arrival order across actors", () => {
    const scheduler = createManualScheduler();
    const sequencer = sequenceAgentWrite({ scheduler });
    const order: string[] = [];
    sequencer.presence(AGENT);
    sequencer.patch(AGENT, () => order.push("agent"));
    sequencer.patch(OTHER, () => order.push("other"));
    expect(order).toEqual([]);
    sequencer.landed(AGENT);
    expect(order).toEqual(["agent", "other"]);
  });

  test("the editor's deadline leaves two frames to draw inside the 80 ms", () => {
    expect(WRITE_APPLY_DEADLINE_MS + WRITE_PAINT_BUDGET_MS).toBe(
      WRITE_ARRIVAL_DELAY_MS,
    );
    expect(WRITE_PAINT_BUDGET_MS).toBeGreaterThanOrEqual(2 * (1000 / 60));
  });

  test("a hidden new layer is let go early enough for its fade to show inside the 80 ms", () => {
    expect(WRITE_REVEAL_DEADLINE_MS + WRITE_REVEAL_BUDGET_MS).toBe(
      WRITE_ARRIVAL_DELAY_MS,
    );
    expect(WRITE_REVEAL_BUDGET_MS).toBeGreaterThanOrEqual(3 * (1000 / 60));
  });

  test("reports idle only when no patch waits", () => {
    const scheduler = createManualScheduler();
    const sequencer = sequenceAgentWrite({ scheduler });
    expect(sequencer.idle()).toBe(true);
    sequencer.presence(AGENT);
    sequencer.patch(AGENT, vi.fn());
    expect(sequencer.idle()).toBe(false);
    sequencer.landed(AGENT);
    expect(sequencer.idle()).toBe(true);
  });
});
