// @vitest-environment jsdom
import type { CursorTarget } from "@delight/protocol";
import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import { createManualClock } from "./clock";
import { type ResolvedCursor, useCursorSpring } from "./cursor-spring";
import { onNode } from "./testing/fixtures";

afterEach(() => cleanup());

const places: Record<string, ResolvedCursor> = {
  n_header0001: { point: { x: 40, y: 32 } },
  n_footer0001: { point: { x: 640, y: 520 } },
};

function resolve(target: CursorTarget): ResolvedCursor | undefined {
  return target.kind === "node" ? places[target.nodeId] : undefined;
}

describe("useCursorSpring", () => {
  it("glides between presence cursors and reports each landing", () => {
    const clock = createManualClock();
    const landed: string[] = [];
    const { result, rerender } = renderHook(
      ({ nodeId }) =>
        useCursorSpring(onNode(nodeId), {
          resolve,
          clock,
          reduced: false,
          onLand: (target) => {
            if (target.kind === "node") landed.push(target.nodeId);
          },
        }),
      { initialProps: { nodeId: "n_header0001" } },
    );
    expect(result.current.visible).toBe(true);
    expect(result.current.x.get()).toBe(40);
    expect(landed).toEqual(["n_header0001"]);

    rerender({ nodeId: "n_footer0001" });
    expect(result.current.landed).toBe(false);
    act(() => clock.advance(100));
    const x = result.current.x.get();
    expect(x).toBeGreaterThan(40);
    expect(x).toBeLessThan(640);

    act(() => clock.advance(200));
    expect(result.current.landed).toBe(true);
    expect(result.current.x.get()).toBe(640);
    expect(result.current.y.get()).toBe(520);
    expect(landed).toEqual(["n_header0001", "n_footer0001"]);
  });

  it("stays hidden and still until a cursor can be placed", () => {
    const clock = createManualClock();
    const { result } = renderHook(() =>
      useCursorSpring(onNode("n_unknown001"), { resolve, clock }),
    );
    expect(result.current.visible).toBe(false);
  });
});
