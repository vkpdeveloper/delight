// Shared setup for the sync client tests: a mock runtime with one artboard
// and two text nodes, and a client wired to it with fast timers.

import type { NodeId, WriteRequest } from "@delight/protocol";
import { onTestFinished } from "vitest";
import {
  SyncClient,
  type SyncClientOptions,
  type SyncEvent,
  type WriteOutcome,
} from "../src";
import {
  MOCK_PROJECT_ID,
  MockSyncServer,
  type MockSyncServerOptions,
} from "../src/testing";

export const ARTBOARD = "ab_0193f2a4c1d27201";
export const ARTBOARD_KEY = `artboard:${ARTBOARD}`;
export const TITLE = "n_0193f2a4c1d27601";
export const SUBTITLE = "n_0193f2a4c1d27602";
export const PLAN_CARD = "n_0193f2a4c1d27609";

export interface Setup {
  server: MockSyncServer;
  client: SyncClient;
  events: SyncEvent[];
}

export interface SetupOptions {
  server?: MockSyncServerOptions;
  client?: Partial<SyncClientOptions>;
}

export function setup(options: SetupOptions = {}): Setup {
  const server = new MockSyncServer(options.server);
  server.addArtboard(ARTBOARD);
  server.addNode(ARTBOARD, {
    id: TITLE,
    name: "Choose your plan",
    kind: "text",
  });
  server.addNode(ARTBOARD, {
    id: SUBTITLE,
    name: "Billed monthly",
    kind: "text",
  });
  const client = new SyncClient({
    url: "ws://mock.invalid/sync",
    projectId: MOCK_PROJECT_ID,
    socketFactory: server.socketFactory,
    backoff: { initialMs: 1, maxMs: 5, jitter: 0 },
    pingIntervalMs: 0,
    trackVisibility: false,
    rebaseWaitMs: 20,
    ...options.client,
  });
  const events: SyncEvent[] = [];
  client.onEvent((event) => {
    events.push(event);
  });
  onTestFinished(() => client.dispose());
  return { server, client, events };
}

/** Polls until `condition` holds, or fails after `timeoutMs`. */
export async function waitFor(
  condition: () => boolean,
  what = "the condition",
  timeoutMs = 2000,
): Promise<void> {
  const start = Date.now();
  while (!condition()) {
    if (Date.now() - start > timeoutMs) {
      throw new Error(`Timed out waiting for ${what}.`);
    }
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

/** Connects and waits until the artboard subscription is live. */
export async function connectAndWatch(client: SyncClient): Promise<() => void> {
  client.connect();
  const release = client.watch({ kind: "artboard", artboardId: ARTBOARD });
  await waitFor(
    () => subscriptionStatus(client) === "live",
    "the artboard subscription to go live",
  );
  return release;
}

export function nodeName(client: SyncClient, nodeId: NodeId): string {
  return client.getSnapshot().nodes.get(ARTBOARD)?.get(nodeId)?.name ?? "";
}

export function accepted(
  outcome: WriteOutcome,
): Extract<WriteOutcome, { status: "accepted" }> {
  if (outcome.status !== "accepted") {
    throw new Error(`Expected the write to be accepted: ${outcome.status}.`);
  }
  return outcome;
}

export function subscriptionStatus(
  client: SyncClient,
  key = ARTBOARD_KEY,
): string | undefined {
  return client.getSnapshot().subscriptions.get(key)?.status;
}

/** The write requests the server received for one operation. */
export function writesFor(
  server: MockSyncServer,
  operationId: string,
): WriteRequest[] {
  const writes = server.receivedOfType("write");
  const matching = writes.filter(
    (write) => write.request.operationId === operationId,
  );
  return matching.map((write) => write.request);
}
