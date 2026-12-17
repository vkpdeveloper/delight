// The three acceptance tests the plan asks of the sync client, run against
// the in-process mock runtime.

import { describe, expect, it } from "vitest";
import { fieldKey } from "../src";
import { JONAS } from "../src/testing";
import {
  accepted,
  ARTBOARD,
  ARTBOARD_KEY,
  connectAndWatch,
  nodeName,
  PLAN_CARD,
  setup,
  subscriptionStatus,
  TITLE,
  waitFor,
  writesFor,
} from "./helpers";

describe("sync client acceptance", () => {
  it("ends with exactly one node when the socket drops before the ack", async () => {
    const { server, client } = setup();
    await connectAndWatch(client);

    server.dropBeforeNextAck = true;
    const handle = client.write({
      label: "Adding a plan card",
      ops: [
        {
          op: "insertNodes",
          parent: { artboardId: ARTBOARD },
          position: { kind: "end" },
          nodes: [{ id: PLAN_CARD, kind: "frame", name: "Plan card" }],
        },
      ],
    });

    const outcome = accepted(await handle.done);
    expect(outcome.result.replayed).toBe(true);
    expect(server.connectionCount).toBe(2);

    expect(writesFor(server, handle.operationId)).toHaveLength(2);

    expect(server.nodeCount(ARTBOARD)).toBe(3);
    await waitFor(
      () => subscriptionStatus(client) === "live",
      "the artboard to be live again",
    );
    const nodes = client.getSnapshot().nodes.get(ARTBOARD);
    expect(nodes?.size).toBe(3);
    expect(nodes?.get(PLAN_CARD)?.name).toBe("Plan card");
    expect(client.getSnapshot().pendingWrites).toHaveLength(0);
    expect(client.getSnapshot().hasUnsavedInput).toBe(false);
  });

  it("asks for a fresh snapshot when a sequence number is skipped", async () => {
    const { server, client, events } = setup();
    await connectAndWatch(client);

    server.skipSeq();
    server.remoteWrite(JONAS, [
      { op: "patchNode", nodeId: TITLE, name: "Pick a plan" },
    ]);

    await waitFor(
      () =>
        events.some(
          (event) =>
            event.type === "resync" &&
            event.key === ARTBOARD_KEY &&
            event.cause === "gap",
        ),
      "a resync for the gap",
    );
    expect(server.receivedOfType("resync")).toHaveLength(1);

    await waitFor(
      () =>
        subscriptionStatus(client) === "live" &&
        nodeName(client, TITLE) === "Pick a plan",
      "the fresh snapshot",
    );
    const sub = client.getSnapshot().subscriptions.get(ARTBOARD_KEY);
    expect(sub?.seq).toBe(102);

    // The next patch follows on from the fresh snapshot.
    server.remoteWrite(JONAS, [
      { op: "patchNode", nodeId: TITLE, name: "Plans" },
    ]);
    await waitFor(() => nodeName(client, TITLE) === "Plans", "the next patch");
    expect(server.receivedOfType("resync")).toHaveLength(1);
  });

  it("keeps the draft and shows both values when someone edits the field being typed", async () => {
    const { server, client, events } = setup();
    await connectAndWatch(client);

    client.setDraft(TITLE, "name", "Choose a plan");
    server.remoteWrite(JONAS, [
      { op: "patchNode", nodeId: TITLE, name: "Pick your plan" },
    ]);
    await waitFor(
      () => nodeName(client, TITLE) === "Pick your plan",
      "Jonas's edit",
    );

    const draft = client.getSnapshot().drafts.get(fieldKey(TITLE, "name"));
    expect(draft?.value).toBe("Choose a plan");
    expect(draft?.base).toBe("Choose your plan");
    expect(draft?.remote).toEqual({
      value: "Pick your plan",
      actorId: JONAS.id,
      removed: false,
    });
    expect(events.some((event) => event.type === "draftConflict")).toBe(true);
    expect(client.getSnapshot().hasUnsavedInput).toBe(true);

    // Saving keeps the person's value over Jonas's.
    const handle = client.resolveDraft(TITLE, "name", "mine");
    expect(handle).not.toBeNull();
    if (handle) {
      accepted(await handle.done);
    }
    expect(server.node(TITLE)?.name).toBe("Choose a plan");
    await waitFor(
      () => nodeName(client, TITLE) === "Choose a plan",
      "the saved value",
    );
    expect(client.getSnapshot().drafts.size).toBe(0);
  });
});
