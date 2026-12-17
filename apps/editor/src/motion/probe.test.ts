import { describe, expect, it } from "vitest";
import { createManualClock } from "./clock";
import { createFrameProbe, measureFrames } from "./probe";

describe("frame probe", () => {
  it("reports no dropped frames on an idle page", () => {
    const clock = createManualClock();
    const probe = createFrameProbe({ clock });
    probe.start();
    clock.advance(2000);
    const report = probe.stop();
    expect(report.dropped).toBe(0);
    expect(report.droppedRatio).toBe(0);
    expect(report.frames).toBeGreaterThanOrEqual(118);
    expect(report.medianFps).toBeCloseTo(60, 0);
    expect(report.durationMs).toBe(2000);
  });

  it("counts the frames a long task swallowed", () => {
    const clock = createManualClock();
    const probe = createFrameProbe({ clock });
    probe.start();
    clock.advance(500);
    // Block the main thread for 50 ms: the next frame comes three frames
    // late.
    clock.frameMs = 50;
    clock.advance(50);
    clock.frameMs = 1000 / 60;
    clock.advance(500);
    const report = probe.stop();
    expect(report.dropped).toBe(2);
    expect(report.longestFrameMs).toBeCloseTo(50, 5);
    expect(report.droppedRatio).toBeGreaterThan(0);
  });

  it("stops watching frames once stopped", () => {
    const clock = createManualClock();
    const probe = createFrameProbe({ clock });
    probe.start();
    clock.advance(100);
    const first = probe.stop();
    expect(probe.running).toBe(false);
    clock.advance(500);
    expect(probe.report().frames).toBe(first.frames);
  });

  it("measures for a set time", async () => {
    const clock = createManualClock();
    const measuring = measureFrames(1000, { clock });
    clock.advance(1000);
    const report = await measuring;
    expect(report.dropped).toBe(0);
    expect(report.durationMs).toBe(1000);
  });
});
