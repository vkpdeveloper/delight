import type { CanvasStore } from "../store";
import type {
  AgentPresence,
  AgentStatus,
  CanvasNode,
  CanvasOp,
  NodeId,
  Point,
  Rect,
  StyleValue,
} from "../types";

/**
 * A stand-in for live agent presence until the sync service lands. It plays
 * a short script in which two agents (a Codex one and a Claude one) build
 * artboards side by side on the same page, so cursors, tags, arrivals and
 * glides can be seen and measured. Every write goes through the store as a
 * remote change, exactly as live sync will send it.
 */

export interface DemoAgent {
  id: string;
  name: string;
  client: string;
  model: string;
  reasoning: string;
}

export const DEMO_AGENTS: readonly DemoAgent[] = [
  {
    id: "demo-codex",
    name: "Teal Heron",
    client: "Codex",
    model: "Demo model",
    reasoning: "low",
  },
  {
    id: "demo-claude",
    name: "Amber Finch",
    client: "Claude",
    model: "Demo model",
    reasoning: "high",
  },
];

export interface FakeAgentsOptions {
  store: CanvasStore;
  /** Called with every agent's presence whenever one changes. */
  onPresence: (agents: AgentPresence[]) => void;
  /** Top-left of the area the agents build in. */
  origin?: Point;
  /** 2 plays twice as fast. */
  speed?: number;
  agents?: readonly DemoAgent[];
}

export interface FakeAgentsRun {
  /** Resolves when every agent is done. */
  done: Promise<void>;
  stop(): void;
}

export const DEMO_ARTBOARD_SIZE = { width: 960, height: 640 };
const GAP = 160;

/** Where the demo's artboards will appear, to point the camera at. */
export function fakeAgentsArea(
  origin: Point = { x: 0, y: 0 },
  count = 2,
): Rect {
  return {
    x: origin.x,
    y: origin.y - 40,
    width: count * DEMO_ARTBOARD_SIZE.width + (count - 1) * GAP,
    height: DEMO_ARTBOARD_SIZE.height + 80,
  };
}

type Style = Record<string, StyleValue>;

// Ids stay unique across runs, so a new run never reuses a deleted id.
let counter = 0;

class Stopped extends Error {}

const FONT = '"Geist", ui-sans-serif, system-ui, sans-serif';
const INK = "#1c1b19";
const MUTED = "#6b6862";
const COVERS = [
  "linear-gradient(135deg, #f97316, #db2777)",
  "linear-gradient(135deg, #0ea5e9, #6366f1)",
  "linear-gradient(135deg, #22c55e, #0d9488)",
  "linear-gradient(135deg, #eab308, #f97316)",
  "linear-gradient(135deg, #a855f7, #ec4899)",
  "linear-gradient(135deg, #64748b, #0f172a)",
];

interface Script {
  title: string;
  heading: string;
  action: string;
  chips: string[];
  cards: { title: string; meta: string }[];
}

const SCRIPTS: Script[] = [
  {
    title: "Playlists / Desktop",
    heading: "Your playlists",
    action: "New playlist",
    chips: ["All", "Recent", "Liked", "Shared"],
    cards: [
      { title: "Morning focus", meta: "24 tracks · 1 h 32 min" },
      { title: "Late night drive", meta: "18 tracks · 1 h 04 min" },
      { title: "Deep work", meta: "40 tracks · 2 h 51 min" },
      { title: "Weekend chores", meta: "31 tracks · 1 h 47 min" },
      { title: "Run club", meta: "22 tracks · 1 h 10 min" },
      { title: "Quiet reading", meta: "15 tracks · 58 min" },
    ],
  },
  {
    title: "Library / Desktop",
    heading: "Library",
    action: "Import",
    chips: ["Albums", "Artists", "Podcasts", "Downloads"],
    cards: [
      { title: "Field recordings", meta: "Album · 12 tracks" },
      { title: "City lights", meta: "Album · 9 tracks" },
      { title: "The long table", meta: "Podcast · 48 episodes" },
      { title: "Slow mornings", meta: "Album · 11 tracks" },
      { title: "North shore", meta: "Album · 8 tracks" },
      { title: "Design notes", meta: "Podcast · 112 episodes" },
    ],
  },
];

/**
 * Play the demo. Each agent builds one artboard, then Codex sends a card
 * across to Claude's artboard, Claude reorders its filters and adds a player
 * bar to Codex's artboard, and both finish.
 */
export function runFakeAgents(options: FakeAgentsOptions): FakeAgentsRun {
  const { store } = options;
  const speed = options.speed ?? 1;
  const origin = options.origin ?? { x: 0, y: 0 };
  const agents = (options.agents ?? DEMO_AGENTS).slice(0, SCRIPTS.length);
  let stopped = false;
  const timers = new Set<ReturnType<typeof setTimeout>>();
  const wakers = new Set<() => void>();
  const presence = new Map<string, AgentPresence>();

  const publish = () => options.onPresence([...presence.values()]);
  const setPresence = (id: string, patch: Partial<AgentPresence>) => {
    const current = presence.get(id);
    if (!current) return;
    presence.set(id, { ...current, ...patch });
    publish();
  };

  const wait = (ms: number) =>
    new Promise<void>((resolve, reject) => {
      if (stopped) {
        reject(new Stopped());
        return;
      }
      const wake = () => {
        clearTimeout(timer);
        timers.delete(timer);
        reject(new Stopped());
      };
      const timer = setTimeout(() => {
        timers.delete(timer);
        wakers.delete(wake);
        if (stopped) reject(new Stopped());
        else resolve();
      }, ms / speed);
      timers.add(timer);
      wakers.add(wake);
    });

  const nextId = (agentId: string): NodeId => {
    counter++;
    return `${agentId}-${counter.toString(36)}`;
  };

  const write = (agentId: string, ops: CanvasOp[], nodeId: NodeId | null) => {
    if (stopped || ops.length === 0) return;
    store.apply(ops, { kind: "remote", agentId });
    if (nodeId) setPresence(agentId, { nodeId });
  };

  const status = (
    agentId: string,
    s: AgentStatus,
    extra: Partial<AgentPresence> = {},
  ) => setPresence(agentId, { status: s, ...extra });

  for (const agent of agents) {
    presence.set(agent.id, {
      id: agent.id,
      name: agent.name,
      client: agent.client,
      model: agent.model,
      reasoning: agent.reasoning,
      status: "idle",
      artboardId: null,
      nodeId: null,
    });
  }
  publish();

  const built = new Map<string, Built>();

  const build = async (agent: DemoAgent, index: number) => {
    const script = SCRIPTS[index] ?? SCRIPTS[0];
    if (!script) return;
    const id = (name: string) => `${nextId(agent.id)}-${name}`;
    const existing = store.getArtboardIds()[0];
    status(agent.id, "reading", { artboardId: null, nodeId: existing ?? null });
    await wait(900 + index * 350);

    const frame: Rect = {
      x: origin.x + index * (DEMO_ARTBOARD_SIZE.width + GAP),
      y: origin.y,
      ...DEMO_ARTBOARD_SIZE,
    };
    const artboardId = id("artboard");
    status(agent.id, "writing", { artboardId, nodeId: artboardId });
    write(
      agent.id,
      [
        {
          op: "insert",
          node: {
            id: artboardId,
            kind: "artboard",
            name: script.title,
            parentId: null,
            frame,
            style: {
              display: "flex",
              flexDirection: "column",
              gap: 20,
              padding: 32,
              fontFamily: FONT,
              color: INK,
              background: "#ffffff",
            },
          },
        },
      ],
      artboardId,
    );
    await wait(450);

    // Header: title and a button.
    const header = id("header");
    const heading = id("heading");
    const action = id("action");
    write(
      agent.id,
      [
        box(header, artboardId, "Header", {
          display: "flex",
          alignItems: "center",
          justifyContent: "space-between",
          height: 40,
        }),
        text(heading, header, "Title", "Untitled", {
          fontSize: 24,
          fontWeight: 600,
          letterSpacing: "-0.01em",
        }),
      ],
      heading,
    );
    await wait(320);
    write(
      agent.id,
      [
        text(
          action,
          header,
          "New button",
          script.action,
          {
            padding: "8px 14px",
            borderRadius: 8,
            background: INK,
            color: "#ffffff",
            fontSize: 13,
            fontWeight: 500,
          },
          "button",
        ),
      ],
      action,
    );
    await wait(380);

    // Filter chips.
    const chips = id("chips");
    write(
      agent.id,
      [box(chips, artboardId, "Filters", { display: "flex", gap: 8 })],
      chips,
    );
    const chipIds: NodeId[] = [];
    for (const [i, label] of script.chips.entries()) {
      await wait(180);
      const chip = id(`chip${i}`);
      chipIds.push(chip);
      write(
        agent.id,
        [
          text(chip, chips, `Chip ${label}`, label, {
            padding: "6px 12px",
            borderRadius: 9999,
            background: i === 0 ? INK : "#f1f0ec",
            color: i === 0 ? "#ffffff" : INK,
            fontSize: 12,
            fontWeight: 500,
          }),
        ],
        chip,
      );
    }
    await wait(300);

    // Card grid, one card at a time.
    const grid = id("grid");
    write(
      agent.id,
      [
        box(grid, artboardId, "Grid", {
          display: "grid",
          gridTemplateColumns: "repeat(3, 1fr)",
          gap: 16,
          flex: 1,
          alignContent: "start",
        }),
      ],
      grid,
    );
    const cardIds: NodeId[] = [];
    const titleIds: NodeId[] = [];
    for (const [i, card] of script.cards.entries()) {
      await wait(420);
      const cardId = id(`card${i}`);
      const cover = id(`cover${i}`);
      const title = id(`title${i}`);
      const meta = id(`meta${i}`);
      cardIds.push(cardId);
      titleIds.push(title);
      write(
        agent.id,
        [
          box(cardId, grid, `Card ${i + 1}`, {
            display: "flex",
            flexDirection: "column",
            gap: 8,
            padding: 10,
            borderRadius: 12,
            background: "#ffffff",
            boxShadow: "inset 0 0 0 1px #e6e4df",
          }),
          box(cover, cardId, "Cover", {
            height: 92,
            borderRadius: 8,
            background: COVERS[(i + index * 2) % COVERS.length] ?? "#e6e4df",
          }),
          text(title, cardId, "Title", "Placeholder title", {
            fontSize: 14,
            fontWeight: 600,
          }),
          text(meta, cardId, "Meta", card.meta, { fontSize: 12, color: MUTED }),
        ],
        cardId,
      );
    }
    await wait(500);

    // Real copy replaces the placeholders.
    status(agent.id, "writing");
    write(
      agent.id,
      [{ op: "update", id: heading, patch: { text: script.heading } }],
      heading,
    );
    for (const [i, title] of titleIds.entries()) {
      await wait(110);
      const label = script.cards[i]?.title ?? "Untitled";
      write(
        agent.id,
        [{ op: "update", id: title, patch: { text: label } }],
        title,
      );
    }
    built.set(agent.id, { artboardId, grid, chips, chipIds, cardIds, frame });
  };

  const finish = async (agent: DemoAgent) => {
    status(agent.id, "checking");
    await wait(900);
    status(agent.id, "done", { nodeId: null });
    await wait(3400);
    status(agent.id, "idle", { artboardId: null, nodeId: null });
  };

  const choreography = async () => {
    await Promise.all(agents.map((agent, i) => build(agent, i)));
    const [first, second] = agents;
    const a = first ? built.get(first.id) : undefined;
    const b = second ? built.get(second.id) : undefined;
    if (first && second && a && b) {
      await wait(600);
      // Codex sends its last card across to Claude's grid.
      const card = a.cardIds[a.cardIds.length - 1];
      if (card) {
        status(first.id, "writing", { artboardId: b.artboardId, nodeId: card });
        write(
          first.id,
          [{ op: "move", id: card, parentId: b.grid, index: 0 }],
          card,
        );
      }
      await wait(900);
      // Claude reorders its filters: the last chip moves to the front.
      const lastChip = b.chipIds[b.chipIds.length - 1];
      if (lastChip) {
        status(second.id, "writing", {
          artboardId: b.artboardId,
          nodeId: lastChip,
        });
        write(
          second.id,
          [{ op: "move", id: lastChip, parentId: b.chips, index: 0 }],
          lastChip,
        );
      }
      await wait(700);
      // Claude adds a player bar to Codex's artboard.
      status(second.id, "writing", { artboardId: a.artboardId });
      const bar = nextId(second.id);
      const now = nextId(second.id);
      write(
        second.id,
        [
          box(bar, a.artboardId, "Player bar", {
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            height: 56,
            padding: "0 16px",
            borderRadius: 12,
            background: "#f1f0ec",
          }),
          text(now, bar, "Now playing", "Now playing · Morning focus", {
            fontSize: 13,
            fontWeight: 500,
          }),
        ],
        bar,
      );
      await wait(800);
      // Codex nudges its artboard down to make room.
      status(first.id, "writing", {
        artboardId: a.artboardId,
        nodeId: a.artboardId,
      });
      write(
        first.id,
        [
          {
            op: "update",
            id: a.artboardId,
            patch: { frame: { ...a.frame, y: a.frame.y + 48 } },
          },
        ],
        a.artboardId,
      );
      await wait(600);
    }
    await Promise.all(agents.map((agent) => finish(agent)));
  };

  const done = choreography().catch((error: unknown) => {
    if (!(error instanceof Stopped)) throw error;
  });

  return {
    done,
    stop() {
      if (stopped) return;
      stopped = true;
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
      for (const wake of [...wakers]) wake();
      wakers.clear();
      for (const id of presence.keys()) {
        setPresence(id, { status: "idle", nodeId: null, artboardId: null });
      }
    },
  };
}

interface Built {
  artboardId: NodeId;
  grid: NodeId;
  chips: NodeId;
  chipIds: NodeId[];
  cardIds: NodeId[];
  frame: Rect;
}

type InsertNode = Extract<CanvasOp, { op: "insert" }>["node"];

function box(
  id: NodeId,
  parentId: NodeId,
  name: string,
  style: Style,
): CanvasOp {
  const node: InsertNode = {
    id,
    kind: "element",
    name,
    parentId,
    tag: "div",
    style,
  };
  return { op: "insert", node };
}

function text(
  id: NodeId,
  parentId: NodeId,
  name: string,
  content: string,
  style: Style,
  tag: CanvasNode["tag"] = "div",
): CanvasOp {
  const node: InsertNode = {
    id,
    kind: "text",
    name,
    parentId,
    tag,
    text: content,
    style,
  };
  return { op: "insert", node };
}
