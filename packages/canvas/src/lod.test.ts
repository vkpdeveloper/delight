import { describe, expect, it } from "vitest";
import {
  DEFAULT_LOD_CONFIG,
  type LodCandidate,
  type LodConfig,
  overviewLod,
  planDetail,
} from "./lod";

const viewport = { width: 1000, height: 800 };
const camera = { x: 0, y: 0, zoom: 1 };

function board(
  id: string,
  x: number,
  y: number,
  nodeCount = 100,
  selected = false,
): LodCandidate {
  return { id, frame: { x, y, width: 300, height: 300 }, nodeCount, selected };
}

const config: LodConfig = { ...DEFAULT_LOD_CONFIG, maxNewWhileIdle: 100 };

describe("planDetail", () => {
  it("mounts artboards near the viewport and skips far ones", () => {
    const plan = planDetail({
      camera,
      viewport,
      candidates: [
        board("on", 100, 100),
        board("near", 1100, 100),
        board("far", 5000, 0),
      ],
      mounted: new Set(),
      moving: false,
      config,
    });
    expect([...plan.detail].sort()).toEqual(["near", "on"]);
  });

  it("shows no DOM below the detail zoom", () => {
    const plan = planDetail({
      camera: { x: 0, y: 0, zoom: config.minDetailZoom / 2 },
      viewport,
      candidates: [board("on", 100, 100)],
      mounted: new Set(["on"]),
      moving: false,
      config,
    });
    expect(plan.detail.size).toBe(0);
  });

  it("respects the node budget, selected and on-screen artboards first", () => {
    const plan = planDetail({
      camera,
      viewport,
      candidates: [
        board("center", 350, 250, 600),
        board("edge", 1050, 0, 600),
        board("picked", 1100, 500, 600, true),
      ],
      mounted: new Set(),
      moving: false,
      config: { ...config, nodeBudget: 1000 },
    });
    expect([...plan.detail]).toEqual(["picked"]);
    expect(plan.deferred).toBe(2);
  });

  it("still mounts one artboard that alone is over the budget", () => {
    const plan = planDetail({
      camera,
      viewport,
      candidates: [board("huge", 100, 100, 1_000_000)],
      mounted: new Set(),
      moving: false,
      config: { ...config, nodeBudget: 1000 },
    });
    expect([...plan.detail]).toEqual(["huge"]);
  });

  it("limits new mounts while the camera moves but keeps mounted ones", () => {
    const plan = planDetail({
      camera,
      viewport,
      candidates: [board("a", 0, 0), board("b", 350, 0), board("c", 700, 0)],
      mounted: new Set(["c"]),
      moving: true,
      config: { ...config, maxNewWhileMoving: 1 },
    });
    expect(plan.detail.has("c")).toBe(true);
    expect(plan.detail.size).toBe(2);
    expect(plan.deferred).toBe(1);
  });

  it("keeps a mounted artboard inside the keep area", () => {
    const candidates = [board("kept", 1800, 0)];
    const keep = planDetail({
      camera,
      viewport,
      candidates,
      mounted: new Set(["kept"]),
      moving: false,
      config,
    });
    expect(keep.detail.has("kept")).toBe(true);
    const fresh = planDetail({
      camera,
      viewport,
      candidates,
      mounted: new Set(),
      moving: false,
      config,
    });
    expect(fresh.detail.has("kept")).toBe(false);
  });
});

describe("overviewLod", () => {
  it("draws tiny artboards as bounds", () => {
    const frame = { x: 0, y: 0, width: 400, height: 400 };
    expect(overviewLod(frame, 0.05)).toBe("bounds");
    expect(overviewLod(frame, 0.15)).toBe("preview");
  });
});
