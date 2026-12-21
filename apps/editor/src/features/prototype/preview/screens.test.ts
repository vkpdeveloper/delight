import type { Node } from "@delight/protocol";
import { describe, expect, it } from "vitest";
import { PAGE, SCREENS, shopArtboards, shopNodes } from "../fixtures";
import { flowScreens, pageScreens, stepFrom } from "./screens";

describe("flowScreens", () => {
  it("lists the screens a flow reaches, and leaves overlays out", () => {
    const nodes = shopNodes();
    const walk = flowScreens(
      SCREENS.home,
      (id) => nodes[id],
      () => true,
    );
    expect(walk.screens).toEqual([SCREENS.home, SCREENS.receipt]);
    expect(walk.pending).toEqual([]);
  });

  it("follows links through an overlay to the screen after it", () => {
    const nodes: Record<string, Node[]> = shopNodes();
    const menu = nodes[SCREENS.menu] ?? [];
    nodes[SCREENS.menu] = menu.map((node) => ({
      ...node,
      interactions: [
        {
          trigger: { kind: "click" },
          action: { kind: "navigate", artboardId: SCREENS.admin },
        },
      ],
    }));
    const walk = flowScreens(
      SCREENS.home,
      (id) => nodes[id],
      () => true,
    );
    expect(walk.screens).toEqual([
      SCREENS.home,
      SCREENS.receipt,
      SCREENS.admin,
    ]);
  });

  it("says which screens it is still waiting for", () => {
    const nodes = shopNodes();
    const walk = flowScreens(
      SCREENS.home,
      (id) => (id === SCREENS.home ? nodes[id] : undefined),
      () => true,
    );
    expect(walk.screens).toEqual([SCREENS.home, SCREENS.receipt]);
    expect(walk.pending).toEqual([SCREENS.receipt, SCREENS.menu]);
  });

  it("skips links to screens that are gone", () => {
    const nodes = shopNodes();
    const walk = flowScreens(
      SCREENS.home,
      (id) => nodes[id],
      (id) => id !== SCREENS.receipt,
    );
    expect(walk.screens).toEqual([SCREENS.home]);
  });
});

describe("pageScreens", () => {
  it("reads a page in rows, left to right", () => {
    const boards = shopArtboards().map((board) =>
      board.id === SCREENS.menu ? { ...board, x: -400, y: 900 } : board,
    );
    expect(pageScreens(boards, PAGE)).toEqual([
      SCREENS.home,
      SCREENS.receipt,
      SCREENS.menu,
    ]);
  });
});

describe("stepFrom", () => {
  const list = [SCREENS.home, SCREENS.receipt];
  it("steps forward and back, and stops at the ends", () => {
    expect(stepFrom(list, SCREENS.home, 1)).toBe(SCREENS.receipt);
    expect(stepFrom(list, SCREENS.receipt, 1)).toBeUndefined();
    expect(stepFrom(list, SCREENS.home, -1)).toBeUndefined();
  });

  it("starts the list from a screen that isn't in it", () => {
    expect(stepFrom(list, SCREENS.admin, 1)).toBe(SCREENS.home);
  });
});
