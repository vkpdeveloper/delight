// A small document for tests and previews: a billing card with a token-bound
// fill, two Button instances, an image and the two fixture agents. Parsed
// through the protocol schemas so the data is exactly what the store holds.

import {
  type Actor,
  type ActorId,
  ActorSchema,
  type Artboard,
  ArtboardSchema,
  clientKindLabel,
  type Library,
  LibrarySchema,
  type Node,
  type NodeId,
  NodeSchema,
} from "@delight/protocol";
import type { ReactNode } from "react";

const LIGHT = "mode_lightmode";
const DARK = "mode_darkmode";
const PRIMITIVE_MODE = "mode_primitive";

export const fixtureLibrary: Library = LibrarySchema.parse({
  revision: 1,
  collections: [
    {
      id: "col_colors01",
      name: "Colors",
      modes: [
        { id: LIGHT, name: "Light" },
        { id: DARK, name: "Dark" },
      ],
      defaultModeId: LIGHT,
      order: "a0",
    },
    {
      id: "col_primitive",
      name: "Primitives",
      modes: [{ id: PRIMITIVE_MODE, name: "Default" }],
      defaultModeId: PRIMITIVE_MODE,
      order: "a1",
    },
  ],
  variables: [
    {
      id: "var_indigo600",
      collectionId: "col_primitive",
      name: "indigo.600",
      type: "color",
      tier: "primitive",
      values: { [PRIMITIVE_MODE]: { kind: "color", value: "#4f46e5" } },
      cssName: "--indigo-600",
      revision: 1,
    },
    {
      id: "var_indigo300",
      collectionId: "col_primitive",
      name: "indigo.300",
      type: "color",
      tier: "primitive",
      values: { [PRIMITIVE_MODE]: { kind: "color", value: "#a5b4fc" } },
      cssName: "--indigo-300",
      revision: 1,
    },
    {
      id: "var_actionprimary",
      collectionId: "col_colors01",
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
      id: "var_buttonprimaryfill",
      collectionId: "col_colors01",
      name: "button.primary.fill",
      type: "color",
      tier: "component",
      values: {
        [LIGHT]: { kind: "alias", variableId: "var_actionprimary" },
        [DARK]: { kind: "alias", variableId: "var_actionprimary" },
      },
      cssName: "--button-primary-fill",
      revision: 1,
    },
    {
      id: "var_spacefour",
      collectionId: "col_primitive",
      name: "space.4",
      type: "dimension",
      tier: "primitive",
      values: {
        [PRIMITIVE_MODE]: { kind: "dimension", value: 16, unit: "px" },
      },
      cssName: "--space-4",
      revision: 1,
    },
    {
      id: "var_radiusmd",
      collectionId: "col_primitive",
      name: "radius.md",
      type: "dimension",
      tier: "primitive",
      values: {
        [PRIMITIVE_MODE]: { kind: "dimension", value: 6, unit: "px" },
      },
      cssName: "--radius-md",
      revision: 1,
    },
  ],
  components: [
    {
      id: "cmp_button01",
      name: "Button",
      source: { localRevision: 0 },
      properties: [
        {
          name: "label",
          type: "string",
          defaultValue: "Button",
          required: true,
        },
        { name: "disabled", type: "boolean", defaultValue: false },
      ],
      variants: [
        {
          name: "variant",
          options: [
            { name: "primary", classes: "bg-primary text-primary-foreground" },
            { name: "secondary", classes: "bg-secondary" },
            { name: "destructive", classes: "bg-destructive text-white" },
            { name: "ghost", classes: "hover:bg-accent" },
          ],
          defaultOption: "primary",
        },
        {
          name: "size",
          options: [
            { name: "sm", classes: "h-8 px-3" },
            { name: "md", classes: "h-9 px-4" },
            { name: "lg", classes: "h-10 px-6" },
          ],
          defaultOption: "md",
        },
      ],
      slots: [{ name: "leadingIcon" }],
      tsx: "export function Button() { return <button />; }",
      overrideRules: {
        allowed: ["x", "y", "width", "widthMode", "opacity"],
        reserved: [
          "fill",
          "radius",
          "paddingTop",
          "paddingRight",
          "paddingBottom",
          "paddingLeft",
        ],
      },
      revision: 1,
    },
    {
      id: "cmp_linkbutton",
      name: "Link button",
      source: { localRevision: 0 },
      properties: [
        { name: "label", type: "string", defaultValue: "Link", required: true },
      ],
      slots: [{ name: "leadingIcon" }],
      tsx: "export function LinkButton() { return <a />; }",
      overrideRules: { allowed: ["x", "y", "width"] },
      revision: 1,
    },
    {
      id: "cmp_badge001",
      name: "Badge",
      source: { localRevision: 0 },
      properties: [{ name: "text", type: "string", required: true }],
      tsx: "export function Badge() { return <span />; }",
      overrideRules: {},
      revision: 1,
    },
  ],
  assets: [
    {
      id: "ast_avatar01",
      name: "Avatar.png",
      kind: "image",
      mime: "image/png",
      sha256: "0".repeat(64),
      bytes: 2048,
      width: 64,
      height: 64,
      license: "redistributable",
    },
  ],
});

export const fixtureArtboard: Artboard = ArtboardSchema.parse({
  id: "ab_billing01",
  pageId: "pg_billing01",
  name: "Billing",
  order: "a0",
  x: 0,
  y: 0,
  width: 1280,
  height: 800,
  revision: 1,
});

export const AMBER_FALCON = "act_amberfalcon";
export const COBALT_HERON = "act_cobaltheron";
export const PERSON = "act_person0001";

export const fixtureActors: readonly Actor[] = [
  ActorSchema.parse({
    id: AMBER_FALCON,
    kind: "agent",
    displayName: "Amber Falcon",
    color: "#f76b15",
    agent: {
      sessionId: "ses_amber001",
      client: { name: "codex-mcp-client", version: "0.9.0" },
      clientKind: "codex",
      model: "gpt-6.3-astra",
      reasoningEffort: "high",
    },
  }),
  ActorSchema.parse({
    id: COBALT_HERON,
    kind: "agent",
    displayName: "Cobalt Heron",
    color: "#3e63dd",
    agent: {
      sessionId: "ses_cobalt01",
      client: { name: "claude-code", version: "2.4.0" },
      clientKind: "claudeCode",
      model: "claude-sonnet-4-5",
      reasoningEffort: "medium",
    },
  }),
  ActorSchema.parse({
    id: PERSON,
    kind: "person",
    displayName: "Kuru",
    color: "#46a758",
  }),
];

const px = (value: number) => ({ kind: "number", value, unit: "px" });
const text = (value: string) => ({ kind: "string", value });

const node = (input: Record<string, unknown>): Node =>
  NodeSchema.parse({ artboardId: "ab_billing01", ...input });

export const fixtureNodes = {
  card: node({
    id: "n_card0001",
    order: "a0",
    kind: "frame",
    name: "Billing card",
    props: {
      x: px(40),
      y: px(40),
      width: px(360),
      widthMode: text("fixed"),
      layout: text("flex"),
      direction: text("column"),
      gap: px(16),
      "md:gap": px(24),
      paddingTop: px(24),
      paddingRight: px(24),
      paddingBottom: px(24),
      paddingLeft: px(24),
      radius: px(12),
      fill: { kind: "token", variableId: "var_actionprimary" },
    },
    lastEditedBy: AMBER_FALCON,
    lastEditedRevision: 4,
  }),
  title: node({
    id: "n_title001",
    parentId: "n_card0001",
    order: "a0",
    kind: "text",
    name: "Title",
    props: {
      content: text("Upgrade your plan"),
      fontSize: px(18),
      fontWeight: { kind: "number", value: 600, unit: "none" },
      color: { kind: "color", value: "#1c1917" },
    },
    lastEditedBy: COBALT_HERON,
    lastEditedRevision: 3,
  }),
  upgrade: node({
    id: "n_upgrade1",
    parentId: "n_card0001",
    order: "a1",
    kind: "instance",
    name: "Upgrade button",
    instance: {
      componentId: "cmp_button01",
      props: { label: "Upgrade" },
    },
    props: { width: px(200) },
    lastEditedBy: AMBER_FALCON,
    lastEditedRevision: 5,
  }),
  cancel: node({
    id: "n_cancel01",
    parentId: "n_card0001",
    order: "a2",
    kind: "instance",
    name: "Cancel button",
    instance: {
      componentId: "cmp_button01",
      variants: { variant: "ghost" },
      props: { label: "Cancel" },
    },
  }),
  icon: node({
    id: "n_iconlead",
    parentId: "n_upgrade1",
    order: "a0",
    kind: "shape",
    name: "Arrow icon",
    slot: "leadingIcon",
    props: { shapeType: text("ellipse") },
  }),
  avatar: node({
    id: "n_avatar01",
    parentId: "n_card0001",
    order: "a3",
    kind: "image",
    name: "Avatar",
    props: {
      assetId: text("ast_avatar01"),
      objectFit: text("cover"),
      width: px(48),
      height: px(48),
    },
    lastEditedBy: PERSON,
  }),
} as const;

const allNodes: readonly Node[] = Object.values(fixtureNodes);

export function getFixtureActor(id: ActorId): Actor | undefined {
  return fixtureActors.find((actor) => actor.id === id);
}

export function getFixtureChildren(id: NodeId): readonly Node[] {
  return allNodes.filter((entry) => entry.parentId === id);
}

/** The hover text the fixture badge shows for an agent. */
export function fixtureActorDetail(actor: Actor): string {
  if (actor.agent === undefined) return actor.displayName;
  const { clientKind, client, model, reasoningEffort } = actor.agent;
  return `${actor.displayName}: ${clientKindLabel(clientKind)} ${client.version}, ${model}, ${reasoningEffort} reasoning effort`;
}

/** A stand-in for the presence feature's actor badge. */
export function renderFixtureActor(actor: Actor): ReactNode {
  return (
    <span
      data-testid="actor-badge"
      title={fixtureActorDetail(actor)}
      className="inline-flex min-w-0 items-center gap-1"
    >
      <span
        aria-hidden="true"
        className="size-2 shrink-0 rounded-full"
        style={{ background: actor.color }}
      />
      <span className="truncate">{actor.displayName}</span>
    </span>
  );
}
