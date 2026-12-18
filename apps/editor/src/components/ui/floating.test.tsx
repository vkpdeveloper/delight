import { render, screen } from "@testing-library/react";
import { describe, expect, test, vi } from "vitest";
import {
  FloatingHostOpen,
  FloatingPortal,
  placeFloating,
  pointBox,
  useCloseWithHost,
} from "./floating";

const window1440 = { width: 1440, height: 900 };

function Menu({ onClose }: { onClose: () => void }) {
  useCloseWithHost(onClose);
  return <div role="menu">Actions</div>;
}
const card = { width: 240, height: 90 };

describe("placeFloating", () => {
  test("sits under its anchor, lined up with its start, when there is room", () => {
    const anchor = { top: 100, left: 200, width: 120, height: 24 };
    expect(placeFloating(anchor, card, window1440)).toEqual({
      top: 128,
      left: 200,
      side: "bottom",
    });
  });

  test("flips above its anchor near the bottom of the window", () => {
    const anchor = { top: 860, left: 200, width: 120, height: 24 };
    expect(placeFloating(anchor, card, window1440)).toEqual({
      top: 860 - 4 - 90,
      left: 200,
      side: "top",
    });
  });

  test("slides left to stay inside the window's right edge", () => {
    const anchor = { top: 100, left: 1380, width: 40, height: 24 };
    const placed = placeFloating(anchor, card, window1440);
    expect(placed.left).toBe(1440 - 8 - 240);
    expect(placed.left + card.width).toBeLessThanOrEqual(1440 - 8);
  });

  test("never starts past the window's left edge", () => {
    const anchor = { top: 100, left: -30, width: 40, height: 24 };
    expect(placeFloating(anchor, card, window1440).left).toBe(8);
  });

  test("lines up with the anchor's end when asked", () => {
    const anchor = { top: 100, left: 600, width: 120, height: 24 };
    expect(placeFloating(anchor, card, window1440, { align: "end" }).left).toBe(
      600 + 120 - 240,
    );
  });

  test("keeps the preferred side when neither side has room, clamped to the window", () => {
    const tall = { width: 240, height: 880 };
    const anchor = { top: 300, left: 200, width: 120, height: 24 };
    const placed = placeFloating(anchor, tall, window1440);
    expect(placed.side).toBe("bottom");
    expect(placed.top).toBe(900 - 8 - 880);
    expect(placed.top + tall.height).toBeLessThanOrEqual(900 - 8);
  });

  test("a menu opened at a point near the corner stays fully inside", () => {
    const menu = { width: 200, height: 220 };
    const placed = placeFloating(pointBox(1430, 880), menu, window1440, {
      offset: 0,
    });
    expect(placed.side).toBe("top");
    expect(placed.top).toBe(880 - 220);
    expect(placed.left).toBe(1440 - 8 - 200);
  });
});

describe("FloatingPortal", () => {
  test("renders into <body>, outside the panel that opened it", () => {
    const { container } = render(
      <section aria-label="Panel">
        <FloatingPortal>
          <div role="tooltip">Details</div>
        </FloatingPortal>
      </section>,
    );
    const tip = screen.getByRole("tooltip");
    expect(tip.parentElement).toBe(document.body);
    expect(container.contains(tip)).toBe(false);
  });

  test("renders nothing while the panel it belongs to is hidden", () => {
    render(
      <FloatingHostOpen.Provider value={false}>
        <FloatingPortal>
          <div role="tooltip">Details</div>
        </FloatingPortal>
      </FloatingHostOpen.Provider>,
    );
    expect(screen.queryByRole("tooltip")).toBeNull();
  });
});

describe("useCloseWithHost", () => {
  test("closes a menu when its panel hides, and not before", () => {
    const onClose = vi.fn();
    const { rerender } = render(
      <FloatingHostOpen.Provider value={true}>
        <Menu onClose={onClose} />
      </FloatingHostOpen.Provider>,
    );
    expect(onClose).not.toHaveBeenCalled();
    rerender(
      <FloatingHostOpen.Provider value={false}>
        <Menu onClose={onClose} />
      </FloatingHostOpen.Provider>,
    );
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
