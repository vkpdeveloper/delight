// Fixture project for the search tests: three pages, their artboards, layers
// with text, and a Button component with a specimen and an instance.

import type { Artboard, Node, Page } from "@delight/protocol";
import type { SearchSource } from "./types";

function artboard(
  id: string,
  pageId: string,
  name: string,
  order: string,
): Artboard {
  return {
    id,
    pageId,
    name,
    order,
    x: 0,
    y: 0,
    width: 1440,
    height: 900,
    revision: 1,
    modes: {},
    locked: false,
  };
}

function node(
  fields: Pick<Node, "id" | "artboardId" | "order" | "kind" | "name"> &
    Partial<Node>,
): Node {
  return {
    visible: true,
    locked: false,
    props: {},
    lastEditedRevision: 0,
    ...fields,
  };
}

function text(value: string): Node["props"] {
  return { content: { kind: "string", value } };
}

export const searchPages: Page[] = [
  { id: "pg_home0001", name: "Home", order: "a0" },
  { id: "pg_checkout1", name: "Checkout", order: "a1" },
  { id: "pg_library01", name: "Components", order: "a2" },
];

export const searchArtboards: Artboard[] = [
  artboard("ab_desktop01", "pg_home0001", "Desktop", "a0"),
  artboard("ab_cart00001", "pg_checkout1", "Cart", "a0"),
  artboard("ab_button001", "pg_library01", "Button specimen", "a0"),
];

export const searchNodes: Node[] = [
  node({
    id: "n_title001",
    artboardId: "ab_desktop01",
    order: "a0",
    kind: "text",
    name: "Title",
    props: text("Welcome back to\nyour   home"),
  }),
  node({
    id: "n_cta00001",
    artboardId: "ab_desktop01",
    order: "a1",
    kind: "instance",
    name: "Start checkout",
    instance: { componentId: "cmp_button001", variants: {}, props: {} },
  }),
  node({
    id: "n_summary1",
    artboardId: "ab_cart00001",
    order: "a0",
    kind: "text",
    name: "",
    props: text(
      "Your order ships in two days. Returns are free within thirty days of delivery, no questions asked.",
    ),
  }),
  node({
    id: "n_orphan01",
    artboardId: "ab_missing01",
    order: "a0",
    kind: "frame",
    name: "Lost frame",
  }),
];

export const searchSource: SearchSource = {
  projectId: "prj_delight01",
  pages: searchPages,
  artboards: searchArtboards,
  nodes: searchNodes,
  components: [
    { id: "cmp_button001", name: "Button", specimenArtboardId: "ab_button001" },
    { id: "cmp_nospec01", name: "Badge" },
  ],
};
