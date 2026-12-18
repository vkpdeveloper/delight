import type { ComponentDefinition, Library } from "@delight/protocol";
import { act, render, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { billingLibrary, COLOR, DARK, LIGHT } from "./fixtures";
import { loadTailwindFromDisk } from "./test-tailwind";
import {
  ComponentThumbnail,
  humanizeName,
  ThumbnailProvider,
  thumbnailTree,
} from "./thumbnail";
import type { ModeChoice, TailwindSourceLoader } from "./types";

/** Keeps styles loading, so behavior tests never wait on the compiler. */
const neverLoads: TailwindSourceLoader = () => new Promise(() => {});

afterEach(() => {
  vi.unstubAllGlobals();
});

function definitionNamed(library: Library, name: string): ComponentDefinition {
  const definition = library.components.find((item) => item.name === name);
  if (!definition) throw new Error(`The fixture has no ${name}.`);
  return definition;
}

/** A container part: takes children and shows no text of its own. */
function cardTitle(library: Library): ComponentDefinition {
  return {
    ...definitionNamed(library, "Button"),
    id: "cmp_cardtitle01",
    name: "CardTitle",
    properties: [],
    variants: [],
    slots: [{ name: "children", required: false, allowedComponents: [] }],
    baseClasses: "leading-none font-semibold",
    source: { registryItem: "@shadcn/card", localRevision: 0 },
  };
}

function host(container: HTMLElement): HTMLElement {
  const element = container.querySelector<HTMLElement>(
    "[data-component-thumbnail]",
  );
  if (!element) throw new Error("No thumbnail host rendered.");
  return element;
}

/** Everything the thumbnail's shadow root is styled with, as text. */
function sheetText(root: ShadowRoot): string {
  const style = root.querySelector("style[data-thumbnail-styles]");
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

function renderThumbnail(
  options: {
    library?: Library;
    definition?: ComponentDefinition;
    variants?: Record<string, string>;
    modes?: ModeChoice;
    loadTailwind?: TailwindSourceLoader;
  } = {},
) {
  const library = options.library ?? billingLibrary();
  const view = (next: typeof options) => (
    <ThumbnailProvider
      library={next.library ?? library}
      modes={next.modes ?? { [COLOR]: LIGHT }}
      loadTailwind={next.loadTailwind ?? neverLoads}
    >
      <ComponentThumbnail
        definition={next.definition ?? definitionNamed(library, "Button")}
        variants={next.variants}
      />
    </ThumbnailProvider>
  );
  const result = render(view(options));
  return {
    ...result,
    library,
    rerenderWith: (next: typeof options) =>
      result.rerender(view({ ...options, ...next })),
  };
}

describe("thumbnailTree", () => {
  it("draws a component with its own text as a bare instance", () => {
    const library = billingLibrary();
    const tree = thumbnailTree(definitionNamed(library, "Button"), {
      variant: "outline",
    });
    expect(tree.node.kind).toBe("instance");
    expect(tree.node.instance?.variants).toEqual({ variant: "outline" });
    expect(tree.children).toEqual([]);
  });

  it("fills a container with its name as sample text", () => {
    const tree = thumbnailTree(cardTitle(billingLibrary()));
    expect(tree.children).toHaveLength(1);
    const sample = tree.children[0]?.node;
    expect(sample?.slot).toBe("children");
    expect(sample?.props.content).toEqual({
      kind: "string",
      value: "Card title",
    });
  });

  it("names parts in words", () => {
    expect(humanizeName("DropdownMenuCheckboxItem")).toBe(
      "Dropdown menu checkbox item",
    );
    expect(humanizeName("HTMLPreview")).toBe("Html preview");
  });
});

describe("ComponentThumbnail", () => {
  it("draws the component with the preview renderer, out of reach", () => {
    const { container } = renderThumbnail({ variants: { variant: "outline" } });
    const element = host(container);
    expect(element.getAttribute("aria-hidden")).toBe("true");
    expect(element.hasAttribute("inert")).toBe(true);
    const button = element.shadowRoot?.querySelector("button");
    expect(button?.textContent).toBe("Button");
    expect(button?.className).toContain("border bg-transparent");
    // Nothing inside joins the editor's document or its focus order.
    expect(container.querySelector("button")).toBeNull();
  });

  it("styles every thumbnail from Tailwind and the tokens in the theme", async () => {
    const { container, rerenderWith } = renderThumbnail({
      variants: { variant: "outline" },
      modes: { [COLOR]: DARK },
      loadTailwind: loadTailwindFromDisk,
    });
    const root = host(container).shadowRoot;
    if (!root) throw new Error("The thumbnail has no shadow root.");
    await waitFor(() => expect(sheetText(root)).toContain("bg-transparent"));
    const css = sheetText(root);
    expect(css).toContain("--background: #0B0B10");
    expect(css).toContain("--tw-border-style: solid");
    expect(css).toContain("data-thumbnail-stage");

    rerenderWith({ modes: { [COLOR]: LIGHT } });
    await waitFor(() =>
      expect(sheetText(root)).toContain("--background: #FFFFFF"),
    );
  });

  it("draws again only when the component's revision changes", () => {
    const library = billingLibrary();
    const button = definitionNamed(library, "Button");
    const relabel = (revision: number): ComponentDefinition => ({
      ...button,
      revision,
      properties: button.properties.map((property) =>
        property.name === "label"
          ? { ...property, defaultValue: "Pay now" }
          : property,
      ),
    });
    const { container, rerenderWith } = renderThumbnail({
      library,
      definition: button,
    });
    const text = () =>
      host(container).shadowRoot?.querySelector("button")?.textContent;
    expect(text()).toBe("Button");

    rerenderWith({ definition: relabel(button.revision) });
    expect(text()).toBe("Button");

    rerenderWith({ definition: relabel(button.revision + 1) });
    expect(text()).toBe("Pay now");
  });

  it("waits to draw until the row comes near view", () => {
    const observers: IntersectionObserverCallback[] = [];
    vi.stubGlobal(
      "IntersectionObserver",
      class {
        constructor(callback: IntersectionObserverCallback) {
          observers.push(callback);
        }
        observe() {}
        disconnect() {}
      },
    );
    const { container } = renderThumbnail();
    expect(host(container).shadowRoot).toBeNull();

    act(() => {
      for (const callback of observers) {
        callback(
          [{ isIntersecting: true } as IntersectionObserverEntry],
          {} as IntersectionObserver,
        );
      }
    });
    expect(host(container).shadowRoot?.querySelector("button")).not.toBeNull();
  });

  it("draws nothing outside a provider", () => {
    const library = billingLibrary();
    const { container } = render(
      <ComponentThumbnail definition={definitionNamed(library, "Button")} />,
    );
    expect(host(container).shadowRoot).toBeNull();
  });
});
