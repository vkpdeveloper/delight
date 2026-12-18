import type { Camera } from "./camera";
import { agentColor, type CanvasTheme } from "./theme";
import type {
  AgentColor,
  AgentPresence,
  AgentStatus,
  NodeId,
  Point,
  Rect,
  Size,
} from "./types";

const FIRST_WORDS = [
  "Teal",
  "Amber",
  "Rose",
  "Sky",
  "Moss",
  "Plum",
  "Coral",
  "Slate",
  "Cedar",
  "Maple",
  "Willow",
  "River",
  "Stone",
  "Sage",
  "Copper",
  "Linen",
];

const SECOND_WORDS = [
  "Heron",
  "Otter",
  "Finch",
  "Lynx",
  "Wren",
  "Fox",
  "Badger",
  "Kite",
  "Marten",
  "Ibis",
  "Lark",
  "Hare",
  "Robin",
  "Swift",
  "Crane",
  "Seal",
];

export function hashString(value: string): number {
  let h = 2166136261;
  for (let i = 0; i < value.length; i++) {
    h ^= value.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** A short, stable, two-word name for an agent, like "Teal Heron". */
export function generateAgentName(id: string): string {
  const h = hashString(id);
  const first = FIRST_WORDS[h % FIRST_WORDS.length] ?? "Teal";
  const second =
    SECOND_WORDS[Math.floor(h / FIRST_WORDS.length) % SECOND_WORDS.length] ??
    "Heron";
  return `${first} ${second}`;
}

/** The name shown on cursors and tags: at most two words. */
export function shortAgentName(name: string | undefined, id: string): string {
  const words = (name ?? "").trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return generateAgentName(id);
  return words.slice(0, 2).join(" ");
}

const KNOWN_CLIENTS: Record<string, string> = {
  codex: "Codex",
  "codex cli": "Codex",
  "codex-mcp-client": "Codex",
  claude: "Claude",
  "claude code": "Claude Code",
  "claude-code": "Claude Code",
  claudecode: "Claude Code",
  "t3 code": "T3 Code",
  t3: "T3 Code",
  cursor: "Cursor",
  vscode: "VS Code",
  "vs code": "VS Code",
  gemini: "Gemini",
  agent: "Agent",
};

/** The agent's client as plain text, such as "Codex" or "Claude". */
export function clientLabel(client: string | undefined): string | null {
  const raw = (client ?? "").trim();
  if (raw === "") return null;
  const known = KNOWN_CLIENTS[raw.toLowerCase()];
  if (known) return known;
  return raw.length > 16 ? `${raw.slice(0, 15)}…` : raw;
}

const STATUS_WORDS: Record<AgentStatus, string> = {
  reading: "Reading",
  writing: "Writing",
  checking: "Checking",
  done: "Done",
  idle: "Idle",
};

/**
 * Colors for a set of agents: an agent's own color when it has one,
 * otherwise a color picked from its id that no other agent is using, so two
 * agents on one file never share a color while there are fewer than six.
 */
export function assignAgentColors(
  agents: readonly Pick<AgentPresence, "id" | "color">[],
  previous?: ReadonlyMap<string, AgentColor>,
): Map<string, AgentColor> {
  const out = new Map<string, AgentColor>();
  const used = new Set<AgentColor>();
  for (const agent of agents) {
    if (agent.color) {
      out.set(agent.id, agent.color);
      used.add(agent.color);
    }
  }
  for (const agent of agents) {
    if (out.has(agent.id)) continue;
    const kept = previous?.get(agent.id);
    if (kept && !used.has(kept)) {
      out.set(agent.id, kept);
      used.add(kept);
    }
  }
  for (const agent of agents) {
    if (out.has(agent.id)) continue;
    const start = hashString(agent.id) % 6;
    let color = ((start % 6) + 1) as AgentColor;
    for (let i = 0; i < 6; i++) {
      const candidate = (((start + i) % 6) + 1) as AgentColor;
      if (!used.has(candidate)) {
        color = candidate;
        break;
      }
    }
    out.set(agent.id, color);
    used.add(color);
  }
  return out;
}

/** Where an agent's cursor points inside a node's box. */
export function cursorTargetFor(r: Rect): Point {
  return {
    x: r.x + Math.min(r.width * 0.5, 28),
    y: r.y + Math.min(r.height * 0.5, 18),
  };
}

/** Exponential smoothing that glides toward a target in about `tau` ms. */
export function smoothToward(
  current: Point,
  target: Point,
  dtMs: number,
  tau = 110,
): Point {
  const k = 1 - Math.exp(-Math.max(0, dtMs) / tau);
  return {
    x: current.x + (target.x - current.x) * k,
    y: current.y + (target.y - current.y) * k,
  };
}

export interface AgentLayerHost {
  camera(): Camera;
  viewport(): Size;
  theme(): CanvasTheme;
  reducedMotion(): boolean;
  /** Page rect of a node when it's mounted, or its artboard's frame. */
  locate(id: NodeId): Rect | null;
  artboardFrame(id: NodeId): Rect | null;
  onAgentClick(agentId: string): void;
}

interface AgentState {
  presence: AgentPresence;
  name: string;
  client: string | null;
  color: AgentColor;
  cursor: Point | null;
  cursorAlpha: number;
  hasTarget: boolean;
  /** Artboards written to, with the time of the latest write. */
  artboards: Map<NodeId, number>;
  /** Changes per artboard since the agent last started working. */
  changes: Map<NodeId, number>;
  doneAt: number | null;
  el: HTMLDivElement | null;
}

interface TagView {
  key: string;
  agentId: string;
  artboardId: NodeId;
  el: HTMLButtonElement;
  text: string;
  width: number;
  alpha: number;
  seen: number;
}

export interface WriteOutline {
  nodeId: NodeId;
  agentId: string;
  color: string;
  /** 0 to 1. */
  alpha: number;
  dashed: boolean;
}

const TAG_ACTIVE_MS = 1600;
const DONE_VISIBLE_MS = 3000;
const FADE_MS = 200;
const WRITE_IDLE_MS = 600;

/**
 * Agents on the canvas: a labelled cursor for each agent with a real
 * position, a tag on each artboard it is writing to, and the outlines of
 * its writes. Cursors and tags are plain DOM positioned once per frame with
 * transforms, so moving them never lays out the page.
 */
export class AgentLayer {
  private agents = new Map<string, AgentState>();
  private tags = new Map<string, TagView>();
  private writes = new Map<NodeId, { agentId: string; last: number }>();
  private colors = new Map<string, AgentColor>();
  private cursorsEl: HTMLElement | null = null;
  private tagsEl: HTMLElement | null = null;
  private lastNow = 0;

  constructor(private readonly host: AgentLayerHost) {}

  attach(cursors: HTMLElement, tags: HTMLElement): void {
    this.cursorsEl = cursors;
    this.tagsEl = tags;
    for (const state of this.agents.values()) this.ensureCursor(state);
  }

  detach(): void {
    for (const state of this.agents.values()) {
      state.el?.remove();
      state.el = null;
    }
    for (const tag of this.tags.values()) tag.el.remove();
    this.tags.clear();
    this.cursorsEl = null;
    this.tagsEl = null;
  }

  get size(): number {
    return this.agents.size;
  }

  list(): AgentPresence[] {
    return [...this.agents.values()].map((s) => s.presence);
  }

  colorOf(agentId: string): AgentColor {
    return this.agents.get(agentId)?.color ?? 1;
  }

  nameOf(agentId: string): string {
    return this.agents.get(agentId)?.name ?? generateAgentName(agentId);
  }

  /** Replace the whole set of agents. */
  setAll(presences: readonly AgentPresence[], now: number): void {
    const ids = new Set(presences.map((p) => p.id));
    for (const id of [...this.agents.keys()]) {
      if (!ids.has(id)) this.remove(id);
    }
    this.colors = assignAgentColors(presences, this.colors);
    for (const p of presences) this.upsert(p, now);
  }

  /** Add or update one agent. */
  update(presence: AgentPresence, now: number): void {
    if (!this.agents.has(presence.id)) {
      this.colors = assignAgentColors(
        [...this.list().filter((p) => p.id !== presence.id), presence],
        this.colors,
      );
    }
    this.upsert(presence, now);
  }

  remove(id: string): void {
    const state = this.agents.get(id);
    if (!state) return;
    state.el?.remove();
    this.agents.delete(id);
    this.colors.delete(id);
    for (const [key, tag] of this.tags) {
      if (tag.agentId === id) {
        tag.el.remove();
        this.tags.delete(key);
      }
    }
    for (const [nodeId, write] of this.writes) {
      if (write.agentId === id) this.writes.delete(nodeId);
    }
  }

  private upsert(presence: AgentPresence, now: number): void {
    let state = this.agents.get(presence.id);
    const color = presence.color ?? this.colors.get(presence.id) ?? 1;
    if (!state) {
      state = {
        presence,
        name: shortAgentName(presence.name, presence.id),
        client: clientLabel(presence.client),
        color,
        cursor: null,
        cursorAlpha: 0,
        hasTarget: false,
        artboards: new Map(),
        changes: new Map(),
        doneAt: null,
        el: null,
      };
      this.agents.set(presence.id, state);
    } else {
      const was = state.presence.status;
      if (
        (was === "done" || was === "idle") &&
        (presence.status === "reading" || presence.status === "writing")
      ) {
        state.changes.clear();
        state.artboards.clear();
      }
      state.presence = presence;
      state.name = shortAgentName(presence.name, presence.id);
      state.client = clientLabel(presence.client);
      state.color = color;
    }
    if (presence.status === "done") {
      if (state.doneAt === null) state.doneAt = now;
    } else {
      state.doneAt = null;
    }
    if (presence.artboardId && presence.status !== "idle") {
      state.artboards.set(presence.artboardId, now);
    }
    this.ensureCursor(state);
    this.renderCursorLabel(state);
  }

  /** Record that an agent changed these nodes in these artboards. */
  recordWrites(
    agentId: string,
    nodeIds: Iterable<NodeId>,
    artboardOf: (id: NodeId) => NodeId | undefined,
    now: number,
  ): void {
    const state = this.agents.get(agentId);
    for (const id of nodeIds) {
      this.writes.set(id, { agentId, last: now });
      const artboard = artboardOf(id);
      if (artboard && state) {
        state.artboards.set(artboard, now);
        state.changes.set(artboard, (state.changes.get(artboard) ?? 0) + 1);
      }
    }
  }

  forgetNode(id: NodeId): void {
    this.writes.delete(id);
  }

  /** Outlines to draw this frame, newest writes dashed. */
  outlines(now: number): WriteOutline[] {
    const theme = this.host.theme();
    const reduced = this.host.reducedMotion();
    const out: WriteOutline[] = [];
    for (const [nodeId, write] of this.writes) {
      const age = now - write.last;
      const end = WRITE_IDLE_MS + (reduced ? 0 : FADE_MS);
      if (age > end) {
        this.writes.delete(nodeId);
        continue;
      }
      const color = agentColor(theme, this.colorOf(write.agentId));
      if (age <= WRITE_IDLE_MS) {
        out.push({
          nodeId,
          agentId: write.agentId,
          color,
          alpha: 1,
          dashed: true,
        });
      } else {
        const t = (age - WRITE_IDLE_MS) / FADE_MS;
        // Ease-in fade, so the solid outline lingers a moment and then goes.
        out.push({
          nodeId,
          agentId: write.agentId,
          color,
          alpha: 1 - t * t,
          dashed: false,
        });
      }
    }
    return out;
  }

  /** Width taken by tags on an artboard's top edge, in screen pixels. */
  tagWidth(artboardId: NodeId): number {
    let width = 0;
    for (const tag of this.tags.values()) {
      if (tag.artboardId === artboardId && tag.alpha > 0)
        width += tag.width + 4;
    }
    return width;
  }

  /** True while something here still needs frames. */
  animating(now: number): boolean {
    if (this.writes.size > 0) return true;
    for (const state of this.agents.values()) {
      const s = state.presence.status;
      if (s === "reading" || s === "writing" || s === "checking") return true;
      if (
        state.doneAt !== null &&
        now - state.doneAt < DONE_VISIBLE_MS + FADE_MS
      ) {
        return true;
      }
      if (state.cursorAlpha > 0 && state.cursorAlpha < 1) return true;
    }
    for (const tag of this.tags.values())
      if (tag.alpha > 0 && tag.alpha < 1) return true;
    return false;
  }

  /** Move cursors and tags. Call once per frame. */
  frame(now: number): void {
    const dt = this.lastNow === 0 ? 16 : Math.min(64, now - this.lastNow);
    this.lastNow = now;
    const camera = this.host.camera();
    const viewport = this.host.viewport();
    const reduced = this.host.reducedMotion();
    const fadeStep = reduced ? 1 : dt / 150;

    for (const state of this.agents.values()) {
      const target = this.cursorTarget(state);
      state.hasTarget = target !== null;
      if (target) {
        if (state.cursor === null || reduced || state.cursorAlpha === 0) {
          state.cursor = { ...target };
        } else {
          state.cursor = smoothToward(state.cursor, target, dt);
        }
        state.cursorAlpha = Math.min(1, state.cursorAlpha + fadeStep);
      } else {
        state.cursorAlpha = Math.max(0, state.cursorAlpha - fadeStep);
      }
      const el = state.el;
      if (!el) continue;
      if (state.cursorAlpha <= 0 || !state.cursor) {
        if (el.style.opacity !== "0") el.style.opacity = "0";
        continue;
      }
      const sx = state.cursor.x * camera.zoom + camera.x;
      const sy = state.cursor.y * camera.zoom + camera.y;
      // Keep a cursor that's out of view at the edge, dimmed, so the person
      // can still see which way the agent is working.
      const cx = Math.min(Math.max(sx, 4), viewport.width - 24);
      const cy = Math.min(Math.max(sy, 4), viewport.height - 40);
      const outside = cx !== sx || cy !== sy;
      el.style.transform = `translate3d(${cx}px, ${cy}px, 0)`;
      el.style.opacity = String(state.cursorAlpha * (outside ? 0.55 : 1));
    }

    this.layoutTags(now, dt, camera);
  }

  private cursorTarget(state: AgentState): Point | null {
    const p = state.presence;
    if (p.status === "idle" || p.status === "done") return null;
    if (p.cursor) return p.cursor;
    if (p.nodeId) {
      const r = this.host.locate(p.nodeId);
      if (r) return cursorTargetFor(r);
    }
    return null;
  }

  private ensureCursor(state: AgentState): void {
    if (state.el || !this.cursorsEl) return;
    const el = document.createElement("div");
    el.className = "dl-agent-cursor";
    el.style.opacity = "0";
    el.innerHTML =
      '<svg width="16" height="18" viewBox="0 0 16 18" aria-hidden="true"><path d="M1.5 1.5 L14 9.2 L8.2 10.4 L5.3 16 Z" stroke-width="1.5" stroke-linejoin="round"/></svg><div class="dl-agent-label"><span class="dl-agent-client"></span><span class="dl-agent-name"></span></div>';
    this.cursorsEl.appendChild(el);
    state.el = el;
    this.renderCursorLabel(state);
  }

  private renderCursorLabel(state: AgentState): void {
    const el = state.el;
    if (!el) return;
    el.dataset.agentColor = String(state.color);
    const client = el.querySelector<HTMLElement>(".dl-agent-client");
    const name = el.querySelector<HTMLElement>(".dl-agent-name");
    if (client) {
      client.textContent = state.client ?? "";
      client.hidden = state.client === null;
    }
    if (name) name.textContent = state.name;
  }

  private tagText(state: AgentState, artboardId: NodeId): string {
    const status = state.presence.status;
    if (status === "done") {
      const n = state.changes.get(artboardId) ?? 0;
      return n > 0
        ? `${state.name} · Done, ${n} ${n === 1 ? "change" : "changes"}`
        : `${state.name} · Done`;
    }
    return `${state.name} · ${STATUS_WORDS[status]}`;
  }

  private tagTitle(state: AgentState): string {
    const p = state.presence;
    const parts = [
      state.client,
      p.model,
      p.reasoning ? `${p.reasoning} reasoning` : null,
    ].filter((v): v is string => Boolean(v));
    return parts.length > 0 ? `${state.name}, ${parts.join(", ")}` : state.name;
  }

  private layoutTags(now: number, dt: number, camera: Camera): void {
    const reduced = this.host.reducedMotion();
    const fadeStep = reduced ? 1 : dt / FADE_MS;
    const wanted = new Map<string, { state: AgentState; artboardId: NodeId }>();
    for (const state of this.agents.values()) {
      const status = state.presence.status;
      if (status === "idle") continue;
      if (status === "done") {
        if (state.doneAt === null || now - state.doneAt > DONE_VISIBLE_MS)
          continue;
      }
      for (const [artboardId, last] of state.artboards) {
        const current = state.presence.artboardId === artboardId;
        if (status !== "done" && !current && now - last > TAG_ACTIVE_MS)
          continue;
        wanted.set(`${state.presence.id}|${artboardId}`, { state, artboardId });
      }
    }

    for (const [key, { state, artboardId }] of wanted) {
      let tag = this.tags.get(key);
      if (!tag) {
        if (!this.tagsEl) continue;
        const el = document.createElement("button");
        el.type = "button";
        el.className = "dl-agent-tag";
        el.tabIndex = -1;
        const agentId = state.presence.id;
        el.addEventListener("pointerdown", (e) => e.stopPropagation());
        el.addEventListener("click", (e) => {
          e.stopPropagation();
          this.host.onAgentClick(agentId);
        });
        this.tagsEl.appendChild(el);
        tag = {
          key,
          agentId,
          artboardId,
          el,
          text: "",
          width: 0,
          alpha: 0,
          seen: now,
        };
        this.tags.set(key, tag);
      }
      tag.seen = now;
      const text = this.tagText(state, artboardId);
      const working =
        state.presence.status === "reading" ||
        state.presence.status === "writing" ||
        state.presence.status === "checking";
      if (text !== tag.text || tag.el.dataset.working !== String(working)) {
        tag.text = text;
        tag.el.innerHTML = "";
        const label = document.createElement("span");
        label.textContent = text;
        tag.el.appendChild(label);
        if (working) {
          const dots = document.createElement("span");
          dots.className = "dl-agent-dots";
          dots.setAttribute("aria-hidden", "true");
          dots.innerHTML = "<i></i><i></i><i></i>";
          tag.el.appendChild(dots);
        }
        tag.el.dataset.working = String(working);
        tag.el.dataset.agentColor = String(state.color);
        tag.el.title = this.tagTitle(state);
        tag.el.setAttribute("aria-label", `${text}. ${this.tagTitle(state)}`);
        tag.width = tag.el.offsetWidth;
      }
      tag.alpha = Math.min(1, tag.alpha + fadeStep);
    }

    // Fade out tags that are no longer wanted.
    for (const [key, tag] of this.tags) {
      if (wanted.has(key)) continue;
      tag.alpha = Math.max(0, tag.alpha - fadeStep);
      if (tag.alpha <= 0) {
        tag.el.remove();
        this.tags.delete(key);
      }
    }

    // Stack each artboard's tags right to left above its top-right corner.
    const offsets = new Map<NodeId, number>();
    for (const tag of this.tags.values()) {
      const frame = this.host.artboardFrame(tag.artboardId);
      if (!frame) {
        tag.el.style.opacity = "0";
        continue;
      }
      const screenWidth = frame.width * camera.zoom;
      const right = (frame.x + frame.width) * camera.zoom + camera.x;
      const top = frame.y * camera.zoom + camera.y;
      const used = offsets.get(tag.artboardId) ?? 0;
      offsets.set(tag.artboardId, used + tag.width + 4);
      const x = right - used - tag.width;
      const y = top - 24;
      const visible = screenWidth >= 72;
      tag.el.style.transform = `translate3d(${x}px, ${y}px, 0)`;
      tag.el.style.opacity = visible ? String(tag.alpha) : "0";
      tag.el.style.pointerEvents = visible && tag.alpha > 0.5 ? "auto" : "none";
    }
  }
}
