import type { NodeId } from "./types";

type Listener = () => void;

/**
 * Mounts a large artboard a slice at a time.
 *
 * Nodes are revealed in breadth-first order, so outer boxes appear before
 * their contents, and each frame mounts only as many nodes as the frame
 * budget allows. A node's children sit next to each other in breadth-first
 * order, so each parent can tell in O(1) how many of its children are
 * visible, and only parents whose children changed this frame re-render.
 *
 * Nodes added after the plan was made are always visible.
 */
export class ArtboardReveal {
  readonly artboardId: NodeId;
  private order: NodeId[];
  private indexOf = new Map<NodeId, number>();
  private parentAt: (NodeId | null)[];
  private childStart = new Map<NodeId, number>();
  private childCount = new Map<NodeId, number>();
  private revealed = 0;
  private readonly size: number;
  private listeners = new Map<NodeId, Set<Listener>>();
  private completeListeners = new Set<Listener>();
  private done = false;

  /**
   * @param order breadth-first ids, artboard first
   * @param parentOf parent lookup for the ids in `order`
   * @param initial nodes visible straight away (the artboard itself at least)
   */
  constructor(
    artboardId: NodeId,
    order: NodeId[],
    parentOf: (id: NodeId) => NodeId | null,
    initial = 1,
  ) {
    this.artboardId = artboardId;
    this.order = order;
    this.size = order.length;
    this.parentAt = order.map((id) => parentOf(id));
    order.forEach((id, i) => {
      this.indexOf.set(id, i);
      const parent = this.parentAt[i];
      if (parent) {
        if (!this.childStart.has(parent)) this.childStart.set(parent, i);
        this.childCount.set(parent, (this.childCount.get(parent) ?? 0) + 1);
      }
    });
    this.revealed = Math.min(Math.max(1, initial), order.length);
    if (this.revealed >= order.length) this.finish();
  }

  get complete(): boolean {
    return this.done;
  }

  get total(): number {
    return this.size;
  }

  get revealedCount(): number {
    return this.done ? this.size : this.revealed;
  }

  get remaining(): number {
    return this.done ? 0 : this.size - this.revealed;
  }

  isRevealed = (id: NodeId): boolean => {
    if (this.done) return true;
    const i = this.indexOf.get(id);
    return i === undefined || i < this.revealed;
  };

  /**
   * How many of this node's planned children are visible, or -1 when it has
   * none in the plan. Stays the same when the reveal finishes, so finishing
   * re-renders nothing.
   */
  revision = (id: NodeId): number => {
    const count = this.childCount.get(id);
    if (count === undefined) return -1;
    if (this.done) return count;
    const start = this.childStart.get(id) ?? 0;
    const visible = this.revealed - start;
    return visible <= 0 ? 0 : visible >= count ? count : visible;
  };

  subscribe = (id: NodeId, listener: Listener): (() => void) => {
    let set = this.listeners.get(id);
    if (!set) {
      set = new Set();
      this.listeners.set(id, set);
    }
    set.add(listener);
    return () => {
      const current = this.listeners.get(id);
      if (!current) return;
      current.delete(listener);
      if (current.size === 0) this.listeners.delete(id);
    };
  };

  onComplete(listener: Listener): () => void {
    if (this.done) {
      listener();
      return () => {};
    }
    this.completeListeners.add(listener);
    return () => this.completeListeners.delete(listener);
  }

  /** Reveal up to `count` more nodes and return how many were revealed. */
  advance(count: number): number {
    if (this.done || count <= 0) return 0;
    const from = this.revealed;
    const to = Math.min(this.order.length, from + Math.ceil(count));
    this.revealed = to;
    const parents = new Set<NodeId>();
    for (let i = from; i < to; i++) {
      const parent = this.parentAt[i];
      if (parent) parents.add(parent);
    }
    for (const parent of parents) {
      const set = this.listeners.get(parent);
      if (set) for (const listener of [...set]) listener();
    }
    if (to >= this.order.length) this.finish();
    return to - from;
  }

  private finish(): void {
    if (this.done) return;
    this.done = true;
    // Free the plan; everything is visible from now on. Child counts stay so
    // `revision` keeps returning the same values.
    this.order = [];
    this.parentAt = [];
    this.indexOf = new Map();
    this.childStart = new Map();
    for (const listener of [...this.completeListeners]) listener();
    this.completeListeners.clear();
  }
}

/**
 * Shares a per-frame node budget between artboards that are still revealing,
 * and adapts the budget to how long frames are taking.
 */
export class RevealScheduler {
  private active = new Map<NodeId, ArtboardReveal>();
  private budget: number;
  private readonly minBudget: number;
  private readonly maxBudget: number;

  constructor(initialBudget = 600, minBudget = 80, maxBudget = 4000) {
    this.budget = initialBudget;
    this.minBudget = minBudget;
    this.maxBudget = maxBudget;
  }

  get pending(): boolean {
    for (const reveal of this.active.values())
      if (!reveal.complete) return true;
    return false;
  }

  get frameBudget(): number {
    return this.budget;
  }

  add(reveal: ArtboardReveal): void {
    if (!reveal.complete) this.active.set(reveal.artboardId, reveal);
  }

  remove(artboardId: NodeId): void {
    this.active.delete(artboardId);
  }

  /** Feed the last frame's duration so the budget follows the device. */
  observeFrame(frameMs: number): void {
    if (frameMs > 22) this.budget = Math.max(this.minBudget, this.budget * 0.6);
    else if (frameMs < 17.5)
      this.budget = Math.min(this.maxBudget, this.budget * 1.2);
  }

  get count(): number {
    return this.active.size;
  }

  /**
   * Spend this frame's budget, lowest priority value first. `scale` shrinks
   * the budget for frames that have other work, such as a moving camera.
   */
  tick(priority: (artboardId: NodeId) => number, scale = 1): number {
    if (this.active.size === 0) return 0;
    const queue = [...this.active.values()].sort(
      (a, b) => priority(a.artboardId) - priority(b.artboardId),
    );
    let left = Math.max(1, Math.round(this.budget * scale));
    let spent = 0;
    for (const reveal of queue) {
      if (left <= 0) break;
      const n = reveal.advance(left);
      left -= n;
      spent += n;
      if (reveal.complete) this.active.delete(reveal.artboardId);
    }
    return spent;
  }
}
