import { describe, expect, it, vi } from "vitest";
import { createHistoryApi, HistoryError, isStaleGeneration } from "./api";
import {
  billingApproved,
  PROJECT_ID,
  restorePlan,
  savedContent,
} from "./fixtures";

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("history api", () => {
  it("sends the checkpoint tool's input and reads its output", async () => {
    const fetch = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        json(200, { checkpoints: [billingApproved] }),
    );
    const api = createHistoryApi({ fetch });
    const saved = await api.save(PROJECT_ID, {
      name: "Billing approved",
      note: "Signed off",
    });
    expect(saved.checkpoint.name).toBe("Billing approved");
    const [url, init] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("/api/checkpoint");
    const body = JSON.parse(String(init.body));
    expect(body).toMatchObject({
      action: "create",
      projectId: PROJECT_ID,
      name: "Billing approved",
      note: "Signed off",
    });
    expect(body.operationId).toMatch(/^op_/);
  });

  it("confirms a restore with the plan's generation", async () => {
    const fetch = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        json(200, { checkpoints: [], restorePlan }),
    );
    const api = createHistoryApi({ fetch });
    await api.planRestore(PROJECT_ID, billingApproved.id);
    fetch.mockImplementation(async () =>
      json(409, {
        error: {
          code: "stale_generation",
          message: "Someone restored a checkpoint first.",
        },
      }),
    );
    const failure = await api
      .restore(PROJECT_ID, billingApproved.id, restorePlan.expectedGeneration)
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(HistoryError);
    expect(isStaleGeneration(failure)).toBe(true);
    const body = JSON.parse(
      String((fetch.mock.calls[1] as unknown as [string, RequestInit])[1].body),
    );
    expect(body).toMatchObject({ action: "restore", expectedGeneration: 1 });
  });

  it("reads a checkpoint's saved content", async () => {
    const fetch = vi.fn(
      async (_input: RequestInfo | URL, _init?: RequestInit) =>
        json(200, savedContent()),
    );
    const api = createHistoryApi({ fetch, baseUrl: "http://127.0.0.1:7410/" });
    const content = await api.content(PROJECT_ID, billingApproved.id);
    expect(content.artboards[0]?.nodes.length).toBeGreaterThan(0);
    expect(fetch.mock.calls[0]?.[0]).toBe(
      `http://127.0.0.1:7410/api/projects/${PROJECT_ID}/checkpoints/${billingApproved.id}`,
    );
  });

  it("says plainly when Delight can't be reached", async () => {
    const api = createHistoryApi({
      fetch: async () => {
        throw new TypeError("Failed to fetch");
      },
    });
    await expect(api.list(PROJECT_ID)).rejects.toThrow("Can't reach Delight");
  });
});
