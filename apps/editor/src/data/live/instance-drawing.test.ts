import type {
  ComponentDefinition,
  Library,
  Node,
  PropValue,
} from "@delight/protocol";
import { describe, expect, it } from "vitest";
import {
  billingArtboard,
  billingLibrary,
  billingNodes,
  IDS,
} from "@/features/preview/fixtures";
import { effectiveModes } from "@/features/preview/tokens";
import {
  baseDesignClasses,
  instanceClassName,
  instanceDefinition,
  instanceIsInline,
} from "./instance-drawing";
import { type StyleContext, toCanvasNode } from "./node-style";

const px = (value: number): PropValue => ({
  kind: "number",
  value,
  unit: "px",
});
const str = (value: string): PropValue => ({ kind: "string", value });

function nodeById(id: string): Node {
  const node = billingNodes().find((item) => item.id === id);
  if (!node) throw new Error(`The fixture has no ${id}.`);
  return node;
}

function withProps(node: Node, props: Record<string, PropValue>): Node {
  return { ...node, props: { ...node.props, ...props } };
}

function definitionOf(library: Library, node: Node): ComponentDefinition {
  const definition = instanceDefinition(library, node);
  if (!definition) throw new Error(`No component for ${node.id}.`);
  return definition;
}

/** A card-like part with no renderer of its own. */
function card(library: Library, baseClasses: string): ComponentDefinition {
  const button = library.components.find((item) => item.name === "Button");
  if (!button) throw new Error("The fixture has no Button.");
  return {
    ...button,
    id: "cmp_card00001",
    name: "Card",
    properties: [],
    variants: [],
    slots: [{ name: "children", required: false, allowedComponents: [] }],
    baseClasses,
    source: { registryItem: "@shadcn/card", localRevision: 0 },
  };
}

function context(library: Library, extra: Partial<StyleContext> = {}) {
  return {
    library,
    modes: effectiveModes(library, billingArtboard().modes ?? {}),
    hasAbsoluteChild: false,
    ...extra,
  };
}

describe("baseDesignClasses", () => {
  it("leaves out classes that apply at some widths only", () => {
    expect(
      baseDesignClasses(
        "flex flex-col md:flex-row hover:bg-muted max-lg:hidden @md:p-2 [mask-type:luminance] sm:hover:underline",
      ),
    ).toBe("flex flex-col hover:bg-muted [mask-type:luminance]");
  });
});

describe("instanceClassName", () => {
  const library = billingLibrary();
  const save = nodeById(IDS.save);
  const button = definitionOf(library, save);

  it("starts from the definition and the chosen variant", () => {
    const classes = instanceClassName(button, save, library, false).split(" ");
    expect(classes).toEqual(
      expect.arrayContaining([
        "inline-flex",
        "h-9",
        "bg-primary",
        "text-white",
      ]),
    );
  });

  it("keeps the instance's own styles, but not its place in the layout", () => {
    const placed = withProps(save, {
      position: str("absolute"),
      x: px(40),
      y: px(12),
      width: px(200),
      rotation: { kind: "number", value: 15, unit: "none" },
      opacity: { kind: "number", value: 50, unit: "percent" },
      fill: { kind: "color", value: "#ff0000" },
      "md:fill": { kind: "color", value: "#00ff00" },
    });
    const classes = instanceClassName(button, placed, library, false);
    expect(classes).toContain("bg-[#ff0000]");
    expect(classes).not.toContain("bg-primary");
    expect(classes).not.toContain("#00ff00");
    for (const placement of [
      "absolute",
      "left-",
      "top-",
      "rotate-",
      "opacity-",
    ]) {
      expect(classes).not.toContain(placement);
    }
    // The element is 200 pixels wide, and the root fills it.
    expect(classes).toContain("w-full");
    expect(classes).not.toContain("w-[200px]");
  });

  it("fits or fills the element the way the sizing says", () => {
    const hug = withProps(save, {
      widthMode: str("hug"),
      heightMode: str("hug"),
    });
    expect(instanceClassName(button, hug, library, false)).toContain(
      "w-fit h-fit",
    );
    const fill = withProps(save, { widthMode: str("fill"), height: px(48) });
    expect(instanceClassName(button, fill, library, false)).toContain(
      "w-full h-full",
    );
  });

  it("positions absolutely placed children inside the component", () => {
    expect(instanceClassName(button, save, library, true)).toContain(
      "relative",
    );
  });
});

describe("instanceIsInline", () => {
  const library = billingLibrary();

  it("puts buttons, checkboxes and dialog triggers in a line of text", () => {
    const save = nodeById(IDS.save);
    const button = definitionOf(library, save);
    expect(
      instanceIsInline(button, instanceClassName(button, save, library, false)),
    ).toBe(true);
    const asRow = withProps(save, { layout: str("flex") });
    expect(
      instanceIsInline(
        button,
        instanceClassName(button, asRow, library, false),
      ),
    ).toBe(false);
    const dialog = definitionOf(library, nodeById(IDS.dialog));
    expect(instanceIsInline(dialog, "")).toBe(true);
  });

  it("gives fields and cards a line of their own", () => {
    const input = definitionOf(library, nodeById(IDS.email));
    expect(instanceIsInline(input, "inline-flex")).toBe(false);
    expect(
      instanceIsInline(card(library, "rounded-xl border p-6"), "rounded-xl"),
    ).toBe(false);
    expect(
      instanceIsInline(card(library, "inline-flex"), "inline-flex gap-1"),
    ).toBe(true);
  });
});

describe("toCanvasNode for instances", () => {
  const library = billingLibrary();

  it("styles the element for its place in the layout only", () => {
    const save = withProps(nodeById(IDS.save), {
      position: str("absolute"),
      x: px(40),
      y: px(12),
      width: px(200),
      fill: { kind: "color", value: "#ff0000" },
      paddingLeft: px(30),
    });
    const record = toCanvasNode(save, IDS.form, context(library));
    expect(record.kind).toBe("instance");
    expect(record.tag).toBe("div");
    expect(record.componentId).toBe(save.instance?.componentId);
    expect(record.style).toEqual({
      boxSizing: "border-box",
      position: "absolute",
      left: 40,
      top: 12,
      width: 200,
      display: "inline-flex",
      flexDirection: "column",
    });
  });

  it("takes a line of its own when the component does", () => {
    const record = toCanvasNode(
      nodeById(IDS.email),
      IDS.form,
      context(library, { parent: { layout: "flex" } }),
    );
    expect(record.style?.display).toBe("flex");
  });

  it("names the slot each child of an instance fills", () => {
    const ctx = context(library, { inInstance: true });
    expect(
      toCanvasNode(nodeById(IDS.dialogTrigger), IDS.dialog, ctx).slot,
    ).toBe("trigger");
    expect(toCanvasNode(nodeById(IDS.dialogBody), IDS.dialog, ctx).slot).toBe(
      "children",
    );
    expect(
      toCanvasNode(nodeById(IDS.heading), IDS.page, context(library)).slot,
    ).toBeUndefined();
  });
});
