// Test fixtures: a small project that applies ops like the runtime does
// and emits the patches the editor would receive, and a host over it.

import type {
  Actor,
  Artboard,
  ArtboardId,
  Change,
  Node,
  NodeId,
  Op,
  Page,
  Patch,
  PropValue,
  ProtocolError,
  WriteResult,
} from "@delight/protocol";
import { compareOrder } from "@/features/preview/tree";
import { UndoController, type UndoOptions } from "./controller";
import type { UndoHost, UndoWorld, WriteHandle } from "./types";

export const maya: Actor = {
  id: "act_personmaya01",
  kind: "person",
  displayName: "Maya",
  color: "#5452d1",
};

export const amber: Actor = {
  id: "act_amberfalcon01",
  kind: "agent",
  displayName: "Amber Falcon",
  color: "#e5484d",
  agent: {
    sessionId: "ses_amberfalcon01",
    client: { name: "codex-mcp-client", version: "0.9.0" },
    clientKind: "codex",
    model: "gpt-6.3-astra",
    reasoningEffort: "high",
  },
};

export function color(value: string): PropValue {
  return { kind: "color", value };
}

export function size(value: number): PropValue {
  return { kind: "number", value, unit: "px" };
}

function page(id: string, name: string, order: string): Page {
  return { id, name, order };
}

function artboard(
  id: string,
  pageId: string,
  name: string,
  order: string,
): Artboard {
  return {
    id,
    pageId,
    name,
    order,
    x: 0,
    y: 0,
    width: 1440,
    height: 900,
    revision: 1,
    modes: {},
    locked: false,
  };
}

function node(
  id: string,
  artboardId: string,
  name: string,
  order: string,
  extra: Partial<Node> = {},
): Node {
  return {
    id,
    artboardId,
    order,
    kind: "frame",
    name,
    visible: true,
    locked: false,
    props: {},
    lastEditedRevision: 0,
    ...extra,
  };
}

/** A string that sorts between `a` and `b`, either may be absent. */
function keyBetween(a: string | undefined, b: string | undefined): string {
  if (a === undefined && b === undefined) return "m";
  if (a === undefined) {
    const last = (b as string).charCodeAt((b as string).length - 1);
    return `${(b as string).slice(0, -1)}${String.fromCharCode(last - 1)}m`;
  }
  return `${a}m`;
}

class Refused extends Error {
  constructor(readonly error: ProtocolError) {
    super(error.message);
  }
}

function refuse(code: ProtocolError["code"], message: string): never {
  throw new Refused({ code, message });
}

/**
 * The project: pages Home and Archive; artboard Desktop on Home with a
 * root Page frame holding Card (fill #111111, with a hidden Title inside)
 * and Sidebar; artboard Old on Archive with a Note.
 */
export class FakeProject {
  world: UndoWorld;
  private seq = 0;
  private ops = 0;

  constructor() {
    const pages = [
      page("pg_home", "Home", "b"),
      page("pg_archive", "Archive", "d"),
    ];
    const artboards = new Map<ArtboardId, Artboard>([
      ["ab_desktop", artboard("ab_desktop", "pg_home", "Desktop", "b")],
      ["ab_old", artboard("ab_old", "pg_archive", "Old", "b")],
    ]);
    const desktop = new Map<NodeId, Node>([
      ["n_page", node("n_page", "ab_desktop", "Page", "b")],
      [
        "n_card",
        node("n_card", "ab_desktop", "Card", "b", {
          parentId: "n_page",
          props: { fill: color("#111111") },
        }),
      ],
      [
        "n_title",
        node("n_title", "ab_desktop", "Title", "b", {
          parentId: "n_card",
          kind: "text",
          visible: false,
          props: { content: { kind: "string", value: "Billing" } },
        }),
      ],
      [
        "n_sidebar",
        node("n_sidebar", "ab_desktop", "Sidebar", "d", { parentId: "n_page" }),
      ],
    ]);
    const old = new Map<NodeId, Node>([
      ["n_note", node("n_note", "ab_old", "Note", "b")],
    ]);
    this.world = {
      pages,
      artboards,
      nodes: new Map([
        ["ab_desktop", desktop],
        ["ab_old", old],
      ]),
    };
  }

  node(id: NodeId): Node | undefined {
    for (const nodes of this.world.nodes.values()) {
      const found = nodes.get(id);
      if (found) return found;
    }
    return undefined;
  }

  nextOperationId(): string {
    this.ops += 1;
    return `op_test${String(this.ops).padStart(8, "0")}`;
  }

  /** Applies a batch atomically as `actor`; throws `Refused` like the runtime. */
  apply(ops: readonly Op[], actor: Actor, operationId: string): Patch {
    const draft = new Draft(this.world, actor);
    for (const op of ops) draft.apply(op);
    this.world = draft.finish();
    this.seq += 1;
    return {
      subscriptionId: "sub_test00000001",
      seq: this.seq,
      generation: 0,
      revision: this.seq,
      operationId,
      actorId: actor.id,
      changes: draft.changes,
    };
  }
}

/** One batch being applied: copies what it changes. */
class Draft {
  pages: Page[];
  artboards: Map<ArtboardId, Artboard>;
  nodes: Map<ArtboardId, Map<NodeId, Node>>;
  changes: Change[] = [];

  constructor(
    world: UndoWorld,
    private actor: Actor,
  ) {
    this.pages = [...world.pages];
    this.artboards = new Map(world.artboards);
    this.nodes = new Map(
      [...world.nodes].map(([id, nodes]) => [id, new Map(nodes)]),
    );
  }

  finish(): UndoWorld {
    return { pages: this.pages, artboards: this.artboards, nodes: this.nodes };
  }

  private find(id: NodeId): Node {
    for (const nodes of this.nodes.values()) {
      const found = nodes.get(id);
      if (found) return found;
    }
    return refuse("not_found", `No layer ${id}.`);
  }

  private openArtboard(id: ArtboardId): Map<NodeId, Node> {
    const artboard = this.artboards.get(id);
    if (!artboard) refuse("not_found", `No artboard ${id}.`);
    if (artboard.locked) refuse("locked", `${artboard.name} is locked.`);
    const nodes = this.nodes.get(id);
    if (!nodes) refuse("not_found", `No layers for ${id}.`);
    return nodes;
  }

  private putNode(next: Node): void {
    const nodes = this.openArtboard(next.artboardId);
    const stamped = { ...next, lastEditedBy: this.actor.id };
    nodes.set(next.id, stamped);
    this.changes.push({ type: "nodeUpserted", node: stamped });
  }

  private siblings(artboardId: ArtboardId, parentId?: NodeId): Node[] {
    return [...(this.nodes.get(artboardId)?.values() ?? [])]
      .filter((item) => item.parentId === parentId)
      .sort((a, b) => compareOrder(a.order, b.order));
  }

  private orderAt<T extends { id: string; order: string }>(
    list: T[],
    position: Extract<Op, { op: "moveNodes" }>["position"],
    except: Set<string>,
  ): string {
    const others = list.filter((item) => !except.has(item.id));
    let index = others.length;
    if (position.kind === "start") index = 0;
    if (position.kind === "index")
      index = Math.min(position.index, others.length);
    return keyBetween(others[index - 1]?.order, others[index]?.order);
  }

  private subtree(root: Node): Node[] {
    const out = [root];
    for (const child of this.nodes.get(root.artboardId)?.values() ?? []) {
      if (child.parentId === root.id) out.push(...this.subtree(child));
    }
    return out;
  }

  apply(op: Op): void {
    switch (op.op) {
      case "patchNode": {
        const current = this.find(op.nodeId);
        const lockOnly =
          op.name === undefined &&
          op.visible === undefined &&
          Object.keys(op.set).length === 0 &&
          op.unset.length === 0;
        if (current.locked && !lockOnly) {
          refuse("locked", `${current.name} is locked.`);
        }
        const props = Object.fromEntries(
          Object.entries({ ...current.props, ...op.set }).filter(
            ([key]) => !op.unset.includes(key),
          ),
        );
        this.putNode({
          ...current,
          name: op.name ?? current.name,
          visible: op.visible ?? current.visible,
          locked: op.locked ?? current.locked,
          props,
        });
        break;
      }
      case "moveNodes": {
        const moving = new Set(op.nodeIds);
        const order = this.orderAt(
          this.siblings(op.parent.artboardId, op.parent.nodeId),
          op.position,
          moving,
        );
        for (const id of op.nodeIds) {
          const current = this.find(id);
          if (current.locked) refuse("locked", `${current.name} is locked.`);
          if (current.artboardId !== op.parent.artboardId) {
            this.openArtboard(current.artboardId).delete(id);
          }
          this.putNode({
            ...current,
            artboardId: op.parent.artboardId,
            parentId: op.parent.nodeId,
            order,
          });
        }
        break;
      }
      case "insertNodes": {
        let order = this.orderAt(
          this.siblings(op.parent.artboardId, op.parent.nodeId),
          op.position,
          new Set(),
        );
        const childOrder = new Map<string, string>();
        for (const item of op.nodes) {
          const id = item.id ?? `n_new${this.changes.length}`;
          if (this.nodes.get(op.parent.artboardId)?.has(id)) {
            refuse("invalid_op", `${id} is taken.`);
          }
          const parentId = item.parentId ?? op.parent.nodeId;
          const isRoot = item.parentId === undefined;
          const key = isRoot
            ? order
            : keyBetween(childOrder.get(parentId ?? ""), undefined);
          if (isRoot) order = keyBetween(order, undefined);
          else childOrder.set(parentId ?? "", key);
          this.putNode({
            id,
            artboardId: op.parent.artboardId,
            parentId,
            order: key,
            kind: item.kind,
            name: item.name,
            visible: true,
            locked: false,
            props: item.props,
            instance: item.instance,
            slot: item.slot,
            lastEditedRevision: 0,
          });
        }
        break;
      }
      case "deleteNodes": {
        for (const id of op.nodeIds) {
          const root = this.find(id);
          const nodes = this.openArtboard(root.artboardId);
          const doomed = this.subtree(root);
          if (doomed.some((item) => item.locked)) {
            refuse("locked", `Something inside ${root.name} is locked.`);
          }
          for (const item of doomed) {
            nodes.delete(item.id);
            this.changes.push({ type: "nodeRemoved", id: item.id });
          }
        }
        break;
      }
      case "createPage": {
        const order = this.orderAt(
          [...this.pages].sort((a, b) => compareOrder(a.order, b.order)),
          op.position,
          new Set(),
        );
        const created = { id: op.id ?? "pg_new", name: op.name, order };
        this.pages.push(created);
        this.changes.push({ type: "pageUpserted", page: created });
        break;
      }
      case "renamePage": {
        this.pages = this.pages.map((item) =>
          item.id === op.pageId ? { ...item, name: op.name } : item,
        );
        const renamed = this.pages.find((item) => item.id === op.pageId);
        if (renamed) this.changes.push({ type: "pageUpserted", page: renamed });
        break;
      }
      case "deletePage": {
        this.pages = this.pages.filter((item) => item.id !== op.pageId);
        for (const board of [...this.artboards.values()]) {
          if (board.pageId !== op.pageId) continue;
          if (board.locked) refuse("locked", `${board.name} is locked.`);
          this.artboards.delete(board.id);
          this.nodes.delete(board.id);
          this.changes.push({ type: "artboardRemoved", id: board.id });
        }
        this.changes.push({ type: "pageRemoved", id: op.pageId });
        break;
      }
      case "createArtboard": {
        const order = keyBetween(
          [...this.artboards.values()]
            .filter((item) => item.pageId === op.pageId)
            .map((item) => item.order)
            .sort()
            .at(-1),
          undefined,
        );
        const created: Artboard = {
          id: op.id ?? "ab_new",
          pageId: op.pageId,
          name: op.name,
          order,
          x: op.x,
          y: op.y,
          width: op.width,
          height: op.height,
          revision: 1,
          modes: op.modes,
          locked: false,
          lastEditedBy: this.actor.id,
        };
        this.artboards.set(created.id, created);
        this.nodes.set(created.id, new Map());
        this.changes.push({ type: "artboardUpserted", artboard: created });
        break;
      }
      case "moveArtboard": {
        const current = this.artboards.get(op.artboardId);
        if (!current) refuse("not_found", `No artboard ${op.artboardId}.`);
        const order = this.orderAt(
          [...this.artboards.values()]
            .filter((item) => item.pageId === op.pageId)
            .sort((a, b) => compareOrder(a.order, b.order)),
          op.position,
          new Set([op.artboardId]),
        );
        const moved = { ...current, pageId: op.pageId, order };
        this.artboards.set(moved.id, moved);
        this.changes.push({ type: "artboardUpserted", artboard: moved });
        break;
      }
      case "updateArtboard": {
        const current = this.artboards.get(op.artboardId);
        if (!current) refuse("not_found", `No artboard ${op.artboardId}.`);
        const lockOnly = Object.keys(op).every((key) =>
          ["op", "artboardId", "locked"].includes(key),
        );
        if (current.locked && !lockOnly) {
          refuse("locked", `${current.name} is locked.`);
        }
        const { op: _op, artboardId: _id, ...fields } = op;
        const updated: Artboard = {
          ...current,
          ...Object.fromEntries(
            Object.entries(fields).filter(([, value]) => value !== undefined),
          ),
          lastEditedBy: this.actor.id,
        };
        this.artboards.set(updated.id, updated);
        this.changes.push({ type: "artboardUpserted", artboard: updated });
        break;
      }
      default:
        refuse("invalid_op", `The test project doesn't do ${op.op}.`);
    }
  }
}

function accepted(operationId: string): WriteResult {
  return {
    projectId: "prj_test0001",
    operationId,
    actorId: maya.id,
    generation: 0,
    documentRevision: 0,
    libraryRevision: 0,
    artboards: {},
    created: [],
    checks: { status: "passed" },
    replayed: false,
    link: "",
  } as unknown as WriteResult;
}

/** Maya's editor over the fake project, and an agent writing beside her. */
export class World {
  readonly project = new FakeProject();
  readonly controller: UndoController;
  /** Every batch Maya's editor sent, undo writes included. */
  readonly sent: { ops: Op[]; label: string }[] = [];
  now = 1_000_000;

  constructor(options: UndoOptions = {}) {
    const host: UndoHost = {
      me: maya,
      world: () => this.project.world,
      write: (ops, label) => this.send(ops, label),
      actor: (id) => [maya, amber].find((actor) => actor.id === id),
      now: () => this.now,
    };
    this.controller = new UndoController(host, { patchWaitMs: 0, ...options });
  }

  private send(ops: readonly Op[], label: string): WriteHandle {
    this.sent.push({ ops: [...ops], label });
    const operationId = this.project.nextOperationId();
    try {
      const patch = this.project.apply(ops, maya, operationId);
      // The patch reaches the editor before the write's answer.
      queueMicrotask(() => this.controller.observePatch(patch));
      return {
        operationId,
        done: new Promise((resolve) =>
          setTimeout(() =>
            resolve({
              status: "accepted",
              result: accepted(operationId),
            }),
          ),
        ),
      };
    } catch (error) {
      if (!(error instanceof Refused)) throw error;
      return {
        operationId,
        done: Promise.resolve({ status: "failed", error: error.error }),
      };
    }
  }

  /** Maya edits; resolves once the write is answered. */
  async edit(ops: Op[], label: string, gesture?: string): Promise<void> {
    const handle = this.controller.write(ops, label, { gesture });
    await handle.done;
    await flush();
  }

  /** The agent edits, and the patch reaches Maya's editor. */
  agent(ops: Op[]): void {
    const patch = this.project.apply(
      ops,
      amber,
      this.project.nextOperationId(),
    );
    this.controller.observePatch(patch);
  }

  node(id: NodeId): Node {
    const found = this.project.node(id);
    if (!found) throw new Error(`no layer ${id}`);
    return found;
  }
}

/** Lets queued patches and answers arrive. */
export async function flush(): Promise<void> {
  for (let round = 0; round < 3; round += 1) {
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

export function patchNode(
  nodeId: NodeId,
  fields: {
    name?: string;
    visible?: boolean;
    locked?: boolean;
    set?: Record<string, PropValue>;
    unset?: string[];
  },
): Op {
  return {
    op: "patchNode",
    nodeId,
    name: fields.name,
    visible: fields.visible,
    locked: fields.locked,
    set: fields.set ?? {},
    unset: fields.unset ?? [],
  };
}
