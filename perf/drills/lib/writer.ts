// One agent writing into one artboard, keeping a ledger of every write it
// sent: acknowledged, refused, or sent without an answer.

import { type Json, type Mcp, type ToolError, Unreachable } from "./mcp.ts";
import { hex, sleep } from "./util.ts";

export type Ack = {
  operationId: string;
  /** The exact `write` arguments that were acknowledged. */
  args: Json;
  result: Json;
  artboardId: string;
  /** Nodes the write inserted, with their text. */
  inserted: { id: string; content: string }[];
};

/** A write whose answer never came: it may or may not have committed. */
export type Unanswered = {
  operationId: string;
  args: Json;
  artboardId: string;
};

export type Outcome =
  | { kind: "acked"; ack: Ack }
  | { kind: "unanswered" }
  | { kind: "refused"; error: ToolError; args?: Json };

type Pending = {
  ops: Json[];
  label: string;
  inserted: { id: string; content: string }[];
  patched: { id: string; content: string }[];
  deleted: string[];
};

export class Writer {
  generation = 0;
  revision = 0;
  readonly acks: Ack[] = [];
  readonly unanswered: Unanswered[] = [];
  readonly refused: { operationId: string; args: Json; error: ToolError }[] =
    [];
  /** Writes refused as stale, then sent again with fresh revisions. */
  retries = 0;
  /** Waits after `rate_limited` or `queue_full`. */
  backoffs = 0;
  /** Nodes this writer inserted that still exist, with their text. */
  readonly live = new Map<string, string>();
  private seq = 0;
  private steps = 0;

  constructor(
    readonly mcp: Mcp,
    readonly projectId: string,
    readonly artboardId: string,
    readonly parentId: string,
    /** Letters and digits that make this writer's IDs unique. */
    readonly idTag: string,
    /** Bytes of random text per inserted node. */
    readonly textBytes = 24,
  ) {}

  /** Learns the project's generation and this artboard's revision. */
  async sync(): Promise<void> {
    const out = await this.mcp.must("read", {
      projectId: this.projectId,
      artboardId: this.artboardId,
      format: "outline",
      depth: 1,
    });
    this.generation = out.generation;
    this.revision = out.artboardRevision;
  }

  private nodeId(): string {
    this.seq += 1;
    return `n_${this.idTag}x${this.seq}`;
  }

  /** Inserts `count` text nodes under the parent in one write. */
  insert(count = 1): Promise<Outcome> {
    const inserted = Array.from({ length: count }, () => ({
      id: this.nodeId(),
      content: `drill ${hex(this.textBytes)}`,
    }));
    return this.send({
      ops: [
        {
          op: "insertNodes",
          parent: { artboardId: this.artboardId, nodeId: this.parentId },
          position: { kind: "end" },
          nodes: inserted.map((node) => ({
            id: node.id,
            kind: "text",
            name: "Drill text",
            props: { content: { kind: "string", value: node.content } },
          })),
        },
      ],
      label: count === 1 ? "Adding a line" : `Adding ${count} lines`,
      inserted,
      patched: [],
      deleted: [],
    });
  }

  /** Changes the text of one of this writer's nodes. */
  patch(): Promise<Outcome> {
    const ids = [...this.live.keys()];
    if (ids.length === 0) return this.insert();
    const id = ids[Math.floor(Math.random() * ids.length)];
    const content = `edited ${hex(this.textBytes)}`;
    return this.send({
      ops: [
        {
          op: "patchNode",
          nodeId: id,
          set: { content: { kind: "string", value: content } },
        },
      ],
      label: "Editing a line",
      inserted: [],
      patched: [{ id, content }],
      deleted: [],
    });
  }

  /** Deletes this writer's oldest node. */
  remove(): Promise<Outcome> {
    const first = this.live.keys().next();
    if (first.done) return this.insert();
    return this.send({
      ops: [{ op: "deleteNodes", nodeIds: [first.value] }],
      label: "Removing a line",
      inserted: [],
      patched: [],
      deleted: [first.value],
    });
  }

  /** Inserts, edits and deletes in a fixed rhythm. */
  mixed(): Promise<Outcome> {
    this.steps += 1;
    if (this.steps % 7 === 0) return this.remove();
    if (this.steps % 3 === 0) return this.patch();
    return this.insert(1 + (this.steps % 3));
  }

  private async send(pending: Pending): Promise<Outcome> {
    const operationId = `op_drill_${this.idTag}_${this.seq}_${hex(3)}`;
    for (let attempt = 0; attempt < 50; attempt++) {
      const args: Json = {
        projectId: this.projectId,
        operationId,
        expect: {
          generation: this.generation,
          artboards: { [this.artboardId]: this.revision },
        },
        ops: pending.ops,
        label: pending.label,
      };
      let answer: Awaited<ReturnType<Mcp["call"]>>;
      try {
        answer = await this.mcp.call("write", args);
      } catch (error) {
        if (error instanceof Unreachable) {
          this.unanswered.push({
            operationId,
            args,
            artboardId: this.artboardId,
          });
          return { kind: "unanswered" };
        }
        throw error;
      }
      if (answer.ok) {
        const result = answer.value;
        this.revision = result.artboards?.[this.artboardId] ?? this.revision;
        this.generation = result.generation ?? this.generation;
        for (const node of pending.inserted)
          this.live.set(node.id, node.content);
        for (const node of pending.patched)
          this.live.set(node.id, node.content);
        for (const id of pending.deleted) this.live.delete(id);
        const ack: Ack = {
          operationId,
          args,
          result,
          artboardId: this.artboardId,
          inserted: pending.inserted,
        };
        this.acks.push(ack);
        return { kind: "acked", ack };
      }
      const error = answer.error;
      if (
        error.code === "stale_revision" ||
        error.code === "stale_generation"
      ) {
        // Nothing was stored for this operation ID, so the batch goes again
        // under the same ID with the current revisions.
        const current = error.current ?? {};
        const revision = current.artboards?.[this.artboardId];
        const generation = current.generation;
        if (typeof revision === "number") this.revision = revision;
        if (typeof generation === "number") this.generation = generation;
        if (typeof revision !== "number" && typeof generation !== "number")
          await this.sync();
        this.retries += 1;
        continue;
      }
      if (error.code === "rate_limited" || error.code === "queue_full") {
        this.backoffs += 1;
        await sleep(Math.min(error.retryAfterMs ?? 200, 5000));
        continue;
      }
      this.refused.push({ operationId, args, error });
      return { kind: "refused", error, args };
    }
    const error = { code: "drill", message: "50 attempts without a commit" };
    this.refused.push({ operationId, args: null, error });
    return { kind: "refused", error };
  }
}

/** The three seeded Atom artboards and the frame each drill writes into. */
export const ATOM = {
  project: "prj_atom0000001",
  file: "atom.delight",
  artboards: [
    { id: "ab_profile0001", parent: "n_profilemain1" },
    { id: "ab_settings001", parent: "n_settingsmain" },
    { id: "ab_billing0001", parent: "n_billingmain1" },
  ],
};
