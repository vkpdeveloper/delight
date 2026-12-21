// Test data for prototypes: a small shop with a home screen, a receipt and
// a menu that opens as a sheet. Only tests import this file.

import {
  type Artboard,
  ArtboardSchema,
  type Interaction,
  type Node,
  NodeSchema,
  type Page,
  PageSchema,
} from "@delight/protocol";
import { billingLibrary } from "@/features/preview/fixtures";
import type { PrototypeSource } from "./use-prototype-player";

export const PAGE = "pg_shop00001";
export const OTHER_PAGE = "pg_admin0001";

export const SCREENS = {
  home: "ab_home00001",
  receipt: "ab_receipt01",
  menu: "ab_menu00001",
  admin: "ab_admin0001",
} as const;

export const LAYERS = {
  root: "n_homeroot1",
  pay: "n_pay000001",
  menuButton: "n_menubtn01",
  card: "n_card00001",
  tip: "n_tip000001",
  save: "n_savebtn01",
  back: "n_back00001",
  close: "n_close0001",
} as const;

/** The Button component in the shared test library. */
export const BUTTON = "cmp_button001";

export function shopPages(): Page[] {
  return [
    PageSchema.parse({ id: PAGE, name: "Shop", order: "a0" }),
    PageSchema.parse({ id: OTHER_PAGE, name: "Admin", order: "a1" }),
  ];
}

function screen(input: Record<string, unknown>): Artboard {
  return ArtboardSchema.parse({
    pageId: PAGE,
    x: 0,
    y: 0,
    width: 390,
    height: 600,
    revision: 1,
    ...input,
  });
}

export function shopArtboards(): Artboard[] {
  return [
    screen({
      id: SCREENS.home,
      name: "Home",
      order: "a0",
      flow: { name: "Checkout", description: "Paying for an order" },
    }),
    screen({ id: SCREENS.receipt, name: "Receipt", order: "a1", x: 500 }),
    screen({
      id: SCREENS.menu,
      name: "Menu",
      order: "a2",
      x: 1000,
      height: 240,
    }),
    screen({
      id: SCREENS.admin,
      name: "Admin",
      order: "a0",
      pageId: OTHER_PAGE,
    }),
  ];
}

const str = (value: string) => ({ kind: "string", value });

function layer(
  artboardId: string,
  input: Record<string, unknown> & { interactions?: Interaction[] },
): Node {
  return NodeSchema.parse({ artboardId, lastEditedRevision: 1, ...input });
}

export function shopNodes(): Record<string, Node[]> {
  return {
    [SCREENS.home]: [
      layer(SCREENS.home, {
        id: LAYERS.root,
        order: "a0",
        kind: "frame",
        name: "Home page",
        props: { layout: str("flex"), direction: str("column") },
      }),
      layer(SCREENS.home, {
        id: LAYERS.pay,
        parentId: LAYERS.root,
        order: "a0",
        kind: "text",
        name: "Pay now",
        props: { content: str("Pay now") },
        interactions: [
          {
            trigger: { kind: "click" },
            action: {
              kind: "navigate",
              artboardId: SCREENS.receipt,
              transition: {
                animation: "push",
                from: "right",
                durationMs: 300,
                easing: "easeOut",
              },
            },
          },
        ],
      }),
      layer(SCREENS.home, {
        id: LAYERS.menuButton,
        parentId: LAYERS.root,
        order: "a1",
        kind: "text",
        name: "Open menu",
        props: { content: str("Open menu") },
        interactions: [
          {
            trigger: { kind: "click" },
            action: {
              kind: "openOverlay",
              artboardId: SCREENS.menu,
              position: "bottom",
            },
          },
        ],
      }),
      layer(SCREENS.home, {
        id: LAYERS.card,
        parentId: LAYERS.root,
        order: "a2",
        kind: "text",
        name: "Card",
        props: { content: str("Card") },
        interactions: [
          {
            trigger: { kind: "whileHovering" },
            action: { kind: "show", nodeId: LAYERS.tip },
          },
        ],
      }),
      layer(SCREENS.home, {
        id: LAYERS.tip,
        parentId: LAYERS.root,
        order: "a3",
        kind: "text",
        name: "Tip",
        visible: false,
        props: { content: str("Free returns") },
      }),
      layer(SCREENS.home, {
        id: LAYERS.save,
        parentId: LAYERS.root,
        order: "a4",
        kind: "instance",
        name: "Save",
        instance: {
          componentId: BUTTON,
          variants: { variant: "primary" },
          props: { label: "Save" },
        },
      }),
    ],
    [SCREENS.receipt]: [
      layer(SCREENS.receipt, {
        id: LAYERS.back,
        order: "a0",
        kind: "text",
        name: "Back",
        props: { content: str("Back to shop") },
        interactions: [
          { trigger: { kind: "click" }, action: { kind: "back" } },
        ],
      }),
    ],
    [SCREENS.menu]: [
      layer(SCREENS.menu, {
        id: LAYERS.close,
        order: "a0",
        kind: "text",
        name: "Close",
        props: { content: str("Close menu") },
        interactions: [
          { trigger: { kind: "click" }, action: { kind: "closeOverlay" } },
        ],
      }),
    ],
    [SCREENS.admin]: [],
  };
}

/** The shop as a plain prototype source. */
export function shopSource(
  nodes: Record<string, Node[]> = shopNodes(),
): PrototypeSource {
  const artboards = new Map(shopArtboards().map((item) => [item.id, item]));
  const all = new Map(
    Object.values(nodes)
      .flat()
      .map((node) => [node.id, node]),
  );
  return {
    library: billingLibrary(),
    artboard: (id) => artboards.get(id),
    nodes: (id) => nodes[id],
    node: (id) => all.get(id),
  };
}
