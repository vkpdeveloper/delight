import { describe, expect, it } from "vitest";
import { CanvasStore } from "../store";
import { generatePage } from "./generate-page";

describe("generatePage", () => {
  it("makes exactly the number of nodes asked for", () => {
    for (const nodes of [3, 50, 401, 2_500]) {
      const page = generatePage({ nodes, seed: nodes });
      expect(page.snapshot.nodes).toHaveLength(nodes);
    }
  });

  it("gives the same page for the same seed", () => {
    const a = generatePage({ nodes: 1_000, seed: 7 });
    const b = generatePage({ nodes: 1_000, seed: 7 });
    const c = generatePage({ nodes: 1_000, seed: 8 });
    expect(JSON.stringify(a.snapshot)).toBe(JSON.stringify(b.snapshot));
    expect(JSON.stringify(a.snapshot)).not.toBe(JSON.stringify(c.snapshot));
  });

  it("builds a well-formed tree the store can load", () => {
    const page = generatePage({ nodes: 5_000, seed: 3 });
    const ids = new Set(page.snapshot.nodes.map((n) => n.id));
    expect(ids.size).toBe(5_000);
    const byId = new Map(page.snapshot.nodes.map((n) => [n.id, n]));
    for (const node of page.snapshot.nodes) {
      for (const child of node.children) {
        expect(byId.get(child)?.parentId).toBe(node.id);
      }
      if (node.parentId === null) {
        expect(node.kind).toBe("artboard");
        expect(node.frame).toBeDefined();
      } else {
        expect(byId.get(node.parentId)?.children).toContain(node.id);
      }
    }
    const store = new CanvasStore(page.snapshot);
    let counted = 0;
    for (const id of page.artboardIds) counted += store.nodeCount(id);
    expect(counted).toBe(5_000);
    expect(store.nodeCount(page.denseArtboardId)).toBe(500);
    expect(store.nodeCount(page.longArtboardId)).toBe(300);
    expect(store.getNode(page.longArtboardId)?.frame?.height).toBeGreaterThan(
      2_000,
    );
  });

  it("keeps artboards from overlapping", () => {
    const page = generatePage({ nodes: 20_000, seed: 1 });
    const frames = page.artboardIds.map((id) => {
      const frame = page.snapshot.nodes.find((n) => n.id === id)?.frame;
      if (!frame) throw new Error(`no frame for ${id}`);
      return frame;
    });
    for (let i = 0; i < frames.length; i++) {
      for (let j = i + 1; j < frames.length; j++) {
        const a = frames[i];
        const b = frames[j];
        if (!a || !b) continue;
        const overlap =
          a.x < b.x + b.width &&
          b.x < a.x + a.width &&
          a.y < b.y + b.height &&
          b.y < a.y + a.height;
        expect(overlap).toBe(false);
      }
    }
  });
});
