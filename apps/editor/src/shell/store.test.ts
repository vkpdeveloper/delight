import { describe, expect, it, vi } from "vitest";
import { createStore } from "@/shell/store";

describe("createStore", () => {
  it("merges updates and tells listeners", () => {
    const store = createStore({ count: 0, name: "a" });
    const listener = vi.fn();
    store.subscribe(listener);
    store.set({ count: 1 });
    store.set((state) => ({ count: state.count + 1 }));
    expect(store.get()).toEqual({ count: 2, name: "a" });
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("skips updates that change nothing", () => {
    const store = createStore({ count: 0 });
    const before = store.get();
    const listener = vi.fn();
    store.subscribe(listener);
    store.set({ count: 0 });
    expect(listener).not.toHaveBeenCalled();
    expect(store.get()).toBe(before);
  });

  it("stops telling a listener once it unsubscribes", () => {
    const store = createStore({ count: 0 });
    const listener = vi.fn();
    const unsubscribe = store.subscribe(listener);
    unsubscribe();
    store.set({ count: 1 });
    expect(listener).not.toHaveBeenCalled();
  });
});
