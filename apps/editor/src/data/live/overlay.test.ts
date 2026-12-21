import type { Interaction, Node, NodeId } from "@delight/protocol";
import { describe, expect, it } from "vitest";
import {
  LAYERS,
  SCREENS,
  shopArtboards,
  shopNodes,
} from "@/features/prototype/fixtures";
import { overlayArtboard } from "./overlay";

function home() {
  const artboard = shopArtboards().find((item) => item.id === SCREENS.home);
  if (!artboard) throw new Error("Home is missing");
  const nodes = new Map<NodeId, Node>(
    (shopNodes()[SCREENS.home] ?? []).map((node) => [node.id, node]),
  );
  return { artboard, nodes };
}

const back: Interaction = {
  trigger: { kind: "click" },
  action: { kind: "back" },
};

describe("pending prototype writes", () => {
  it("draws a layer's new interactions before the runtime answers", () => {
    const { artboard, nodes } = home();
    const result = overlayArtboard(artboard, nodes, [
      {
        op: "patchNode",
        nodeId: LAYERS.pay,
        set: {},
        unset: [],
        interactions: [back],
      },
    ]);
    expect(result.nodes?.get(LAYERS.pay)?.interactions).toEqual([back]);
  });

  it("removes them all for an empty list, and keeps them when left out", () => {
    const { artboard, nodes } = home();
    const cleared = overlayArtboard(artboard, nodes, [
      {
        op: "patchNode",
        nodeId: LAYERS.pay,
        set: {},
        unset: [],
        interactions: [],
      },
    ]);
    expect(cleared.nodes?.get(LAYERS.pay)?.interactions).toBeUndefined();
    const renamed = overlayArtboard(artboard, nodes, [
      { op: "patchNode", nodeId: LAYERS.pay, name: "Pay", set: {}, unset: [] },
    ]);
    expect(renamed.nodes?.get(LAYERS.pay)?.interactions).toHaveLength(1);
  });

  it("keeps interactions on new layers", () => {
    const { artboard, nodes } = home();
    const result = overlayArtboard(artboard, nodes, [
      {
        op: "insertNodes",
        parent: { artboardId: SCREENS.home },
        position: { kind: "end" },
        nodes: [
          {
            id: "n_newbutton1",
            kind: "text",
            name: "Done",
            props: {},
            interactions: [back],
          },
        ],
      },
    ]);
    expect(result.nodes?.get("n_newbutton1")?.interactions).toEqual([back]);
  });

  it("starts, renames and removes a flow", () => {
    const { artboard, nodes } = home();
    const renamed = overlayArtboard(artboard, nodes, [
      {
        op: "updateArtboard",
        artboardId: SCREENS.home,
        flow: { name: "Buy", description: "" },
      },
    ]);
    expect(renamed.artboard?.flow).toEqual({ name: "Buy", description: "" });
    const removed = overlayArtboard(artboard, nodes, [
      { op: "updateArtboard", artboardId: SCREENS.home, removeFlow: true },
    ]);
    expect(removed.artboard).toBeDefined();
    expect(removed.artboard && "flow" in removed.artboard).toBe(false);
  });
});
