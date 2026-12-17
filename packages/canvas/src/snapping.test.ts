import { describe, expect, it } from "vitest";
import { handleAt, resizeRect, snapMove } from "./snapping";

const other = { x: 200, y: 0, width: 100, height: 100 };

describe("snapMove", () => {
  it("snaps an edge within the threshold and draws a guide", () => {
    const moving = { x: 97, y: 300, width: 100, height: 50 };
    const result = snapMove(moving, [other], 4);
    // The moving rect's right edge (197) snaps to the other's left edge (200).
    expect(result.dx).toBe(3);
    expect(result.dy).toBe(0);
    expect(result.guides).toEqual([{ x1: 200, y1: 0, x2: 200, y2: 350 }]);
  });

  it("snaps centers", () => {
    const moving = { x: 202, y: 130, width: 100, height: 40 };
    const result = snapMove(
      moving,
      [{ x: 0, y: 0, width: 500, height: 300 }],
      3,
    );
    // Center 150 snaps to the other's center 150 on y; x center 252 to 250.
    expect(result.dx).toBe(-2);
    expect(result.dy).toBe(0);
  });

  it("leaves rects alone beyond the threshold", () => {
    const result = snapMove(
      { x: 10, y: 400, width: 50, height: 50 },
      [other],
      4,
    );
    expect(result).toEqual({ dx: 0, dy: 0, guides: [] });
  });
});

describe("resizeRect", () => {
  const start = { x: 100, y: 100, width: 200, height: 100 };

  it("moves only the edges of the handle", () => {
    expect(resizeRect(start, "se", 50, 20).rect).toEqual({
      x: 100,
      y: 100,
      width: 250,
      height: 120,
    });
    expect(resizeRect(start, "w", 30, 999).rect).toEqual({
      x: 130,
      y: 100,
      width: 170,
      height: 100,
    });
  });

  it("flips when dragged past the opposite edge", () => {
    expect(resizeRect(start, "e", -260, 0).rect).toEqual({
      x: 40,
      y: 100,
      width: 60,
      height: 100,
    });
  });

  it("keeps the aspect ratio with Shift", () => {
    const { rect } = resizeRect(start, "e", 100, 0, { keepAspect: true });
    expect(rect.width).toBe(300);
    expect(rect.height).toBe(150);
  });

  it("resizes from the center with Alt", () => {
    expect(resizeRect(start, "e", 20, 0, { fromCenter: true }).rect).toEqual({
      x: 80,
      y: 100,
      width: 240,
      height: 100,
    });
  });

  it("snaps the moving edge and never goes below the minimum size", () => {
    const snapped = resizeRect(start, "e", 97, 0, {
      candidates: [{ x: 400, y: 400, width: 10, height: 10 }],
      threshold: 4,
    });
    expect(snapped.rect.width).toBe(300);
    expect(snapped.guides).toHaveLength(1);
    expect(resizeRect(start, "e", -200, 0, { minSize: 8 }).rect.width).toBe(8);
  });
});

describe("handleAt", () => {
  const box = { x: 100, y: 100, width: 200, height: 100 };

  it("finds corner and edge handles", () => {
    expect(handleAt(box, 101, 99)).toBe("nw");
    expect(handleAt(box, 300, 200)).toBe("se");
    expect(handleAt(box, 200, 100)).toBe("n");
    expect(handleAt(box, 300, 150)).toBe("e");
    expect(handleAt(box, 200, 150)).toBeNull();
  });

  it("offers only corners on small boxes", () => {
    const small = { x: 0, y: 0, width: 16, height: 16 };
    expect(handleAt(small, 8, 0)).not.toBe("n");
  });
});
