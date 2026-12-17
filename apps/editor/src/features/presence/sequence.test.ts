import { describe, expect, test, vi } from "vitest";
import { sequenceAgentWrite, WRITE_ARRIVAL_DELAY_MS } from "./sequence";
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
});
