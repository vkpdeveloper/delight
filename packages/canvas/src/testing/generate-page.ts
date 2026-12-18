import type {
  CanvasNode,
  CanvasPageSnapshot,
  NodeId,
  Rect,
  StyleValue,
} from "../types";

/**
 * A large, realistic page for measuring the canvas: hundreds of desktop and
 * phone screens of nested flex and grid layout, one very dense artboard and
 * one very long one. The same seed always gives the same page, and the
 * total node count (artboards included) is exactly `nodes`.
 */

export interface GeneratePageOptions {
  /** Total nodes, artboards included. Defaults to 100,000. */
  nodes?: number;
  seed?: number;
  /** Nodes in the dense artboard. Defaults to a tenth of the page. */
  denseNodes?: number;
  /** Nodes in the long artboard. Defaults to 6% of the page. */
  longNodes?: number;
  /** Ordinary screens. Defaults to about one per 230 nodes. */
  screens?: number;
}

export interface GeneratedPage {
  snapshot: CanvasPageSnapshot;
  /** The artboard with the most nodes in the least space. */
  denseArtboardId: NodeId;
  /** A desktop page tens of thousands of pixels tall. */
  longArtboardId: NodeId;
  /** Every artboard, in page order. */
  artboardIds: NodeId[];
  bounds: Rect;
}

type Style = Record<string, StyleValue>;

interface MutableNode extends Omit<CanvasNode, "children"> {
  children: NodeId[];
}

/** Small, fast, seeded random numbers (mulberry32). */
export function createRandom(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = [
  "account",
  "activity",
  "billing",
  "calendar",
  "checkout",
  "dashboard",
  "delivery",
  "draft",
  "export",
  "favorites",
  "feedback",
  "files",
  "growth",
  "inbox",
  "insights",
  "invoice",
  "library",
  "messages",
  "notes",
  "orders",
  "overview",
  "payments",
  "people",
  "plans",
  "projects",
  "reports",
  "review",
  "schedule",
  "search",
  "settings",
  "shared",
  "starred",
  "team",
  "tasks",
  "today",
  "updates",
  "usage",
  "weekly",
  "workspace",
  "yearly",
];

const PALETTE = [
  "#f97316",
  "#0ea5e9",
  "#22c55e",
  "#a855f7",
  "#eab308",
  "#ef4444",
  "#14b8a6",
  "#6366f1",
  "#ec4899",
  "#64748b",
];

const FONT = '"Geist", ui-sans-serif, system-ui, sans-serif';

class PageBuilder {
  readonly nodes: MutableNode[] = [];
  private byId = new Map<NodeId, MutableNode>();
  private counter = 0;
  remaining = 0;

  constructor(readonly random: () => number) {}

  pick<T>(items: readonly T[]): T {
    const item = items[Math.floor(this.random() * items.length)];
    if (item === undefined) throw new Error("pick from an empty list");
    return item;
  }

  words(min: number, max: number): string {
    const count = min + Math.floor(this.random() * (max - min + 1));
    const out: string[] = [];
    for (let i = 0; i < count; i++) out.push(this.pick(WORDS));
    const text = out.join(" ");
    return text.charAt(0).toUpperCase() + text.slice(1);
  }

  artboard(name: string, frame: Rect, budget: number, style: Style): NodeId {
    const id = `ab${(this.counter++).toString(36)}`;
    const node: MutableNode = {
      id,
      kind: "artboard",
      name,
      parentId: null,
      children: [],
      frame,
      style,
    };
    this.nodes.push(node);
    this.byId.set(id, node);
    this.remaining = budget - 1;
    return id;
  }

  /** Adds a node if the artboard's budget allows; returns null when spent. */
  add(
    parentId: NodeId,
    name: string,
    style: Style,
    extra: Partial<Pick<CanvasNode, "kind" | "tag" | "text" | "attrs">> = {},
  ): NodeId | null {
    if (this.remaining <= 0) return null;
    const parent = this.byId.get(parentId);
    if (!parent) return null;
    this.remaining--;
    const id = `n${(this.counter++).toString(36)}`;
    const node: MutableNode = {
      id,
      kind: extra.kind ?? "element",
      name,
      parentId,
      children: [],
      tag: extra.tag ?? "div",
      style,
      ...(extra.text !== undefined ? { text: extra.text } : {}),
      ...(extra.attrs ? { attrs: extra.attrs } : {}),
    };
    parent.children.push(id);
    this.nodes.push(node);
    this.byId.set(id, node);
    return id;
  }

  text(
    parentId: NodeId,
    name: string,
    text: string,
    style: Style,
    tag = "div",
  ) {
    return this.add(parentId, name, style, { kind: "text", text, tag });
  }

  /** Spend what's left of the budget on small footer links. */
  pad(artboardId: NodeId): void {
    if (this.remaining <= 0) return;
    const footer = this.add(artboardId, "Footer", {
      display: "flex",
      flexWrap: "wrap",
      gap: 6,
      padding: 16,
      fontSize: 11,
      color: "#6b6862",
    });
    while (footer && this.remaining > 0) {
      this.text(footer, "Link", this.words(1, 2), {});
    }
  }
}

function header(b: PageBuilder, parent: NodeId, phone: boolean): void {
  const bar = b.add(parent, "Header", {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    height: phone ? 52 : 64,
    padding: phone ? "0 16px" : "0 32px",
    borderBottom: "1px solid #e6e4df",
    flexShrink: 0,
  });
  if (!bar) return;
  b.add(bar, "Logo", {
    width: 28,
    height: 28,
    borderRadius: 8,
    background: b.pick(PALETTE),
  });
  if (!phone) {
    const nav = b.add(bar, "Nav", { display: "flex", gap: 20, fontSize: 14 });
    if (nav)
      for (let i = 0; i < 5; i++) b.text(nav, "Nav item", b.words(1, 1), {});
  }
  b.text(
    bar,
    "Button",
    b.words(1, 2),
    {
      padding: "6px 12px",
      borderRadius: 8,
      background: "#1c1b19",
      color: "#ffffff",
      fontSize: 13,
    },
    "button",
  );
}

function hero(b: PageBuilder, parent: NodeId, phone: boolean): void {
  const section = b.add(parent, "Hero", {
    display: "flex",
    flexDirection: "column",
    gap: 12,
    padding: phone ? "24px 16px" : "48px 32px",
  });
  if (!section) return;
  b.text(
    section,
    "Heading",
    b.words(2, 5),
    {
      fontSize: phone ? 26 : 40,
      fontWeight: 600,
      letterSpacing: "-0.02em",
      lineHeight: 1.1,
    },
    "h1",
  );
  b.text(
    section,
    "Body",
    b.words(12, 24),
    {
      fontSize: phone ? 14 : 16,
      color: "#6b6862",
      maxWidth: 640,
      lineHeight: 1.5,
    },
    "p",
  );
  const actions = b.add(section, "Actions", { display: "flex", gap: 8 });
  if (actions) {
    b.text(
      actions,
      "Primary",
      b.words(1, 2),
      {
        padding: "10px 16px",
        borderRadius: 8,
        background: b.pick(PALETTE),
        color: "#ffffff",
        fontSize: 14,
      },
      "button",
    );
    b.text(
      actions,
      "Secondary",
      b.words(1, 2),
      {
        padding: "10px 16px",
        borderRadius: 8,
        background: "#f1f0ec",
        fontSize: 14,
      },
      "button",
    );
  }
}

function cardGrid(
  b: PageBuilder,
  parent: NodeId,
  phone: boolean,
  cards: number,
): void {
  const section = b.add(parent, "Section", {
    display: "flex",
    flexDirection: "column",
    gap: 12,
    padding: phone ? "8px 16px" : "16px 32px",
  });
  if (!section) return;
  b.text(
    section,
    "Section title",
    b.words(1, 3),
    { fontSize: 18, fontWeight: 600 },
    "h2",
  );
  const grid = b.add(section, "Grid", {
    display: "grid",
    gridTemplateColumns: phone ? "1fr 1fr" : "repeat(4, 1fr)",
    gap: 12,
  });
  if (!grid) return;
  for (let i = 0; i < cards; i++) {
    const card = b.add(grid, "Card", {
      display: "flex",
      flexDirection: "column",
      gap: 6,
      padding: 10,
      borderRadius: 10,
      boxShadow: "inset 0 0 0 1px #e6e4df",
    });
    if (!card) return;
    b.add(card, "Image", {
      height: phone ? 64 : 96,
      borderRadius: 6,
      background: `linear-gradient(135deg, ${b.pick(PALETTE)}, ${b.pick(PALETTE)})`,
    });
    b.text(card, "Title", b.words(2, 3), { fontSize: 13, fontWeight: 600 });
    b.text(card, "Body", b.words(5, 9), { fontSize: 12, color: "#6b6862" });
    const meta = b.add(card, "Meta", { display: "flex", gap: 4 });
    if (meta) {
      b.text(meta, "Tag", b.words(1, 1), {
        padding: "2px 6px",
        borderRadius: 9999,
        background: "#f1f0ec",
        fontSize: 11,
      });
      b.text(meta, "Tag", b.words(1, 1), {
        padding: "2px 6px",
        borderRadius: 9999,
        background: "#f1f0ec",
        fontSize: 11,
      });
    }
  }
}

function list(
  b: PageBuilder,
  parent: NodeId,
  phone: boolean,
  rows: number,
): void {
  const section = b.add(parent, "List", {
    display: "flex",
    flexDirection: "column",
    padding: phone ? "8px 16px" : "16px 32px",
  });
  if (!section) return;
  for (let i = 0; i < rows; i++) {
    const row = b.add(section, "Row", {
      display: "flex",
      alignItems: "center",
      gap: 12,
      height: 48,
      borderBottom: "1px solid #e6e4df",
    });
    if (!row) return;
    b.add(row, "Avatar", {
      width: 28,
      height: 28,
      borderRadius: 9999,
      background: b.pick(PALETTE),
      flexShrink: 0,
    });
    b.text(row, "Name", b.words(2, 3), { fontSize: 13, flex: 1 });
    b.text(row, "Value", `${Math.floor(b.random() * 9000) + 100}`, {
      fontSize: 13,
      color: "#6b6862",
      fontVariantNumeric: "tabular-nums",
    });
  }
}

function screen(b: PageBuilder, id: NodeId, phone: boolean): void {
  header(b, id, phone);
  hero(b, id, phone);
  let flip = b.random() < 0.5;
  while (b.remaining > 12) {
    if (flip) cardGrid(b, id, phone, phone ? 4 : 8);
    else list(b, id, phone, phone ? 5 : 8);
    flip = !flip;
  }
  b.pad(id);
}

/** A board of thousands of small tiles in one desktop screen. */
function dense(b: PageBuilder, id: NodeId): void {
  const grid = b.add(id, "Tiles", {
    display: "grid",
    gridTemplateColumns: "repeat(48, 1fr)",
    gap: 2,
    padding: 8,
  });
  if (!grid) return;
  while (b.remaining >= 3) {
    const tile = b.add(grid, "Tile", {
      height: 22,
      borderRadius: 3,
      background: "#f1f0ec",
      display: "flex",
      alignItems: "center",
      gap: 2,
      padding: 2,
      fontSize: 8,
      overflow: "hidden",
    });
    if (!tile) break;
    b.add(tile, "Dot", {
      width: 6,
      height: 6,
      borderRadius: 9999,
      background: b.pick(PALETTE),
      flexShrink: 0,
    });
    b.text(tile, "Label", `${Math.floor(b.random() * 99)}`, {});
  }
  b.pad(id);
}

/** A desktop page tens of thousands of pixels tall. */
function long(b: PageBuilder, id: NodeId): void {
  header(b, id, false);
  while (b.remaining > 12) {
    hero(b, id, false);
    cardGrid(b, id, false, 8);
    list(b, id, false, 10);
  }
  b.pad(id);
}

const ARTBOARD_STYLE: Style = {
  display: "flex",
  flexDirection: "column",
  background: "#ffffff",
  color: "#1c1b19",
  fontFamily: FONT,
};

export function generatePage(options: GeneratePageOptions = {}): GeneratedPage {
  const total = Math.max(3, Math.floor(options.nodes ?? 100_000));
  const random = createRandom(options.seed ?? 1);
  const b = new PageBuilder(random);
  const denseBudget = Math.max(
    1,
    Math.floor(options.denseNodes ?? total * 0.1),
  );
  const longBudget = Math.max(1, Math.floor(options.longNodes ?? total * 0.06));
  const rest = Math.max(1, total - denseBudget - longBudget);
  const screens = Math.max(
    1,
    Math.min(rest, options.screens ?? Math.round(rest / 233)),
  );

  // Budgets for the ordinary screens, summing exactly to `rest`.
  const weights = Array.from({ length: screens }, () => 0.75 + random() * 0.5);
  const weightSum = weights.reduce((a, w) => a + w, 0);
  const budgets = weights.map((w) =>
    Math.max(1, Math.floor((w / weightSum) * rest)),
  );
  let diff = rest - budgets.reduce((a, n) => a + n, 0);
  for (
    let i = 0;
    diff !== 0 && budgets.length > 0;
    i = (i + 1) % budgets.length
  ) {
    const current = budgets[i] ?? 1;
    if (diff > 0) {
      budgets[i] = current + 1;
      diff--;
    } else if (current > 1) {
      budgets[i] = current - 1;
      diff++;
    }
  }

  const artboardIds: NodeId[] = [];
  const gap = 160;
  const rowWidth = 24_000;
  let x = 0;
  let y = 0;
  let rowHeight = 0;
  const place = (width: number, height: number): Rect => {
    if (x > 0 && x + width > rowWidth) {
      x = 0;
      y += rowHeight + gap * 2;
      rowHeight = 0;
    }
    const frame = { x, y, width, height };
    x += width + gap;
    rowHeight = Math.max(rowHeight, height);
    return frame;
  };

  const denseHeight = Math.max(800, Math.ceil(denseBudget / 3 / 48) * 24 + 40);
  const denseId = b.artboard(
    "Dense board",
    place(1440, denseHeight),
    denseBudget,
    ARTBOARD_STYLE,
  );
  dense(b, denseId);
  artboardIds.push(denseId);

  const longHeight = Math.max(2000, Math.ceil(longBudget / 100) * 1000);
  const longId = b.artboard(
    "Long page",
    place(1440, longHeight),
    longBudget,
    ARTBOARD_STYLE,
  );
  long(b, longId);
  artboardIds.push(longId);

  // Wrap to a new row after the two special artboards.
  x = rowWidth;
  for (const [i, budget] of budgets.entries()) {
    const phone = i % 4 !== 0;
    const size = phone
      ? { width: 390, height: 844 }
      : { width: 1440, height: 1024 };
    const name = `${b.words(1, 2)} / ${phone ? "Phone" : "Desktop"}`;
    const id = b.artboard(
      name,
      place(size.width, size.height),
      budget,
      ARTBOARD_STYLE,
    );
    screen(b, id, phone);
    artboardIds.push(id);
  }

  let maxX = 0;
  let maxY = 0;
  for (const node of b.nodes) {
    if (!node.frame) continue;
    maxX = Math.max(maxX, node.frame.x + node.frame.width);
    maxY = Math.max(maxY, node.frame.y + node.frame.height);
  }

  return {
    snapshot: {
      pageId: "bench",
      name: "Benchmark",
      artboards: artboardIds,
      nodes: b.nodes,
    },
    denseArtboardId: denseId,
    longArtboardId: longId,
    artboardIds,
    bounds: { x: 0, y: 0, width: maxX, height: maxY },
  };
}
