import { describe, expect, test } from "vitest";
import { CHECKPOINT, ENTRIES, PROJECT_ID } from "./fixtures";
import {
  AttributionRequestError,
  attributionPath,
  createHttpAttributionSource,
  feedSearch,
} from "./http-source";

describe("http source", () => {
  test("builds the path and query, leaving out what is not set", () => {
    expect(attributionPath(PROJECT_ID)).toBe(
      "/api/projects/prj_atom0000001/attribution",
    );
    expect(feedSearch({})).toBe("");
    expect(
      feedSearch({
        actorId: "act_amberfalcon01",
        clientKind: "codex",
        limit: 50,
      }),
    ).toBe("?actorId=act_amberfalcon01&clientKind=codex&limit=50");
  });

  test("checks the answer against the shared contracts", async () => {
    const urls: string[] = [];
    const source = createHttpAttributionSource(PROJECT_ID, {
      fetch: async (url) => {
        urls.push(String(url));
        return new Response(
          JSON.stringify({
            entries: ENTRIES,
            checkpoints: [CHECKPOINT],
            nextCursor: "50",
          }),
          { status: 200 },
        );
      },
    });
    const page = await source.list({ clientKind: "codex" });
    expect(urls).toEqual([
      "/api/projects/prj_atom0000001/attribution?clientKind=codex",
    ]);
    expect(page.entries.map((entry) => entry.sequence)).toEqual([4, 3, 2, 1]);
    expect(page.checkpoints[0]?.id).toBe(CHECKPOINT.id);
    expect(page.nextCursor).toBe("50");
  });

  test("passes on the runtime's message when it refuses", async () => {
    const source = createHttpAttributionSource(PROJECT_ID, {
      fetch: async () =>
        new Response(
          JSON.stringify({
            error: { code: "unauthorized", message: "Sign in to see this." },
          }),
          {
            status: 401,
          },
        ),
    });
    const error = await source.list({}).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AttributionRequestError);
    expect(error).toMatchObject({
      message: "Sign in to see this.",
      status: 401,
    });
  });
});
