// Fixture data for tests and the dev pages: a small project library with
// primitive, semantic and component tokens in two modes, three components
// and a few assets. IDs follow the contract format.

import type {
  Asset,
  ComponentDefinition,
  Library,
  Variable,
  VariableCollection,
  VariableValue,
} from "@delight/protocol";
import type { ArtboardSummary } from "./types";

export const PRIMITIVES = "col_primitives";
export const COLOR = "col_semantics";
export const FOUNDATION = "col_foundation";

export const VALUE_MODE = "mode_valuemode";
export const LIGHT = "mode_lightmode";
export const DARK = "mode_darkmode";
export const FOUNDATION_MODE = "mode_foundation";

export const collections: VariableCollection[] = [
  {
    id: PRIMITIVES,
    name: "Primitives",
    modes: [{ id: VALUE_MODE, name: "Value" }],
    defaultModeId: VALUE_MODE,
    order: "a0",
  },
  {
    id: COLOR,
    name: "Color",
    modes: [
      { id: LIGHT, name: "Light" },
      { id: DARK, name: "Dark" },
    ],
    defaultModeId: LIGHT,
    order: "a1",
  },
  {
    id: FOUNDATION,
    name: "Foundation",
    modes: [{ id: FOUNDATION_MODE, name: "Value" }],
    defaultModeId: FOUNDATION_MODE,
    order: "a2",
  },
];

function variable(
  fields: Pick<Variable, "id" | "collectionId" | "name" | "type" | "tier"> & {
    values: Record<string, VariableValue>;
    cssName?: string;
  },
): Variable {
  return {
    cssName: `--${fields.name.replaceAll(".", "-")}`,
    description: "",
    revision: 1,
    ...fields,
  };
}

const color = (value: string): VariableValue => ({ kind: "color", value });
const alias = (variableId: string): VariableValue => ({
  kind: "alias",
  variableId,
});

export const variables: Variable[] = [
  // Primitives.
  ...(
    [
      ["var_indigo300", "indigo.300", "#a5b4fc"],
      ["var_indigo400", "indigo.400", "#818cf8"],
      ["var_indigo600", "indigo.600", "#4f46e5"],
      ["var_neutral000", "neutral.0", "#ffffff"],
      ["var_neutral950", "neutral.950", "#0a0a0a"],
    ] as const
  ).map(([id, name, hex]) =>
    variable({
      id,
      collectionId: PRIMITIVES,
      name,
      type: "color",
      tier: "primitive",
      values: { [VALUE_MODE]: color(hex) },
    }),
  ),
  // Semantic tokens.
  variable({
    id: "var_actionprimary",
    collectionId: COLOR,
    name: "action.primary",
    type: "color",
    tier: "semantic",
    values: { [LIGHT]: alias("var_indigo600"), [DARK]: alias("var_indigo400") },
  }),
  variable({
    id: "var_actiononprimary",
    collectionId: COLOR,
    name: "action.on-primary",
    type: "color",
    tier: "semantic",
    values: {
      [LIGHT]: alias("var_neutral000"),
      [DARK]: alias("var_neutral950"),
    },
  }),
  variable({
    id: "var_surfacedefault",
    collectionId: COLOR,
    name: "surface.default",
    type: "color",
    tier: "semantic",
    cssName: "--background",
    values: {
      [LIGHT]: alias("var_neutral000"),
      [DARK]: alias("var_neutral950"),
    },
  }),
  // Component tokens.
  variable({
    id: "var_buttonprimaryfill",
    collectionId: COLOR,
    name: "button.primary.fill",
    type: "color",
    tier: "component",
    values: {
      [LIGHT]: alias("var_actionprimary"),
      [DARK]: alias("var_actionprimary"),
    },
  }),
  variable({
    id: "var_buttonprimarylabel",
    collectionId: COLOR,
    name: "button.primary.label",
    type: "color",
    tier: "component",
    values: {
      [LIGHT]: alias("var_actiononprimary"),
      [DARK]: alias("var_actiononprimary"),
    },
  }),
  // Foundation: every other type.
  variable({
    id: "var_space2",
    collectionId: FOUNDATION,
    name: "space.2",
    type: "dimension",
    tier: "primitive",
    values: { [FOUNDATION_MODE]: { kind: "dimension", value: 8, unit: "px" } },
  }),
  variable({
    id: "var_radiusmd",
    collectionId: FOUNDATION,
    name: "radius.md",
    type: "dimension",
    tier: "primitive",
    values: { [FOUNDATION_MODE]: { kind: "dimension", value: 6, unit: "px" } },
  }),
  variable({
    id: "var_textbodysize",
    collectionId: FOUNDATION,
    name: "text.body.size",
    type: "dimension",
    tier: "primitive",
    values: { [FOUNDATION_MODE]: { kind: "dimension", value: 14, unit: "px" } },
  }),
  variable({
    id: "var_opacitydisabled",
    collectionId: FOUNDATION,
    name: "opacity.disabled",
    type: "number",
    tier: "primitive",
    values: { [FOUNDATION_MODE]: { kind: "number", value: 0.5, unit: "none" } },
  }),
  variable({
    id: "var_motionenabled",
    collectionId: FOUNDATION,
    name: "motion.enabled",
    type: "boolean",
    tier: "primitive",
    values: { [FOUNDATION_MODE]: { kind: "boolean", value: true } },
  }),
  variable({
    id: "var_labelcta",
    collectionId: FOUNDATION,
    name: "label.cta",
    type: "string",
    tier: "semantic",
    values: { [FOUNDATION_MODE]: { kind: "string", value: "Pay now" } },
  }),
  variable({
    id: "var_fontsans",
    collectionId: FOUNDATION,
    name: "font.sans",
    type: "fontFamily",
    tier: "primitive",
    values: { [FOUNDATION_MODE]: { kind: "fontFamily", value: "Inter" } },
  }),
  variable({
    id: "var_fontbrand",
    collectionId: FOUNDATION,
    name: "font.brand",
    type: "fontFamily",
    tier: "primitive",
    values: {
      [FOUNDATION_MODE]: { kind: "fontFamily", value: "Atlas Grotesk" },
    },
  }),
  variable({
    id: "var_fontdisplay",
    collectionId: FOUNDATION,
    name: "font.display",
    type: "fontFamily",
    tier: "primitive",
    values: {
      [FOUNDATION_MODE]: { kind: "fontFamily", value: "Halcyon Serif" },
    },
  }),
  variable({
    id: "var_weightmedium",
    collectionId: FOUNDATION,
    name: "weight.medium",
    type: "fontWeight",
    tier: "primitive",
    values: {
      [FOUNDATION_MODE]: { kind: "fontWeight", value: 500, unit: "none" },
    },
  }),
  variable({
    id: "var_typebody",
    collectionId: FOUNDATION,
    name: "type.body",
    type: "typography",
    tier: "semantic",
    values: {
      [FOUNDATION_MODE]: {
        kind: "typography",
        fontFamily: { kind: "token", variableId: "var_fontsans" },
        fontWeight: { kind: "number", value: 400, unit: "none" },
        fontSize: { kind: "token", variableId: "var_textbodysize" },
        lineHeight: { kind: "number", value: 20, unit: "px" },
        letterSpacing: { kind: "number", value: 0, unit: "em" },
      },
    },
  }),
  variable({
    id: "var_shadowraised",
    collectionId: FOUNDATION,
    name: "shadow.raised",
    type: "shadow",
    tier: "primitive",
    values: {
      [FOUNDATION_MODE]: {
        kind: "shadow",
        value: [
          {
            x: 0,
            y: 1,
            blur: 2,
            spread: 0,
            color: "#1c1b1914",
            inset: false,
          },
        ],
      },
    },
  }),
];

export const BUTTON = "cmp_button0001";
export const CARD = "cmp_card00001";
export const INPUT = "cmp_input0001";

export const components: ComponentDefinition[] = [
  {
    id: BUTTON,
    name: "Button",
    description: "Triggers an action.",
    source: {
      registryItem: "@shadcn/button",
      foundation: "base-ui",
      pinnedVersion: "3.4.0",
      localRevision: 2,
    },
    properties: [
      {
        name: "label",
        type: "string",
        defaultValue: "Button",
        required: true,
        options: [],
        description: "The visible text.",
      },
      {
        name: "disabled",
        type: "boolean",
        defaultValue: false,
        required: false,
        options: [],
        description: "",
      },
      {
        name: "loading",
        type: "boolean",
        defaultValue: false,
        required: false,
        options: [],
        description: "",
      },
    ],
    variants: [
      {
        name: "variant",
        defaultOption: "primary",
        options: [
          {
            name: "primary",
            classes: "bg-button-primary-fill text-button-primary-label",
          },
          {
            name: "secondary",
            classes: "bg-secondary text-secondary-foreground",
          },
          { name: "destructive", classes: "bg-destructive text-white" },
          { name: "ghost", classes: "hover:bg-accent" },
        ],
      },
      {
        name: "size",
        defaultOption: "md",
        options: [
          { name: "sm", classes: "h-8 px-3 text-sm" },
          { name: "md", classes: "h-9 px-4 text-sm" },
          { name: "lg", classes: "h-10 px-6 text-base" },
        ],
      },
    ],
    slots: [
      { name: "leadingIcon", required: false, allowedComponents: [] },
      { name: "trailingIcon", required: false, allowedComponents: [] },
    ],
    states: ["hover", "focus-visible", "pressed", "disabled", "loading"],
    baseClasses: "inline-flex items-center gap-2 rounded-md font-medium",
    tsx: "<button className={cn(base, variants)}>{label}</button>",
    overrideRules: { allowed: ["width"], reserved: ["fill"] },
    specimenArtboardId: "ab_buttonspecimen",
    protected: true,
    revision: 4,
  },
  {
    id: CARD,
    name: "Card",
    description: "Groups related content.",
    source: { registryItem: "@shadcn/card", localRevision: 0 },
    properties: [],
    variants: [],
    slots: [{ name: "children", required: true, allowedComponents: [] }],
    states: [],
    baseClasses: "rounded-xl border bg-card text-card-foreground",
    tsx: "<div className={base}>{children}</div>",
    overrideRules: { allowed: ["width", "height"], reserved: [] },
    protected: false,
    revision: 1,
  },
  {
    id: INPUT,
    name: "Input",
    description: "A single line of text.",
    source: {
      registryItem: "@shadcn/input",
      foundation: "base-ui",
      localRevision: 0,
    },
    properties: [
      {
        name: "placeholder",
        type: "string",
        defaultValue: "",
        required: false,
        options: [],
        description: "",
      },
    ],
    variants: [
      {
        name: "size",
        defaultOption: "md",
        options: [
          { name: "sm", classes: "h-8 text-sm" },
          { name: "md", classes: "h-9 text-sm" },
        ],
      },
    ],
    slots: [],
    states: ["focus-visible", "disabled"],
    baseClasses: "rounded-md border bg-transparent px-3",
    tsx: "<input className={cn(base, variants)} />",
    overrideRules: { allowed: ["width"], reserved: [] },
    protected: false,
    revision: 1,
  },
];

export const assets: Asset[] = [
  {
    id: "ast_heroimage",
    name: "Hero photo",
    kind: "image",
    mime: "image/jpeg",
    sha256: "a".repeat(64),
    bytes: 482_133,
    width: 1600,
    height: 900,
    license: "redistributable",
  },
  {
    id: "ast_interfont",
    name: "Inter",
    kind: "font",
    mime: "font/woff2",
    sha256: "b".repeat(64),
    bytes: 98_400,
    license: "redistributable",
  },
  {
    id: "ast_atlasfont",
    name: "Atlas Grotesk",
    kind: "font",
    mime: "font/woff2",
    sha256: "c".repeat(64),
    bytes: 120_512,
    license: "restricted",
    fallbackFamily: "Inter",
  },
  {
    id: "ast_mysteryfont",
    name: "Mystery Sans",
    kind: "font",
    mime: "font/woff2",
    sha256: "d".repeat(64),
    bytes: 64_000,
    license: "unknown",
  },
];

/** The whole fixture library. Each call returns a fresh copy. */
export function fixtureLibrary(): Library {
  return structuredClone({
    revision: 12,
    collections,
    variables,
    components,
    assets,
  });
}

export const fixtureArtboards: ArtboardSummary[] = [
  {
    id: "ab_checkoutlight",
    name: "Checkout / Light",
    modes: { [COLOR]: LIGHT },
  },
  { id: "ab_checkoutdark", name: "Checkout / Dark", modes: { [COLOR]: DARK } },
  { id: "ab_settingspage", name: "Settings", modes: {} },
  { id: "ab_buttonspecimen", name: "Button specimen", modes: {} },
];
