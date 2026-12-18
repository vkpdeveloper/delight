// The attribution view's logic, kept free of React so it can be tested on
// fixtures: merging changes and checkpoints into one feed, the words each
// row shows, filters, and which change made a node what it is now.

import type {
  Actor,
  ActorId,
  ArtboardId,
  Checkpoint,
  ClientKind,
  HistoryEntry,
  Node,
  NodeId,
} from "@delight/protocol";
import { agentBrandLabel, agentBrandOf } from "@/components/agent-logo";
import { actorModelName, actorToolLabel } from "@/features/presence";
import type { FeedItem, FeedQuery, NodeTouches } from "./types";

/** Changes and checkpoints in one list, newest first. */
export function feedItems(
  entries: readonly HistoryEntry[],
  checkpoints: readonly Checkpoint[],
): FeedItem[] {
  const items: FeedItem[] = [];
  const seen = new Set<string>();
  for (const entry of entries) {
    const key = `change:${entry.sequence}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({ kind: "change", key, at: entry.at, entry });
  }
  for (const checkpoint of checkpoints) {
    const key = `checkpoint:${checkpoint.id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    items.push({
      kind: "checkpoint",
      key,
      at: checkpoint.createdAt,
      checkpoint,
    });
  }
  return items.sort(compareNewestFirst);
}

function compareNewestFirst(a: FeedItem, b: FeedItem): number {
  const byTime = timeOf(b.at) - timeOf(a.at);
  if (byTime !== 0) return byTime;
  // Same instant: a change after the checkpoint it follows, then by sequence.
  if (a.kind === "change" && b.kind === "change") {
    return b.entry.sequence - a.entry.sequence;
  }
  if (a.kind !== b.kind) return a.kind === "change" ? -1 : 1;
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

function timeOf(at: string): number {
  const time = Date.parse(at);
  return Number.isNaN(time) ? 0 : time;
}

/** Merges a newer or older page into what is shown, newest first. */
export function mergeEntries(
  shown: readonly HistoryEntry[],
  page: readonly HistoryEntry[],
): HistoryEntry[] {
  const bySequence = new Map<number, HistoryEntry>();
  for (const entry of shown) bySequence.set(entry.sequence, entry);
  for (const entry of page) bySequence.set(entry.sequence, entry);
  return [...bySequence.values()].sort((a, b) => b.sequence - a.sequence);
}

/** The actor a feed item is about: who wrote it or saved the checkpoint. */
export function itemActor(item: FeedItem): Actor {
  return item.kind === "change" ? item.entry.actor : item.checkpoint.author;
}

/** Whether an actor passes the feed's agent and client filters. */
export function actorMatches(actor: Actor, query: FeedQuery): boolean {
  if (query.actorId !== undefined && actor.id !== query.actorId) return false;
  if (query.clientKind !== undefined) {
    return (
      actor.kind === "agent" && actor.agent?.clientKind === query.clientKind
    );
  }
  return true;
}

/** Whether a change or checkpoint passes every filter that is set. */
export function itemMatches(item: FeedItem, query: FeedQuery): boolean {
  if (!actorMatches(itemActor(item), query)) return false;
  if (query.artboardId === undefined) return true;
  return item.kind === "change"
    ? entryArtboards(item.entry).includes(query.artboardId)
    : item.checkpoint.changedArtboards.includes(query.artboardId);
}

/** Every artboard a change touched, in a stable order. */
export function entryArtboards(entry: HistoryEntry): ArtboardId[] {
  const ids = new Set<ArtboardId>([
    ...Object.keys(entry.artboards),
    ...entry.summary.artboardIds,
  ]);
  return [...ids].sort();
}

/**
 * The actors seen in the feed, one per actor ID, in the order they first
 * appear (newest first). Each actor ID maps to one client, model and
 * effort, so the newest copy is as good as any.
 */
export function actorsIn(items: readonly FeedItem[]): Actor[] {
  const actors = new Map<ActorId, Actor>();
  for (const item of items) {
    const actor = itemActor(item);
    if (!actors.has(actor.id)) actors.set(actor.id, actor);
  }
  return [...actors.values()];
}

/** The client kinds of the agents among `actors`, in a fixed order. */
export function clientKindsIn(actors: readonly Actor[]): ClientKind[] {
  const order: ClientKind[] = [
    "codex",
    "claudeCode",
    "claude",
    "cursor",
    "vscode",
    "gemini",
    "other",
  ];
  const present = new Set<ClientKind>();
  for (const actor of actors) {
    if (actor.kind === "agent" && actor.agent) {
      present.add(actor.agent.clientKind);
    }
  }
  return order.filter((kind) => present.has(kind));
}

/**
 * The line under an actor's badge: the agent's tool and model as a person
 * would say them, such as `Claude Code · Claude Opus 5.5`, or what kind of
 * actor it is otherwise. Client versions and reasoning effort stay out.
 */
export function actorLine(actor: Actor): string {
  if (actor.kind === "agent") {
    const tool = actorToolLabel(actor) ?? "Agent";
    const model = actorModelName(actor);
    return model === null ? tool : `${tool} · ${model}`;
  }
  return actor.kind === "system" ? "Delight" : "Person";
}

/** A client kind's name in the feed's filter, such as `GitHub Copilot`. */
export function clientFilterLabel(kind: ClientKind): string {
  return kind === "other"
    ? "Other agents"
    : agentBrandLabel(agentBrandOf(kind));
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/**
 * A one-line summary of what a change did, such as "Added 1 layer and
 * changed 2 on Billing".
 */
export function summarizeEntry(
  entry: HistoryEntry,
  artboardName: (id: ArtboardId) => string | undefined,
): string {
  const { created, updated, deleted, componentIds, variableIds } =
    entry.summary;
  const parts: string[] = [];
  if (created > 0) parts.push(`added ${plural(created, "layer", "layers")}`);
  if (updated > 0) {
    parts.push(
      parts.length > 0
        ? `changed ${updated}`
        : `changed ${plural(updated, "layer", "layers")}`,
    );
  }
  if (deleted > 0) {
    parts.push(
      parts.length > 0
        ? `removed ${deleted}`
        : `removed ${plural(deleted, "layer", "layers")}`,
    );
  }
  let what = joinWords(parts);
  if (what === "") {
    if (componentIds.length > 0) {
      what = `changed ${plural(componentIds.length, "component", "components")}`;
    } else if (variableIds.length > 0) {
      what = `changed ${plural(variableIds.length, "token", "tokens")}`;
    } else {
      what = "made a change";
    }
  }
  const names = entryArtboards(entry)
    .map((id) => artboardName(id))
    .filter((name): name is string => name !== undefined && name !== "");
  const where =
    names.length === 0
      ? ""
      : names.length === 1
        ? ` on ${names[0]}`
        : ` on ${names[0]} and ${plural(names.length - 1, "other", "others")}`;
  const sentence = `${what}${where}`;
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
}

function joinWords(parts: readonly string[]): string {
  if (parts.length <= 1) return parts[0] ?? "";
  return `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
}

/** A checkpoint's line: its name and how many artboards changed. */
export function summarizeCheckpoint(checkpoint: Checkpoint): string {
  const kind = checkpoint.automatic ? "Automatic checkpoint" : "Checkpoint";
  const changed = checkpoint.changedArtboards.length;
  const count =
    changed === 0
      ? ""
      : ` · ${plural(changed, "artboard", "artboards")} changed`;
  return `${kind} “${checkpoint.name}”${count}`;
}

/**
 * The change that last edited `node`: the write by `lastEditedBy` that
 * left the node's artboard at `lastEditedRevision`.
 */
export function lastChangeFor(
  node: Node,
  entries: readonly HistoryEntry[],
): HistoryEntry | undefined {
  if (node.lastEditedBy === undefined) return undefined;
  for (const entry of entries) {
    if (entry.actor.id !== node.lastEditedBy) continue;
    if (entry.artboards[node.artboardId] === node.lastEditedRevision) {
      return entry;
    }
  }
  return undefined;
}

/**
 * A node's changes, newest first: the change that last edited it and
 * every change this editor saw touch it live.
 */
export function nodeHistory(
  node: Node,
  entries: readonly HistoryEntry[],
  touches?: NodeTouches,
): HistoryEntry[] {
  const byOperation = new Map<string, HistoryEntry>();
  for (const entry of entries) byOperation.set(entry.operationId, entry);
  const found = new Map<number, HistoryEntry>();
  const last = lastChangeFor(node, entries);
  if (last) found.set(last.sequence, last);
  for (const operationId of touches?.operationsFor(node.id) ?? []) {
    const entry = byOperation.get(operationId);
    if (entry) found.set(entry.sequence, entry);
  }
  return [...found.values()].sort((a, b) => b.sequence - a.sequence);
}

/**
 * The nodes an actor touched, for the highlight: every loaded node it
 * edited last, and every node this editor saw one of its changes touch.
 */
export function touchedBy(
  actorId: ActorId,
  nodes: Iterable<Node>,
  entries: readonly HistoryEntry[],
  touches?: NodeTouches,
): { artboardId: ArtboardId; nodeId: NodeId }[] {
  const own = new Set<string>();
  for (const entry of entries) {
    if (entry.actor.id === actorId) own.add(entry.operationId);
  }
  const out: { artboardId: ArtboardId; nodeId: NodeId }[] = [];
  for (const node of nodes) {
    const last = node.lastEditedBy === actorId;
    const seen =
      !last &&
      own.size > 0 &&
      (touches?.operationsFor(node.id) ?? []).some((id) => own.has(id));
    if (last || seen)
      out.push({ artboardId: node.artboardId, nodeId: node.id });
  }
  return out;
}

/** Records which operations touched which nodes, as patches arrive. */
export class NodeTouchLog implements NodeTouches {
  private readonly byNode = new Map<NodeId, string[]>();

  constructor(private readonly maxPerNode = 50) {}

  record(operationId: string, nodeIds: Iterable<NodeId>): void {
    for (const nodeId of nodeIds) {
      const list = this.byNode.get(nodeId) ?? [];
      if (list[list.length - 1] === operationId) continue;
      list.push(operationId);
      if (list.length > this.maxPerNode) list.shift();
      this.byNode.set(nodeId, list);
    }
  }

  operationsFor(nodeId: NodeId): readonly string[] {
    return this.byNode.get(nodeId) ?? [];
  }
}
