import { describe, expect, test } from "vitest";
import {
  BILLING,
  CHECKPOINT,
  claudeAgent,
  codexAgent,
  ENTRIES,
  entry,
  node,
  PROFILE,
  person,
} from "./fixtures";
import {
  actorLine,
  actorMatches,
  actorsIn,
  clientKindsIn,
  feedItems,
  itemMatches,
  lastChangeFor,
  mergeEntries,
  NodeTouchLog,
  nodeHistory,
  summarizeCheckpoint,
  summarizeEntry,
  touchedBy,
} from "./model";

const names = (id: string) =>
  ({ [BILLING]: "Billing", [PROFILE]: "Profile" })[id];

describe("feed", () => {
  test("puts changes and checkpoints in one list, newest first", () => {
    const items = feedItems(ENTRIES, [CHECKPOINT]);
    expect(items.map((item) => item.key)).toEqual([
      "change:4",
      "change:3",
      "change:2",
      "change:1",
      "checkpoint:cp_beforebilling01",
    ]);
  });

  test("merges pages without repeating a change", () => {
    const merged = mergeEntries(ENTRIES.slice(0, 2), ENTRIES.slice(1));
    expect(merged.map((item) => item.sequence)).toEqual([4, 3, 2, 1]);
  });

  test("filters by agent and by client kind", () => {
    const items = feedItems(ENTRIES, [CHECKPOINT]);
    const codex = items.filter((item) =>
      itemMatches(item, { clientKind: "codex" }),
    );
    expect(codex.every((item) => item.kind === "change")).toBe(true);
    expect(codex.map((item) => item.key)).toEqual(["change:3", "change:1"]);
    const claude = items.filter((item) =>
      itemMatches(item, { actorId: claudeAgent.id }),
    );
    expect(claude.map((item) => item.key)).toEqual(["change:4", "change:2"]);
    expect(actorMatches(person, { clientKind: "codex" })).toBe(false);
    expect(
      items.filter((item) => itemMatches(item, { artboardId: PROFILE })),
    ).toEqual([]);
  });

  test("lists each actor once and the client kinds in a fixed order", () => {
    const actors = actorsIn(feedItems(ENTRIES, [CHECKPOINT]));
    expect(actors.map((actor) => actor.id)).toEqual([
      claudeAgent.id,
      codexAgent.id,
      person.id,
    ]);
    expect(clientKindsIn(actors)).toEqual(["codex", "claudeCode"]);
  });
});

describe("words", () => {
  test("names an agent's tool and model as a person would, never its effort", () => {
    expect(actorLine(codexAgent)).toBe("Codex · GPT-6.3 Astra");
    expect(actorLine(claudeAgent)).toBe("Claude Code · Claude Sonnet 4.5");
    expect(actorLine(person)).toBe("Person");
  });

  test("leaves the model out when an agent didn't report one", () => {
    const agent = codexAgent.agent;
    if (agent === undefined) throw new Error("fixture agent missing");
    expect(
      actorLine({ ...codexAgent, agent: { ...agent, model: "unknown" } }),
    ).toBe("Codex");
  });

  test("sums up what a change did and where", () => {
    expect(summarizeEntry(entry(9, codexAgent, { created: 1 }), names)).toBe(
      "Added 1 layer and changed 1 on Billing",
    );
    expect(
      summarizeEntry(entry(9, codexAgent, { updated: 0, deleted: 2 }), names),
    ).toBe("Removed 2 layers on Billing");
    expect(summarizeCheckpoint(CHECKPOINT)).toBe(
      "Checkpoint “Before billing work” · 1 artboard changed",
    );
  });
});

describe("nodes", () => {
  test("finds the change that last edited a node", () => {
    const button = node("n_savebutton01", claudeAgent.id, 4);
    expect(lastChangeFor(button, ENTRIES)?.sequence).toBe(4);
    const stale = node("n_savebutton01", codexAgent.id, 4);
    expect(lastChangeFor(stale, ENTRIES)).toBeUndefined();
    expect(lastChangeFor(node("n_x0000000001", undefined, 0), ENTRIES)).toBe(
      undefined,
    );
  });

  test("adds the changes seen touching a node live", () => {
    const touches = new NodeTouchLog();
    touches.record("op_fixture0002", ["n_savebutton01"]);
    touches.record("op_fixture0002", ["n_savebutton01"]);
    touches.record("op_fixture0004", ["n_savebutton01"]);
    const button = node("n_savebutton01", claudeAgent.id, 4);
    expect(
      nodeHistory(button, ENTRIES, touches).map((item) => item.sequence),
    ).toEqual([4, 2]);
    expect(touches.operationsFor("n_savebutton01")).toEqual([
      "op_fixture0002",
      "op_fixture0004",
    ]);
  });

  test("lists what one agent touched for the outline", () => {
    const touches = new NodeTouchLog();
    touches.record("op_fixture0001", ["n_upgrade0001"]);
    const nodes = [
      node("n_upgrade0001", claudeAgent.id, 4),
      node("n_codexlast01", codexAgent.id, 3),
      node("n_untouched01", undefined, 0),
    ];
    expect(touchedBy(codexAgent.id, nodes, ENTRIES, touches)).toEqual([
      { artboardId: BILLING, nodeId: "n_upgrade0001" },
      { artboardId: BILLING, nodeId: "n_codexlast01" },
    ]);
  });
});
