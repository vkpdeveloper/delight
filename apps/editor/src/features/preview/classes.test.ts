import { NodeSchema } from "@delight/protocol";
import { describe, expect, it } from "vitest";
import { arbitrary, nodeClasses } from "./classes";
import { billingLibrary, billingNodes, IDS } from "./fixtures";

function find(id: string) {
  const node = billingNodes().find((item) => item.id === id);
  if (!node) throw new Error(`missing ${id}`);
  return node;
}

function frame(props: Record<string, unknown>) {
  return NodeSchema.parse({
    id: "n_testnode1",
    artboardId: "ab_billing01",
    order: "a0",
    kind: "frame",
    name: "Test",
    props,
    lastEditedRevision: 1,
  });
}

describe("nodeClasses", () => {
  const library = billingLibrary();

  it("maps layout, spacing and breakpoints to Tailwind classes", () => {
    const classes = nodeClasses(find(IDS.page), { library });
    expect(classes).toEqual(
      expect.arrayContaining([
        "flex",
        "flex-col",
        "gap-(--space-card)",
        "pt-[32px]",
        "pl-[32px]",
        "md:pl-[64px]",
      ]),
    );
  });

  it("uses theme utilities for color tokens and arbitrary values otherwise", () => {
    const classes = nodeClasses(find(IDS.heading), { library });
    expect(classes).toEqual(
      expect.arrayContaining(["text-[28px]", "font-[600]", "text-primary"]),
    );
    const filled = nodeClasses(
      frame({ fill: { kind: "color", value: "#FF0000" } }),
      { library },
    );
    expect(filled).toContain("bg-[#FF0000]");
  });

  it("fills a row parent with flex-1 and a column parent by stretching", () => {
    const node = frame({ widthMode: { kind: "string", value: "fill" } });
    expect(
      nodeClasses(node, {
        library,
        parent: { layout: "flex", direction: "row" },
      }),
    ).toEqual(["min-w-0", "flex-1"]);
    expect(
      nodeClasses(node, {
        library,
        parent: { layout: "flex", direction: "column" },
      }),
    ).toEqual(["self-stretch"]);
  });

  it("only places absolute nodes by x and y", () => {
    const placed = frame({
      position: { kind: "string", value: "absolute" },
      x: { kind: "number", value: 12, unit: "px" },
      y: { kind: "number", value: 8, unit: "px" },
    });
    expect(nodeClasses(placed, { library })).toEqual(
      expect.arrayContaining(["absolute", "left-[12px]", "top-[8px]"]),
    );
    const flowing = frame({ x: { kind: "number", value: 12, unit: "px" } });
    expect(nodeClasses(flowing, { library })).toEqual([]);
  });

  it("skips values that are not safe in a class name", () => {
    expect(arbitrary("10px] [color:red")).toBeUndefined();
    const node = frame({ fill: { kind: "color", value: "red;}" } });
    expect(nodeClasses(node, { library })).toEqual([]);
  });
});
