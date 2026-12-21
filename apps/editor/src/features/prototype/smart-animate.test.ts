import type { Transition } from "@delight/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { smartAnimate } from "./smart-animate";

interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

/** A screen with a Card holding a Title, each drawn at the given box. */
function screen(card: Box, title: Box): Document {
  const doc = document.implementation.createHTMLDocument("screen");
  doc.body.innerHTML = `
    <div data-artboard-id="a1">
      <div data-node-id="card" data-name="Card">
        <div data-node-id="title" data-name="Title"></div>
      </div>
    </div>`;
  const boxes: Record<string, Box> = { card, title };
  for (const element of doc.querySelectorAll<HTMLElement>("[data-node-id]")) {
    const box = boxes[element.dataset.nodeId ?? ""];
    element.getBoundingClientRect = () =>
      ({
        ...box,
        right: box.left + box.width,
        bottom: box.top + box.height,
      }) as DOMRect;
  }
  for (const element of doc.querySelectorAll<HTMLElement>(
    "[data-artboard-id], [data-node-id]",
  )) {
    element.animate = vi.fn();
  }
  return doc;
}

const SMART: Transition = {
  animation: "smart",
  durationMs: 300,
  easing: "easeOut",
};

function transforms(doc: Document): Record<string, string> {
  const out: Record<string, string> = {};
  for (const element of doc.querySelectorAll<HTMLElement>("[data-node-id]")) {
    const calls = (element.animate as ReturnType<typeof vi.fn>).mock.calls;
    const call = calls.find(
      ([frames]) => (frames as Keyframe[])[0]?.transform !== undefined,
    );
    if (call)
      out[element.dataset.nodeId ?? ""] = (call[0] as Keyframe[])[0]
        .transform as string;
  }
  return out;
}

describe("smartAnimate", () => {
  afterEach(() => vi.restoreAllMocks());

  it("moves a layer from where it was to where it is", () => {
    const from = screen(
      { left: 10, top: 20, width: 100, height: 50 },
      { left: 10, top: 20, width: 100, height: 20 },
    );
    const to = screen(
      { left: 40, top: 60, width: 100, height: 50 },
      { left: 40, top: 60, width: 100, height: 20 },
    );
    expect(smartAnimate(from, to, SMART)).toBe(true);
    // The title rides along with the card, so only the card moves.
    expect(transforms(to)).toEqual({
      card: "translate(-30px, -40px) scale(1, 1)",
    });
  });

  it("does not scale a layer twice when its parent grows", () => {
    // The card doubles in size and the title inside grows with it.
    const from = screen(
      { left: 0, top: 0, width: 200, height: 200 },
      { left: 100, top: 100, width: 20, height: 20 },
    );
    const to = screen(
      { left: 0, top: 0, width: 100, height: 100 },
      { left: 50, top: 50, width: 10, height: 10 },
    );
    smartAnimate(from, to, SMART);
    expect(transforms(to)).toEqual({ card: "translate(0px, 0px) scale(2, 2)" });
  });

  it("gives a layer only the part of its move its scaled parent does not", () => {
    const from = screen(
      { left: 0, top: 0, width: 200, height: 200 },
      { left: 120, top: 100, width: 20, height: 20 },
    );
    const to = screen(
      { left: 0, top: 0, width: 100, height: 100 },
      { left: 50, top: 50, width: 10, height: 10 },
    );
    smartAnimate(from, to, SMART);
    // The card puts the title at 100; the title adds 20 more, which is 10
    // before the card's doubling.
    expect(transforms(to).title).toBe("translate(10px, 0px) scale(1, 1)");
  });
});
