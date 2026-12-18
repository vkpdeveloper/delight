import { type CanvasNode, CanvasStore, DelightCanvas } from "@delight/canvas";
import type {
  Artboard,
  ArtboardId,
  Library,
  Node,
  NodeId,
} from "@delight/protocol";
import { act, render, waitFor } from "@testing-library/react";
import { useCallback } from "react";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  billingArtboard,
  billingLibrary,
  billingNodes,
  COLOR,
  DARK,
  IDS,
} from "@/features/preview/fixtures";
import { loadTailwindFromDisk } from "@/features/preview/test-tailwind";
import type { TailwindSourceLoader } from "@/features/preview/types";
import {
  CanvasInstance,
  type InstanceSource,
  useInstanceStyles,
} from "./canvas-instances";
import { CanvasMirror } from "./canvas-mirror";

/** Keeps styles loading, so behavior tests never wait on the compiler. */
const neverLoads: TailwindSourceLoader = () => new Promise(() => {});

// jsdom lays nothing out; the canvas mounts artboards that fit its viewport.
const descriptors: [string, PropertyDescriptor | undefined][] = [];
beforeAll(() => {
  for (const key of ["clientWidth", "clientHeight"] as const) {
    descriptors.push([
      key,
      Object.getOwnPropertyDescriptor(HTMLElement.prototype, key),
    ]);
    Object.defineProperty(HTMLElement.prototype, key, {
      configurable: true,
      get: () => (key === "clientWidth" ? 1600 : 1000),
    });
  }
});
afterAll(() => {
  for (const [key, descriptor] of descriptors) {
    if (descriptor)
      Object.defineProperty(HTMLElement.prototype, key, descriptor);
  }
});

/** A project the test can change, the way the live session would. */
class FakeSource implements InstanceSource {
  private listeners = new Set<() => void>();
  private current: ReturnType<InstanceSource["view"]>;

  constructor(artboard: Artboard, nodes: Node[], library: Library) {
    this.current = FakeSource.build(artboard, nodes, library);
  }

  private static build(artboard: Artboard, nodes: Node[], library: Library) {
    return {
      artboards: new Map<ArtboardId, Artboard>([[artboard.id, artboard]]),
      nodes: new Map<ArtboardId, Map<NodeId, Node>>([
        [artboard.id, new Map(nodes.map((node) => [node.id, node]))],
      ]),
      library,
    };
  }

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  view = () => this.current;

  set(artboard: Artboard, nodes: Node[], library: Library) {
    this.current = FakeSource.build(artboard, nodes, library);
    for (const listener of this.listeners) listener();
  }
}

function Canvas({
  store,
  source,
  loadTailwind,
}: {
  store: CanvasStore;
  source: InstanceSource;
  loadTailwind: TailwindSourceLoader;
}) {
  const styles = useInstanceStyles(source.view().library, loadTailwind);
  const renderInstance = useCallback(
    (node: CanvasNode) => (
      <CanvasInstance node={node} source={source} styles={styles} />
    ),
    [source, styles],
  );
  return <DelightCanvas store={store} renderInstance={renderInstance} />;
}

function setup(options: { loadTailwind?: TailwindSourceLoader } = {}) {
  const artboard = billingArtboard();
  const nodes = billingNodes();
  const library = billingLibrary();
  const source = new FakeSource(artboard, nodes, library);
  const store = new CanvasStore();
  const mirror = new CanvasMirror(store);
  const page = (next: {
    artboard: Artboard;
    nodes: Node[];
    library: Library;
  }) => ({
    pageId: artboard.pageId,
    name: "Settings",
    artboards: [next.artboard],
    nodes: () => new Map(next.nodes.map((node) => [node.id, node])),
    library: next.library,
  });
  mirror.load(page({ artboard, nodes, library }));

  const result = render(
    <Canvas
      store={store}
      source={source}
      loadTailwind={options.loadTailwind ?? neverLoads}
    />,
  );
  return {
    ...result,
    source,
    update(next: { artboard?: Artboard; nodes?: Node[]; library?: Library }) {
      const state = {
        artboard: next.artboard ?? artboard,
        nodes: next.nodes ?? nodes,
        library: next.library ?? library,
      };
      act(() => {
        source.set(state.artboard, state.nodes, state.library);
        mirror.sync(page(state), "all", { kind: "remote" });
        store.flush();
      });
    },
  };
}

async function layer(container: HTMLElement, id: string): Promise<HTMLElement> {
  let found: HTMLElement | null = null;
  await waitFor(() => {
    found = container.querySelector<HTMLElement>(`[data-node-id="${id}"]`);
    expect(found).not.toBeNull();
  });
  if (!found) throw new Error(`No layer for ${id}.`);
  return found;
}

async function drawing(element: HTMLElement, selector: string) {
  let found: Element | null = null;
  await waitFor(() => {
    found = element.shadowRoot?.querySelector(selector) ?? null;
    expect(found).not.toBeNull();
  });
  if (!found) throw new Error(`No ${selector} in the drawing.`);
  return found as HTMLElement;
}

/** Everything a shadow root is styled with, as text. */
function sheetText(root: ShadowRoot): string {
  const style = root.querySelector("style[data-instance-styles]");
  if (style) return style.textContent ?? "";
  const text: string[] = [];
  const visit = (rules: CSSRuleList) => {
    for (const rule of rules) {
      text.push(rule.cssText);
      if ("cssRules" in rule) visit((rule as CSSGroupingRule).cssRules);
    }
  };
  for (const sheet of root.adoptedStyleSheets) visit(sheet.cssRules);
  return text.join("\n");
}

describe("CanvasInstance", () => {
  it("draws each instance as its real component, in its own shadow root", async () => {
    const { container } = setup();
    const save = await layer(container, IDS.save);
    const button = await drawing(save, "button");
    expect(button.textContent).toBe("Save changes");
    expect(button.className).toContain("bg-primary");
    expect(button.className).toContain("inline-flex");
    // The drawing stays out of the editor's document and its focus order.
    expect(container.querySelector("button")).toBeNull();
    expect(save.style.display).toBe("inline-flex");

    const email = await layer(container, IDS.email);
    const input = (await drawing(email, "input")) as HTMLInputElement;
    expect(input.placeholder).toBe("you@company.com");
    expect(input.readOnly).toBe(true);
  });

  it("slots the instance's children in, as layers of their own", async () => {
    const { container } = setup();
    const dialog = await layer(container, IDS.dialog);
    const trigger = await layer(container, IDS.dialogTrigger);
    expect(trigger.parentElement).toBe(dialog);
    expect(trigger.getAttribute("slot")).toBe("trigger");
    await drawing(dialog, 'slot[name="trigger"]');
    const nested = await drawing(trigger, "button");
    expect(nested.textContent).toBe("Cancel plan");
    expect(nested.className).toContain("bg-transparent");
  });

  it("draws again when the instance changes, though its layer does not", async () => {
    const { container, update } = setup();
    const save = await layer(container, IDS.save);
    await drawing(save, "button");
    update({
      nodes: billingNodes().map((node) =>
        node.id === IDS.save && node.instance
          ? {
              ...node,
              props: { fill: { kind: "color", value: "#ff0000" } },
              instance: {
                ...node.instance,
                variants: { variant: "outline" },
                props: { label: "Pay now" },
              },
            }
          : node,
      ),
    });
    await waitFor(() => {
      const button = save.shadowRoot?.querySelector("button");
      expect(button?.textContent).toBe("Pay now");
      expect(button?.className).toContain("bg-[#ff0000]");
      expect(button?.className).not.toContain("bg-primary");
    });
  });

  it("says so when the component is missing", async () => {
    const { container, update } = setup();
    const save = await layer(container, IDS.save);
    await drawing(save, "button");
    const library = billingLibrary();
    update({
      library: {
        ...library,
        components: library.components.filter((item) => item.name !== "Button"),
      },
    });
    await waitFor(() =>
      expect(save.shadowRoot?.textContent).toContain("Missing component"),
    );
  });

  it("styles instances from Tailwind and the artboard's tokens", async () => {
    const { container, update } = setup({ loadTailwind: loadTailwindFromDisk });
    const save = await layer(container, IDS.save);
    await drawing(save, "button");
    const root = save.shadowRoot;
    if (!root) throw new Error("The instance has no shadow root.");
    await waitFor(() => expect(sheetText(root)).toContain("inline-flex"));
    expect(sheetText(root)).toContain("--primary: #4F46E5");
    expect(sheetText(root)).toContain("data-instance-root");

    update({ artboard: billingArtboard({ modes: { [COLOR]: DARK } }) });
    await waitFor(() =>
      expect(sheetText(root)).toContain("--primary: #A5B4FC"),
    );
  });
});
