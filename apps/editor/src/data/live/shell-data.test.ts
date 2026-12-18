import type { Node, NodeId } from "@delight/protocol";
import { describe, expect, test } from "vitest";
import { smallNodes } from "@/features/layers/fixtures";
import { layersOf } from "./shell-data";

const desktop = new Map<NodeId, Node>(
  smallNodes
    .filter((node) => node.artboardId === "ab_desktop01")
    .map((node) => [node.id, node] as const),
);

describe("layersOf", () => {
  test("nests a loaded artboard's nodes under their parents in order", () => {
    const layers = layersOf(desktop);
    expect(layers.map((layer) => layer.name)).toEqual(
      [...desktop.values()]
        .filter((node) => !node.parentId)
        .sort((a, b) => (a.order < b.order ? -1 : 1))
        .map((node) => node.name),
    );
    const header = layers.find((layer) => layer.id === "n_header01");
    expect(header?.children?.slice(0, 2).map((child) => child.name)).toEqual([
      "Logo",
      "Nav",
    ]);
    expect(header?.children?.[0]?.kind).toBe("image");
  });

  test("puts a node whose parent is missing at the artboard root", () => {
    const logo = desktop.get("n_logo0001" as NodeId);
    expect(logo).toBeDefined();
    const nodes = new Map(desktop);
    nodes.delete("n_header01" as NodeId);
    const layers = layersOf(nodes);
    expect(layers.some((layer) => layer.id === logo?.id)).toBe(true);
  });

  test("is empty for an artboard this editor hasn't loaded", () => {
    expect(layersOf(undefined)).toEqual([]);
  });
});
