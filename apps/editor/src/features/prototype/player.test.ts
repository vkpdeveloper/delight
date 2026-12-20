import type { Action } from "@delight/protocol";
import { describe, expect, it } from "vitest";
import { LAYERS, SCREENS, shopSource } from "./fixtures";
import {
  applyUndo,
  back,
  canGoBack,
  currentVisit,
  goTo,
  isCovered,
  MISSING_SCREEN,
  type PlayerContext,
  type PlayerState,
  restart,
  runAction,
  startPlayer,
} from "./player";

const source = shopSource();
const ctx: PlayerContext = {
  library: source.library,
  hasScreen: (id) => source.artboard(id) !== undefined,
  node: (id) => source.node(id),
};

function run(state: PlayerState, action: Action, nodeId: string = LAYERS.pay) {
  const visit = currentVisit(state);
  return runAction(state, action, ctx, { nodeId, visitKey: visit.key });
}

describe("the prototype player", () => {
  it("goes to a screen and comes back the way it came", () => {
    const start = startPlayer(SCREENS.home);
    const push = {
      animation: "push" as const,
      from: "right" as const,
      durationMs: 300,
      easing: "easeOut" as const,
    };
    const there = run(start, {
      kind: "navigate",
      artboardId: SCREENS.receipt,
      transition: push,
    }).state;
    expect(currentVisit(there).artboardId).toBe(SCREENS.receipt);
    expect(there.change).toMatchObject({ kind: "screen", reverse: false });
    expect(canGoBack(there)).toBe(true);

    const home = back(there);
    expect(currentVisit(home).artboardId).toBe(SCREENS.home);
    expect(home.change).toMatchObject({
      kind: "screen",
      reverse: true,
      transition: push,
    });
    // The visit that comes back is the same one, with what it held.
    expect(currentVisit(home).key).toBe(currentVisit(start).key);
  });

  it("opens overlays on top and closes them before going back", () => {
    const start = startPlayer(SCREENS.home);
    const open = run(start, {
      kind: "openOverlay",
      artboardId: SCREENS.menu,
      position: "bottom",
    }).state;
    expect(open.overlays).toHaveLength(1);
    expect(open.overlays[0]).toMatchObject({
      artboardId: SCREENS.menu,
      position: "bottom",
      backdrop: true,
      closeOnOutsideClick: true,
    });
    // The sheet moves in from the bottom when the action names no transition.
    expect(open.overlays[0]?.arrival).toMatchObject({
      animation: "moveIn",
      from: "bottom",
    });
    expect(isCovered(open, currentVisit(open).key)).toBe(true);

    const closed = back(open);
    expect(closed.overlays).toHaveLength(0);
    expect(currentVisit(closed).artboardId).toBe(SCREENS.home);
  });

  it("leaves the screen alone and says so when a link goes nowhere", () => {
    const start = startPlayer(SCREENS.home);
    const result = run(start, {
      kind: "navigate",
      artboardId: "ab_gone00001",
    });
    expect(result.state.notice).toBe(MISSING_SCREEN);
    expect(result.state.history).toEqual(start.history);
  });

  it("shows a layer while hovering and takes it back after", () => {
    const start = startPlayer(SCREENS.home);
    const shown = run(
      start,
      { kind: "show", nodeId: LAYERS.tip },
      LAYERS.card,
    );
    const visit = currentVisit(shown.state);
    expect(visit.state.visible[LAYERS.tip]).toBe(true);
    if (!shown.undo) throw new Error("Show gives an undo");
    const after = applyUndo(shown.state, shown.undo);
    expect(currentVisit(after).state.visible[LAYERS.tip]).toBeUndefined();
  });

  it("sets and toggles an instance's variant in this visit only", () => {
    const start = startPlayer(SCREENS.home);
    const toggled = run(
      start,
      { kind: "toggle", name: "variant" },
      LAYERS.save,
    ).state;
    expect(currentVisit(toggled).state.values[LAYERS.save]).toEqual({
      variant: "outline",
    });
    const again = run(
      toggled,
      { kind: "toggle", name: "variant" },
      LAYERS.save,
    ).state;
    expect(currentVisit(again).state.values[LAYERS.save]).toEqual({
      variant: "primary",
    });
  });

  it("hands back addresses only when they are allowed", () => {
    const start = startPlayer(SCREENS.home);
    expect(
      run(start, { kind: "openUrl", url: "https://example.com" }).url,
    ).toBe("https://example.com");
    expect(
      run(start, { kind: "openUrl", url: "javascript:alert(1)" }).url,
    ).toBeUndefined();
  });

  it("restarts at the first screen, or at a flow's", () => {
    const start = startPlayer(SCREENS.home);
    const there = run(start, {
      kind: "navigate",
      artboardId: SCREENS.receipt,
    }).state;
    const again = restart(there);
    expect(again.history).toHaveLength(1);
    expect(currentVisit(again).artboardId).toBe(SCREENS.home);
    const flow = goTo(again, SCREENS.receipt);
    expect(flow.start).toBe(SCREENS.receipt);
    expect(restart(flow).history[0]?.artboardId).toBe(SCREENS.receipt);
  });
});
