import { describe, expect, it } from "vitest";
import { ArtboardReveal, RevealScheduler } from "./reveal";

/** A: a1 (a1x, a1y), a2 (a2x) — breadth-first: A a1 a2 a1x a1y a2x */
const order = ["A", "a1", "a2", "a1x", "a1y", "a2x"];
const parents: Record<string, string | null> = {
  A: null,
  a1: "A",
  a2: "A",
  a1x: "a1",
  a1y: "a1",
  a2x: "a2",
};
const parentOf = (id: string) => parents[id] ?? null;

describe("ArtboardReveal", () => {
  it("reveals nodes breadth-first a slice at a time", () => {
    const reveal = new ArtboardReveal("A", order, parentOf);
    expect(reveal.isRevealed("A")).toBe(true);
    expect(reveal.isRevealed("a1")).toBe(false);
    expect(reveal.advance(2)).toBe(2);
    expect(reveal.isRevealed("a2")).toBe(true);
    expect(reveal.isRevealed("a1x")).toBe(false);
    expect(reveal.remaining).toBe(3);
  });

  it("counts each parent's visible children", () => {
    const reveal = new ArtboardReveal("A", order, parentOf);
    expect(reveal.revision("A")).toBe(0);
    expect(reveal.revision("a1x")).toBe(-1);
    reveal.advance(1);
    expect(reveal.revision("A")).toBe(1);
    reveal.advance(2);
    expect(reveal.revision("A")).toBe(2);
    expect(reveal.revision("a1")).toBe(1);
    expect(reveal.revision("a2")).toBe(0);
  });

  it("tells only parents whose children appeared", () => {
    const reveal = new ArtboardReveal("A", order, parentOf);
    const told: string[] = [];
    for (const id of ["A", "a1", "a2"])
      reveal.subscribe(id, () => told.push(id));
    reveal.advance(2);
    expect(told).toEqual(["A"]);
    reveal.advance(2);
    expect(told).toEqual(["A", "a1"]);
  });

  it("finishes, keeps revisions and treats unknown ids as visible", () => {
    const reveal = new ArtboardReveal("A", order, parentOf);
    let completed = 0;
    reveal.onComplete(() => completed++);
    reveal.advance(100);
    expect(reveal.complete).toBe(true);
    expect(completed).toBe(1);
    expect(reveal.revision("A")).toBe(2);
    expect(reveal.revision("a1")).toBe(2);
    expect(reveal.isRevealed("added-later")).toBe(true);
    expect(reveal.advance(5)).toBe(0);
  });

  it("starts complete when everything fits at once", () => {
    const reveal = new ArtboardReveal("A", order, parentOf, order.length);
    expect(reveal.complete).toBe(true);
    let completed = 0;
    reveal.onComplete(() => completed++);
    expect(completed).toBe(1);
  });
});

describe("RevealScheduler", () => {
  it("spends the frame budget by priority", () => {
    const scheduler = new RevealScheduler(3, 1, 100);
    const first = new ArtboardReveal("A", order, parentOf);
    const second = new ArtboardReveal("B", ["B", "b1", "b2"], (id) =>
      id === "B" ? null : "B",
    );
    scheduler.add(first);
    scheduler.add(second);
    const spent = scheduler.tick((id) => (id === "B" ? 0 : 1));
    expect(spent).toBe(3);
    expect(second.complete).toBe(true);
    expect(first.revealedCount).toBe(2);
    expect(scheduler.count).toBe(1);
  });

  it("adapts the budget to frame times", () => {
    const scheduler = new RevealScheduler(1000, 100, 2000);
    scheduler.observeFrame(40);
    expect(scheduler.frameBudget).toBe(600);
    scheduler.observeFrame(10);
    expect(scheduler.frameBudget).toBe(720);
    for (let i = 0; i < 20; i++) scheduler.observeFrame(100);
    expect(scheduler.frameBudget).toBe(100);
  });
});
