// Behaviour of the sync client beyond the acceptance tests: rebasing own
// edits, resyncs, restored checkpoints, reconnects, hidden tabs, presence
// order and unsaved input.

import { describe, expect, it, vi } from "vitest";
import { AMBER_FALCON, JONAS } from "../src/testing";
import {
  ARTBOARD,
  ARTBOARD_KEY,
  accepted,
  connectAndWatch,
  nodeName,
  PLAN_CARD,
  SUBTITLE,
  setup,
  subscriptionStatus,
  TITLE,
  waitFor,
  writesFor,
} from "./helpers";

describe("own-edit rebase", () => {
  it("retries with the same operation ID when nobody else touched the field", async () => {
    const { server, client } = setup();
    await connectAndWatch(client);

    server.remoteWrite(JONAS, [
      { op: "patchNode", nodeId: SUBTITLE, name: "Billed yearly" },
    ]);
    await waitFor(
      () => nodeName(client, SUBTITLE) === "Billed yearly",
      "Jonas's edit",
    );

    // An edit made against the revision before Jonas's.
    const handle = client.write({
      ops: [{ op: "patchNode", nodeId: TITLE, name: "Pick a plan" }],
      expect: { artboards: { [ARTBOARD]: 1 } },
    });
    accepted(await handle.done);

    const sent = writesFor(server, handle.operationId);
    expect(sent).toHaveLength(2);
    expect(sent[0]?.expect.artboards[ARTBOARD]).toBe(1);
    expect(sent[1]?.expect.artboards[ARTBOARD]).toBe(2);
    expect(server.node(TITLE)?.name).toBe("Pick a plan");
    expect(server.node(SUBTITLE)?.name).toBe("Billed yearly");
    expect(client.getSnapshot().conflicts).toHaveLength(0);
  });

  it("surfaces a conflict when someone else changed the same field", async () => {
    const { server, client, events } = setup();
    await connectAndWatch(client);

    server.remoteWrite(JONAS, [
      { op: "patchNode", nodeId: TITLE, name: "Pick your plan" },
    ]);
    await waitFor(
      () => nodeName(client, TITLE) === "Pick your plan",
      "Jonas's edit",
    );

    const handle = client.write({
      ops: [{ op: "patchNode", nodeId: TITLE, name: "Choose a plan" }],
      expect: { artboards: { [ARTBOARD]: 1 } },
    });
    await waitFor(
      () => client.getSnapshot().conflicts.length === 1,
      "the conflict",
    );

    expect(client.getSnapshot().conflicts[0]).toMatchObject({
      operationId: handle.operationId,
      nodeId: TITLE,
      field: "name",
      local: "Choose a plan",
      remote: "Pick your plan",
      remoteActorId: JONAS.id,
    });
    expect(client.getSnapshot().pendingWrites[0]?.status).toBe("conflict");
    expect(events.some((event) => event.type === "conflict")).toBe(true);
    expect(writesFor(server, handle.operationId)).toHaveLength(1);

    // Reapplying writes the person's value over Jonas's.
    expect(client.reapply(handle.operationId)).toBe(true);
    accepted(await handle.done);
    expect(server.node(TITLE)?.name).toBe("Choose a plan");
    expect(client.getSnapshot().conflicts).toHaveLength(0);
  });

  it("keeps the other value when the person accepts it", async () => {
    const { server, client } = setup();
    await connectAndWatch(client);

    server.remoteWrite(JONAS, [
      { op: "patchNode", nodeId: TITLE, name: "Pick your plan" },
    ]);
    await waitFor(
      () => nodeName(client, TITLE) === "Pick your plan",
      "Jonas's edit",
    );

    const handle = client.write({
      ops: [{ op: "patchNode", nodeId: TITLE, name: "Choose a plan" }],
      expect: { artboards: { [ARTBOARD]: 1 } },
    });
    await waitFor(
      () => client.getSnapshot().conflicts.length === 1,
      "the conflict",
    );

    expect(client.acceptRemote(handle.operationId)).toBe(true);
    expect(await handle.done).toEqual({
      status: "dropped",
      reason: "discarded",
    });
    expect(server.node(TITLE)?.name).toBe("Pick your plan");
    expect(client.getSnapshot().pendingWrites).toHaveLength(0);
    expect(client.getSnapshot().conflicts).toHaveLength(0);
  });
});

describe("resyncs and restores", () => {
  it("asks for a fresh snapshot when the runtime says it fell behind", async () => {
    const { server, client, events } = setup();
    await connectAndWatch(client);

    server.requireResync("artboard");
    await waitFor(
      () =>
        events.some(
          (event) => event.type === "resync" && event.cause === "behind",
        ),
      "the resync",
    );
    await waitFor(
      () => subscriptionStatus(client) === "live",
      "the fresh snapshot",
    );
    expect(server.receivedOfType("resync")).toHaveLength(1);
  });

  it("resubscribes after a checkpoint is restored", async () => {
    const { server, client, events } = setup();
    await connectAndWatch(client);
    expect(client.getSnapshot().generation).toBe(1);

    server.restore();
    await waitFor(
      () => events.some((event) => event.type === "generationChanged"),
      "the generation change",
    );
    await waitFor(
      () =>
        subscriptionStatus(client) === "live" &&
        client.getSnapshot().generation === 2,
      "the new generation's snapshot",
    );
    expect(server.receivedOfType("subscribe")).toHaveLength(2);
  });

  it("drops a write made before a checkpoint was restored", async () => {
    const { server, client } = setup();
    await connectAndWatch(client);

    server.refuseConnections = true;
    server.disconnectAll();
    await waitFor(
      () => client.getSnapshot().status !== "connected",
      "the disconnect",
    );
    const handle = client.write({
      ops: [{ op: "patchNode", nodeId: TITLE, name: "Plans" }],
    });
    server.restore();
    server.refuseConnections = false;

    expect(await handle.done).toEqual({
      status: "dropped",
      reason: "generationChanged",
    });
    expect(server.node(TITLE)?.name).toBe("Choose your plan");
  });
});

describe("connection", () => {
  it("holds writes while disconnected and sends them on reconnect", async () => {
    const { server, client } = setup();
    await connectAndWatch(client);

    server.refuseConnections = true;
    server.disconnectAll();
    await waitFor(
      () => client.getSnapshot().status !== "connected",
      "the disconnect",
    );

    const handle = client.write({
      ops: [{ op: "patchNode", nodeId: TITLE, name: "Plans" }],
    });
    const paused = client.getSnapshot();
    expect(paused.mutationsPaused).toBe(true);
    expect(paused.hasUnsavedInput).toBe(true);
    expect(paused.pendingWrites[0]?.status).toBe("queued");
    expect(writesFor(server, handle.operationId)).toHaveLength(0);

    server.refuseConnections = false;
    accepted(await handle.done);
    expect(server.node(TITLE)?.name).toBe("Plans");
    await waitFor(
      () => nodeName(client, TITLE) === "Plans",
      "the edit in the client",
    );
    expect(client.getSnapshot().mutationsPaused).toBe(false);
    expect(client.getSnapshot().hasUnsavedInput).toBe(false);
  });

  it("keeps reconnecting with backoff until the runtime is back", async () => {
    const { server, client } = setup();
    await connectAndWatch(client);

    server.refuseConnections = true;
    server.disconnectAll();
    await waitFor(() => server.connectionCount >= 4, "several retries");
    server.refuseConnections = false;
    await waitFor(
      () =>
        client.getSnapshot().status === "connected" &&
        subscriptionStatus(client) === "live",
      "the reconnect",
    );
  });
});

describe("hidden tab", () => {
  it("releases artboard detail while hidden and refetches it on return", async () => {
    const { server, client } = setup();
    await connectAndWatch(client);
    client.watch({ kind: "outline" });
    await waitFor(
      () => subscriptionStatus(client, "outline") === "live",
      "the outline",
    );

    client.setVisible(false);
    expect(subscriptionStatus(client)).toBe("suspended");
    expect(subscriptionStatus(client, "outline")).toBe("live");
    await waitFor(
      () => server.receivedOfType("unsubscribe").length === 1,
      "the unsubscribe",
    );

    server.remoteWrite(JONAS, [
      { op: "patchNode", nodeId: TITLE, name: "Plans" },
    ]);
    client.setVisible(true);
    await waitFor(
      () =>
        subscriptionStatus(client) === "live" &&
        nodeName(client, TITLE) === "Plans",
      "the refetched artboard",
    );
  });
});

describe("events", () => {
  it("delivers an agent's presence before the patch of its write", async () => {
    const { server, client, events } = setup();
    client.watch({ kind: "presence" });
    await connectAndWatch(client);
    await waitFor(
      () => subscriptionStatus(client, "presence") === "live",
      "the presence subscription",
    );

    const start = events.length;
    server.remoteWrite(
      AMBER_FALCON,
      [
        {
          op: "insertNodes",
          parent: { artboardId: ARTBOARD },
          position: { kind: "end" },
          nodes: [{ id: PLAN_CARD, kind: "frame", name: "Plan card" }],
        },
      ],
      "Adding a plan card",
    );
    await waitFor(
      () => nodeName(client, PLAN_CARD) === "Plan card",
      "the agent's node",
    );

    const later = events.slice(start);
    const presenceAt = later.findIndex(
      (event) =>
        event.type === "presenceUpserted" &&
        event.state.actor.id === AMBER_FALCON.id,
    );
    const patchAt = later.findIndex(
      (event) => event.type === "patch" && event.key === ARTBOARD_KEY,
    );
    expect(presenceAt).toBeGreaterThanOrEqual(0);
    expect(presenceAt).toBeLessThan(patchAt);

    const presence = client.getSnapshot().presence.get(AMBER_FALCON.id);
    expect(presence?.label).toBe("Adding a plan card");
  });

  it("notifies store listeners and keeps the snapshot stable", async () => {
    const { client } = setup();
    const listener = vi.fn();
    client.subscribe(listener);
    const before = client.getSnapshot();
    expect(client.getSnapshot()).toBe(before);

    await connectAndWatch(client);
    expect(listener).toHaveBeenCalled();
    expect(client.getSnapshot()).not.toBe(before);
    expect(client.getSnapshot().actor?.displayName).toBeTruthy();
  });
});

describe("unsaved input", () => {
  it("reports drafts and writes that closing now would lose", async () => {
    const { client } = setup();
    await connectAndWatch(client);

    expect(client.unsavedInput().hasUnsavedInput).toBe(false);
    const event = {
      preventDefault: vi.fn(),
      returnValue: undefined as unknown,
    };
    expect(client.handleBeforeUnload(event)).toBe(false);

    client.setDraft(TITLE, "name", "Plans");
    expect(client.handleBeforeUnload(event)).toBe(true);
    expect(event.preventDefault).toHaveBeenCalledTimes(1);

    const report = client.close();
    expect(report).toEqual({ writes: 0, drafts: 1, hasUnsavedInput: true });

    client.write({
      ops: [{ op: "patchNode", nodeId: SUBTITLE, visible: false }],
    });
    expect(client.unsavedInput()).toEqual({
      writes: 1,
      drafts: 1,
      hasUnsavedInput: true,
    });

    client.discardDraft(TITLE, "name");
    expect(client.unsavedInput().drafts).toBe(0);
  });
});
