import type { NodeId } from "@delight/protocol";
import { describe, expect, it, vi } from "vitest";
import { type AxeResult, toViolations } from "./axe";
import { colorReader, over, parseRgb, WHITE } from "./color";
import {
  describeFamily,
  drawnColors,
  firstFamily,
  measure,
  ownText,
} from "./collect";
import type { PageAnswer, RenderPayload } from "./types";
import { RENDER_API, ViewerWorker } from "./worker";

describe("colors", () => {
  it("reads rgb() and rgba() in both syntaxes", () => {
    expect(parseRgb("rgb(10, 20, 30)")).toEqual({ r: 10, g: 20, b: 30, a: 1 });
    expect(parseRgb("rgba(10, 20, 30, 0.5)")).toEqual({
      r: 10,
      g: 20,
      b: 30,
      a: 0.5,
    });
    expect(parseRgb("rgb(10 20 30 / 25%)")).toEqual({
      r: 10,
      g: 20,
      b: 30,
      a: 0.25,
    });
    expect(parseRgb("oklch(0.5 0.1 200)")).toBeUndefined();
  });

  it("treats colors it can't convert as transparent", () => {
    const read = colorReader(document);
    expect(read("transparent").a).toBe(0);
    expect(read("rgb(1, 2, 3)")).toEqual({ r: 1, g: 2, b: 3, a: 1 });
  });

  it("paints a translucent color over what is below", () => {
    expect(over({ r: 0, g: 0, b: 0, a: 0.5 }, WHITE)).toEqual({
      r: 127.5,
      g: 127.5,
      b: 127.5,
      a: 1,
    });
  });
});

describe("measuring", () => {
  it("takes a node's own text, not its children's", () => {
    const element = document.createElement("div");
    element.innerHTML = "  Invoice <span>INV 1</span> total  ";
    expect(ownText(element)).toBe("Invoice total");
  });

  it("names the first font family and how it was drawn", () => {
    expect(firstFamily('"Geist Variable", ui-sans-serif, system-ui')).toBe(
      "Geist Variable",
    );
    const loaded = new Set(["Geist Variable"]);
    expect(describeFamily("Geist Variable", loaded)).toBe("Geist Variable");
    expect(describeFamily("ui-sans-serif", loaded)).toBe(
      "ui-sans-serif (generic)",
    );
    expect(describeFamily("Inter", loaded)).toBe("Inter (not loaded)");
  });

  it("paints backgrounds from the page down and fades text by opacity", () => {
    const outer = document.createElement("div");
    const inner = document.createElement("p");
    outer.append(inner);
    document.body.append(outer);
    const styles = new Map<Element, Partial<CSSStyleDeclaration>>([
      [outer, { backgroundColor: "rgb(0, 0, 0)", opacity: "0.5" }],
      [
        inner,
        {
          backgroundColor: "rgba(255, 255, 255, 0.5)",
          color: "rgb(255, 255, 255)",
        },
      ],
    ]);
    const style = (element: Element) =>
      ({
        backgroundColor: "rgba(0, 0, 0, 0)",
        backgroundImage: "none",
        opacity: "1",
        color: "rgb(0, 0, 0)",
        ...styles.get(element),
      }) as CSSStyleDeclaration;
    const colors = drawnColors(inner, outer, style, colorReader(document));
    expect(colors.background).toEqual({ r: 127.5, g: 127.5, b: 127.5, a: 1 });
    expect(colors.color).toEqual({ r: 255, g: 255, b: 255, a: 0.5 });
    expect(colors.backgroundKnown).toBe(true);

    styles.set(outer, {
      backgroundColor: "rgb(0, 0, 0)",
      backgroundImage: "url(photo.png)",
    });
    expect(
      drawnColors(inner, outer, style, colorReader(document)).backgroundKnown,
    ).toBe(false);
    outer.remove();
  });

  it("lists each node once with its parent and shown state", () => {
    const root = document.createElement("div");
    root.setAttribute("data-artboard-id", "ab_billing0001");
    root.innerHTML = `
      <div data-node-id="n_billingmain1">
        <p data-node-id="n_invoicenum01">Invoice INV 2026</p>
        <p data-node-id="n_hiddentext1" style="display:none">Hidden</p>
      </div>`;
    document.body.append(root);
    const measured = measure(root, 844);
    const ids = measured.nodes.map((node) => node.nodeId);
    expect(ids).toEqual(["n_billingmain1", "n_invoicenum01", "n_hiddentext1"]);
    expect(measured.nodes[1]?.parentId).toBe("n_billingmain1");
    expect(measured.nodes[0]?.parentId).toBeUndefined();
    expect(measured.nodes[2]?.shown).toBe(false);
    expect(measured.height).toBe(844);
    root.remove();
  });
});

describe("axe-core findings", () => {
  it("ties each finding to the node that drew the element", () => {
    const node = document.createElement("div");
    node.setAttribute("data-node-id", "n_billingbtn01");
    const button = document.createElement("button");
    node.append(button);
    const results: AxeResult[] = [
      {
        id: "button-name",
        impact: "critical",
        help: "Buttons must have discernible text",
        nodes: [
          { element: button, failureSummary: "Fix any of the following:\n  x" },
          { failureSummary: "" },
        ],
      },
    ];
    expect(toViolations(results)).toEqual([
      {
        id: "button-name",
        impact: "critical",
        help: "Buttons must have discernible text",
        nodes: [
          {
            nodeId: "n_billingbtn01" as NodeId,
            summary: "Fix any of the following: x",
          },
          { summary: "" },
        ],
      },
    ]);
  });
});

function payload(jobId: string): RenderPayload {
  return { jobId, width: 390 } as unknown as RenderPayload;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

describe("the viewer worker", () => {
  it("draws a job it is given and sends the answer back", async () => {
    const answer: PageAnswer = { status: "failed", reason: "test" };
    const calls: { url: string; init?: RequestInit }[] = [];
    const fetch = vi.fn(
      async (url: string | URL | Request, init?: RequestInit) => {
        calls.push({ url: String(url), init });
        if (String(url).startsWith(RENDER_API.next)) {
          return json(payload("rnd_1"));
        }
        return new Response(null, { status: 204 });
      },
    ) as unknown as typeof globalThis.fetch;
    const draw = vi.fn(async () => answer);
    const worker = new ViewerWorker({
      projectId: "prj_atom00000001",
      fetch,
      draw,
      visible: () => true,
    });
    await expect(worker.step()).resolves.toBe(true);

    expect(draw).toHaveBeenCalledWith(payload("rnd_1"));
    const asked = calls.find((call) => call.url.startsWith(RENDER_API.next));
    expect(asked?.url).toContain("project=prj_atom00000001");
    expect(asked?.url).toContain(`worker=${worker.id}`);
    const answered = calls.find(
      (call) => call.url === RENDER_API.result("rnd_1"),
    );
    expect(answered?.init?.method).toBe("POST");
    expect(JSON.parse(String(answered?.init?.body))).toEqual(answer);
  });

  it("takes no work while the tab is hidden", () => {
    const fetch = vi.fn() as unknown as typeof globalThis.fetch;
    const worker = new ViewerWorker({
      projectId: "prj_atom00000001",
      fetch,
      visible: () => false,
    });
    worker.start();
    expect(worker.active).toBe(false);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("draws nothing when there is no work", async () => {
    const fetch = vi.fn(
      async () => new Response(null, { status: 204 }),
    ) as unknown as typeof globalThis.fetch;
    const draw = vi.fn();
    const worker = new ViewerWorker({
      projectId: "prj_atom00000001",
      fetch,
      draw,
      visible: () => true,
    });
    await expect(worker.step()).resolves.toBe(false);
    expect(draw).not.toHaveBeenCalled();
  });
});
