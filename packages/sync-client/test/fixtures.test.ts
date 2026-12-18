// Feeds the shared protocol fixtures to the client through a scripted
// socket, so the client and the runtime agree on the wire format.

import { readFileSync } from "node:fs";
import {
  type ClientMessage,
  type ServerMessage,
  ServerMessageSchema,
} from "@delight/protocol";
import { describe, expect, it, onTestFinished } from "vitest";
import { SyncClient, type SyncEvent, type SyncSocketFactory } from "../src";

const FIXTURES = new URL("../../../crates/protocol/fixtures/", import.meta.url);
const PROJECT = "prj_0193f2a4c1d27000";
const ARTBOARD = "ab_0193f2a4c1d27201";
const KEY = `artboard:${ARTBOARD}`;

function fixture<T extends ServerMessage["type"]>(
  name: string,
  type: T,
): Extract<ServerMessage, { type: T }> {
  const text = readFileSync(new URL(name, FIXTURES), "utf8");
  const raw: { value: unknown } = JSON.parse(text);
  const message = ServerMessageSchema.parse(raw.value);
  if (message.type !== type) {
    throw new Error(`${name} holds a ${message.type} message, not ${type}.`);
  }
  return message as Extract<ServerMessage, { type: T }>;
}

/** A socket the test drives by hand. */
function scriptedSocket() {
  const sent: ClientMessage[] = [];
  let deliver: ((data: string) => void) | undefined;
  const factory: SyncSocketFactory = (_url, handlers) => {
    deliver = handlers.onMessage;
    queueMicrotask(() => handlers.onOpen());
    return {
      send: (data) => {
        sent.push(JSON.parse(data) as ClientMessage);
      },
      close: () => {},
    };
  };
  return {
    factory,
    sent,
    push(message: ServerMessage): void {
      deliver?.(JSON.stringify(message));
    },
    last<T extends ClientMessage["type"]>(
      type: T,
    ): Extract<ClientMessage, { type: T }> | undefined {
      const matching = sent.filter(
        (message): message is Extract<ClientMessage, { type: T }> =>
          message.type === type,
      );
      return matching.at(-1);
    },
  };
}

function isSubscribe(message: ClientMessage): boolean {
  return message.type === "subscribe";
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("protocol fixtures", () => {
  it("applies the fixture snapshot and patches in order", async () => {
    const socket = scriptedSocket();
    const client = new SyncClient({
      url: "ws://fixtures.invalid/sync",
      projectId: PROJECT,
      socketFactory: socket.factory,
      pingIntervalMs: 0,
      trackVisibility: false,
    });
    onTestFinished(() => client.dispose());
    const events: SyncEvent[] = [];
    client.onEvent((event) => {
      events.push(event);
    });

    client.connect();
    await settle();
    expect(socket.last("hello")?.protocolVersion).toBe(1);

    socket.push(fixture("server-welcome.json", "welcome"));
    expect(client.getSnapshot().status).toBe("connected");
    expect(client.getSnapshot().actor?.displayName).toBe("Maya Chen");

    client.watch({ kind: "artboard", artboardId: ARTBOARD });
    const subscribe = socket.last("subscribe");
    expect(subscribe?.subscription).toEqual({
      kind: "artboard",
      projectId: PROJECT,
      artboardId: ARTBOARD,
    });

    // Start just before the fixture patch so it follows on without a gap.
    const subscribed = fixture("server-subscribed-artboard.json", "subscribed");
    socket.push({
      ...subscribed,
      requestId: subscribe?.requestId ?? "",
      seq: 41,
    });
    const live = client.getSnapshot();
    expect(live.subscriptions.get(KEY)?.status).toBe("live");
    expect(live.generation).toBe(3);
    expect(live.artboards.get(ARTBOARD)?.revision).toBe(13);
    const plan = live.nodes.get(ARTBOARD)?.get("n_0193f2a4c1d27601");
    expect(plan?.name).toBe("Plan");

    socket.push(fixture("server-patch.json", "patch"));
    socket.push(fixture("server-patch-person.json", "patch"));
    const patched = client.getSnapshot();
    expect(patched.subscriptions.get(KEY)?.seq).toBe(43);
    expect(patched.project?.documentRevision).toBe(43);
    expect(patched.pages.has("pg_0193f2a4c1d27103")).toBe(true);
    expect(patched.pages.has("pg_0193f2a4c1d27104")).toBe(false);
    expect(patched.exceptions.has("exc_0193f2a4c1d27b01")).toBe(true);
    const title = patched.nodes.get(ARTBOARD)?.get("n_0193f2a4c1d27603");
    expect(title?.name).toBe("Title");
    expect(socket.last("resync")).toBeUndefined();
    const patches = events.filter((event) => event.type === "patch");
    expect(patches.map((event) => event.patch.seq)).toEqual([42, 43]);

    // The runtime asks for a resync.
    socket.push(fixture("server-resync-required.json", "resyncRequired"));
    expect(socket.last("resync")?.subscriptionId).toBe(
      subscribed.subscriptionId,
    );
    expect(client.getSnapshot().subscriptions.get(KEY)?.status).toBe(
      "resyncing",
    );

    // A restored checkpoint asks for every subscription again.
    const subscribes = socket.sent.filter(isSubscribe).length;
    socket.push(fixture("server-generation-changed.json", "generationChanged"));
    expect(client.getSnapshot().generation).toBe(4);
    expect(socket.sent.filter(isSubscribe)).toHaveLength(subscribes + 1);
    const change = events.find((event) => event.type === "generationChanged");
    expect(change).toMatchObject({ generation: 4 });
  });

  it("applies presence fixtures", async () => {
    const socket = scriptedSocket();
    const client = new SyncClient({
      url: "ws://fixtures.invalid/sync",
      projectId: PROJECT,
      socketFactory: socket.factory,
      pingIntervalMs: 0,
      trackVisibility: false,
    });
    onTestFinished(() => client.dispose());
    client.connect();
    await settle();
    socket.push(fixture("server-welcome.json", "welcome"));

    const upserted = fixture(
      "server-presence-upserted.json",
      "presenceUpserted",
    );
    socket.push(upserted);
    const actorId = upserted.state.actor.id;
    expect(client.getSnapshot().presence.get(actorId)).toEqual(upserted.state);

    const removed = fixture("server-presence-removed.json", "presenceRemoved");
    socket.push({ ...removed, actorId });
    expect(client.getSnapshot().presence.has(actorId)).toBe(false);
  });
});
