import { describe, expect, it } from "vitest";
import { createStartApi } from "./api";
import { StartError } from "./types";

function respond(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("start api", () => {
  it("posts JSON and returns the project", async () => {
    const seen: { url: string; init?: RequestInit }[] = [];
    const api = createStartApi(async (url, init) => {
      seen.push({ url, init });
      return respond(200, {
        project: { fileName: "a.delight", link: "/p/prj_a" },
      });
    });
    const project = await api.open("a.delight");
    expect(project.link).toBe("/p/prj_a");
    expect(seen[0]?.url).toBe("/api/start/open");
    expect(seen[0]?.init?.method).toBe("POST");
    expect(JSON.parse(String(seen[0]?.init?.body))).toEqual({
      fileName: "a.delight",
    });
  });

  it("turns an error body into a StartError", async () => {
    const api = createStartApi(async () =>
      respond(409, {
        error: {
          code: "newer_format",
          message: "This file was saved by a newer version of Delight.",
        },
      }),
    );
    const failure = await api.open("future.delight").catch((e) => e);
    expect(failure).toBeInstanceOf(StartError);
    expect((failure as StartError).error.code).toBe("newer_format");
  });

  it("copes with an error that isn't JSON", async () => {
    const api = createStartApi(
      async () => new Response("gateway", { status: 502 }),
    );
    const failure = await api.overview().catch((e) => e);
    expect((failure as StartError).error.code).toBe("internal");
  });

  it("reads a cover by file name and builds image addresses", async () => {
    const seen: string[] = [];
    const api = createStartApi(async (url) => {
      seen.push(url);
      return respond(200, { projectId: "prj_a", revision: "0.4.2" });
    }, "http://127.0.0.1:7490");
    const cover = await api.cover?.("my project.delight");
    expect(cover?.revision).toBe("0.4.2");
    expect(seen[0]).toBe(
      "http://127.0.0.1:7490/api/start/cover/my%20project.delight",
    );
    expect(api.contentUrl?.("my project.delight", "ab12")).toBe(
      "http://127.0.0.1:7490/api/start/content/my%20project.delight/ab12",
    );
  });
});
