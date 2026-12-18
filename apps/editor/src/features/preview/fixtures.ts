// Test data for the preview: a billing settings artboard with a form and a
// dialog, and a library with Light and Dark colors and two densities. Only
// tests import this file.

import {
  type Artboard,
  ArtboardSchema,
  type Library,
  LibrarySchema,
  type Node,
  NodeSchema,
} from "@delight/protocol";
import type { PreviewSource } from "./types";

export const ARTBOARD_ID = "ab_billing01";
export const COLOR = "col_color001";
export const LIGHT = "mode_light001";
export const DARK = "mode_dark0001";
export const DENSITY = "col_density01";
export const COMFORTABLE = "mode_comfort01";
export const COMPACT = "mode_compact01";

export const IDS = {
  page: "n_page00001",
  heading: "n_heading01",
  form: "n_form00001",
  email: "n_email0001",
  save: "n_save00001",
  dialog: "n_dialog001",
  dialogTrigger: "n_trigger01",
  dialogBody: "n_dbody0001",
  cancel: "n_cancel001",
  hidden: "n_hidden001",
} as const;

const COMPONENTS = {
  button: "cmp_button001",
  input: "cmp_input0001",
  dialog: "cmp_dialog001",
} as const;

function component(
  input: { id: string; name: string; source?: object } & Record<
    string,
    unknown
  >,
): unknown {
  return {
    tsx: "",
    overrideRules: { allowed: ["width"], reserved: ["fill"] },
    revision: 1,
    ...input,
    source: { localRevision: 0, ...input.source },
  };
}

export function billingLibrary(): Library {
  return LibrarySchema.parse({
    revision: 4,
    collections: [
      {
        id: COLOR,
        name: "Color",
        modes: [
          { id: LIGHT, name: "Light" },
          { id: DARK, name: "Dark" },
        ],
        defaultModeId: LIGHT,
        order: "a0",
      },
      {
        id: DENSITY,
        name: "Density",
        modes: [
          { id: COMFORTABLE, name: "Comfortable" },
          { id: COMPACT, name: "Compact" },
        ],
        defaultModeId: COMFORTABLE,
        order: "a1",
      },
    ],
    variables: [
      {
        id: "var_indigo600",
        collectionId: COLOR,
        name: "indigo.600",
        type: "color",
        tier: "primitive",
        values: {
          [LIGHT]: { kind: "color", value: "#4F46E5" },
          [DARK]: { kind: "color", value: "#4F46E5" },
        },
        cssName: "--indigo-600",
        revision: 1,
      },
      {
        id: "var_indigo300",
        collectionId: COLOR,
        name: "indigo.300",
        type: "color",
        tier: "primitive",
        values: {
          [LIGHT]: { kind: "color", value: "#A5B4FC" },
          [DARK]: { kind: "color", value: "#A5B4FC" },
        },
        cssName: "--indigo-300",
        revision: 1,
      },
      {
        id: "var_primary01",
        collectionId: COLOR,
        name: "action.primary",
        type: "color",
        tier: "semantic",
        values: {
          [LIGHT]: { kind: "alias", variableId: "var_indigo600" },
          [DARK]: { kind: "alias", variableId: "var_indigo300" },
        },
        cssName: "--primary",
        revision: 1,
      },
      {
        id: "var_backgrnd1",
        collectionId: COLOR,
        name: "surface.background",
        type: "color",
        tier: "semantic",
        values: {
          [LIGHT]: { kind: "color", value: "#FFFFFF" },
          [DARK]: { kind: "color", value: "#0B0B10" },
        },
        cssName: "--background",
        revision: 1,
      },
      {
        id: "var_spacecard",
        collectionId: DENSITY,
        name: "space.card",
        type: "dimension",
        tier: "semantic",
        values: {
          [COMFORTABLE]: { kind: "dimension", value: 24, unit: "px" },
          [COMPACT]: { kind: "dimension", value: 12, unit: "px" },
        },
        cssName: "--space-card",
        revision: 1,
      },
    ],
    components: [
      component({
        id: COMPONENTS.button,
        name: "Button",
        source: { registryItem: "@shadcn/button", foundation: "base-ui" },
        properties: [
          { name: "label", type: "string", defaultValue: "Button" },
          { name: "disabled", type: "boolean", defaultValue: false },
          {
            name: "action",
            type: "enum",
            options: ["none", "close-dialog"],
            defaultValue: "none",
          },
        ],
        variants: [
          {
            name: "variant",
            options: [
              { name: "primary", classes: "bg-primary text-white" },
              { name: "outline", classes: "border bg-transparent" },
            ],
            defaultOption: "primary",
          },
        ],
        baseClasses: "inline-flex h-9 items-center rounded-md px-4 text-sm",
      }),
      component({
        id: COMPONENTS.input,
        name: "Input",
        source: { registryItem: "@shadcn/input" },
        properties: [
          { name: "label", type: "string" },
          { name: "placeholder", type: "string" },
          { name: "value", type: "string" },
        ],
        baseClasses: "h-9 rounded-md border px-3 text-sm",
      }),
      component({
        id: COMPONENTS.dialog,
        name: "Dialog",
        source: { registryItem: "@shadcn/dialog", foundation: "base-ui" },
        properties: [
          { name: "title", type: "string" },
          { name: "description", type: "string" },
          { name: "open", type: "boolean", defaultValue: false },
        ],
        slots: [{ name: "trigger" }, { name: "children" }],
        baseClasses: "w-full max-w-md rounded-lg bg-white p-6 shadow-lg",
      }),
    ],
    assets: [],
  });
}

export function billingArtboard(overrides: Partial<Artboard> = {}): Artboard {
  return ArtboardSchema.parse({
    id: ARTBOARD_ID,
    pageId: "pg_settings1",
    name: "Billing",
    order: "a0",
    x: 0,
    y: 0,
    width: 1440,
    height: 900,
    revision: 7,
    ...overrides,
  });
}

function node(input: Record<string, unknown>): Node {
  return NodeSchema.parse({
    artboardId: ARTBOARD_ID,
    lastEditedRevision: 1,
    ...input,
  });
}

const px = (value: number) => ({ kind: "number", value, unit: "px" });
const str = (value: string) => ({ kind: "string", value });

export function billingNodes(): Node[] {
  return [
    node({
      id: IDS.page,
      order: "a0",
      kind: "frame",
      name: "Page",
      props: {
        layout: str("flex"),
        direction: str("column"),
        gap: { kind: "token", variableId: "var_spacecard" },
        paddingTop: px(32),
        paddingLeft: px(32),
        "md:paddingLeft": px(64),
      },
    }),
    node({
      id: IDS.heading,
      parentId: IDS.page,
      order: "a0",
      kind: "text",
      name: "Heading",
      props: {
        content: str("Billing"),
        tag: str("h1"),
        fontSize: px(28),
        fontWeight: { kind: "number", value: 600, unit: "none" },
        color: { kind: "token", variableId: "var_primary01" },
      },
    }),
    node({
      id: IDS.form,
      parentId: IDS.page,
      order: "a1",
      kind: "frame",
      name: "Form",
      props: { tag: str("form"), layout: str("flex"), gap: px(12) },
    }),
    node({
      id: IDS.email,
      parentId: IDS.form,
      order: "a0",
      kind: "instance",
      name: "Billing email",
      instance: {
        componentId: COMPONENTS.input,
        props: { label: "Billing email", placeholder: "you@company.com" },
      },
    }),
    node({
      id: IDS.save,
      parentId: IDS.form,
      order: "a1",
      kind: "instance",
      name: "Save",
      instance: {
        componentId: COMPONENTS.button,
        variants: { variant: "primary" },
        props: { label: "Save changes" },
      },
    }),
    node({
      id: IDS.dialog,
      parentId: IDS.page,
      order: "a2",
      kind: "instance",
      name: "Cancel plan dialog",
      instance: {
        componentId: COMPONENTS.dialog,
        props: {
          title: "Cancel plan?",
          description: "Your workspace keeps its data for 30 days.",
        },
      },
    }),
    node({
      id: IDS.dialogTrigger,
      parentId: IDS.dialog,
      slot: "trigger",
      order: "a0",
      kind: "instance",
      name: "Cancel plan",
      instance: {
        componentId: COMPONENTS.button,
        variants: { variant: "outline" },
        props: { label: "Cancel plan" },
      },
    }),
    node({
      id: IDS.dialogBody,
      parentId: IDS.dialog,
      order: "a1",
      kind: "text",
      name: "Dialog body",
      props: { content: str("You can come back any time.") },
    }),
    node({
      id: IDS.cancel,
      parentId: IDS.dialog,
      order: "a2",
      kind: "instance",
      name: "Keep plan",
      instance: {
        componentId: COMPONENTS.button,
        props: { label: "Keep plan", action: "close-dialog" },
      },
    }),
    node({
      id: IDS.hidden,
      parentId: IDS.page,
      order: "a3",
      kind: "text",
      name: "Hidden note",
      visible: false,
      props: { content: str("Hidden note") },
    }),
  ];
}

export function billingSource(): PreviewSource {
  return {
    artboard: billingArtboard(),
    nodes: billingNodes(),
    library: billingLibrary(),
  };
}
