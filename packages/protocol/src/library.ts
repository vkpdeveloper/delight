// Mirrors crates/protocol/src/library.rs: variables, collections and modes,
// component definitions and assets. The project owns all of it.

import { z } from "zod";
import {
  ArtboardIdSchema,
  AssetIdSchema,
  CollectionIdSchema,
  ComponentIdSchema,
  ModeIdSchema,
  RevisionSchema,
  UintSchema,
  VariableIdSchema,
} from "./ids";
import { ScalarValueSchema } from "./model";
import {
  BoolValueSchema,
  ColorValueSchema,
  NumberValueSchema,
  PropKeySchema,
  PropValueSchema,
  ShadowsValueSchema,
  StringValueSchema,
  TokenRefSchema,
  VariableTypeSchema,
} from "./props";

export const ModeSchema = z.object({
  id: ModeIdSchema,
  name: z.string(),
});
export type Mode = z.infer<typeof ModeSchema>;

/** Variables that share a set of modes, such as Color (Light, Dark). */
export const VariableCollectionSchema = z.object({
  id: CollectionIdSchema,
  name: z.string(),
  modes: z.array(ModeSchema),
  defaultModeId: ModeIdSchema,
  order: z.string(),
});
export type VariableCollection = z.infer<typeof VariableCollectionSchema>;

/** Where a variable sits in the token chain. */
export const VariableTierSchema = z.enum([
  "primitive",
  "semantic",
  "component",
]);
export type VariableTier = z.infer<typeof VariableTierSchema>;

/** A typography style. Each field is a literal or a token binding. */
export const TypographySchema = z.object({
  fontFamily: PropValueSchema,
  fontWeight: PropValueSchema,
  fontSize: PropValueSchema,
  lineHeight: PropValueSchema,
  letterSpacing: PropValueSchema,
});
export type Typography = z.infer<typeof TypographySchema>;

/**
 * A variable's value in one mode: a literal of the variable's type, or an
 * alias to another variable of the same type. Tagged by `kind`.
 */
export const VariableValueSchema = z.discriminatedUnion("kind", [
  TokenRefSchema.extend({ kind: z.literal("alias") }),
  ColorValueSchema.extend({ kind: z.literal("color") }),
  NumberValueSchema.extend({ kind: z.literal("dimension") }),
  NumberValueSchema.extend({ kind: z.literal("number") }),
  StringValueSchema.extend({ kind: z.literal("string") }),
  BoolValueSchema.extend({ kind: z.literal("boolean") }),
  StringValueSchema.extend({ kind: z.literal("fontFamily") }),
  NumberValueSchema.extend({ kind: z.literal("fontWeight") }),
  TypographySchema.extend({ kind: z.literal("typography") }),
  ShadowsValueSchema.extend({ kind: z.literal("shadow") }),
]);
export type VariableValue = z.infer<typeof VariableValueSchema>;

/** A typed value per mode. Tokens are variables. */
export const VariableSchema = z.object({
  id: VariableIdSchema,
  collectionId: CollectionIdSchema,
  /** Dot path such as `indigo.600` or `action.primary`. */
  name: z.string(),
  type: VariableTypeSchema,
  tier: VariableTierSchema,
  /** Value per mode of the collection. Every mode has a value. */
  values: z.record(ModeIdSchema, VariableValueSchema),
  /** The public CSS custom property, such as `--primary`. */
  cssName: z.string(),
  description: z.string().default(""),
  revision: RevisionSchema,
});
export type Variable = z.infer<typeof VariableSchema>;

/** Where a component's source comes from. */
export const ComponentSourceSchema = z.object({
  /** The registry item it came from, such as `@shadcn/button`. */
  registryItem: z.string().optional(),
  /** The interactive primitive library, such as `base-ui`. */
  foundation: z.string().optional(),
  /** The pinned upstream source version. */
  pinnedVersion: z.string().optional(),
  /** Local edits since the pinned version. */
  localRevision: UintSchema,
});
export type ComponentSource = z.infer<typeof ComponentSourceSchema>;

export const ComponentPropTypeSchema = z.enum([
  "string",
  "number",
  "boolean",
  "enum",
]);
export type ComponentPropType = z.infer<typeof ComponentPropTypeSchema>;

/** A declared, typed component property such as `label` or `disabled`. */
export const ComponentPropertySchema = z.object({
  name: z.string(),
  type: ComponentPropTypeSchema,
  defaultValue: ScalarValueSchema.optional(),
  required: z.boolean().default(false),
  /** Allowed values when `type` is `enum`. */
  options: z.array(z.string()).default([]),
  description: z.string().default(""),
});
export type ComponentProperty = z.infer<typeof ComponentPropertySchema>;

/** One option of a variant axis, with its complete static class string. */
export const VariantOptionSchema = z.object({
  name: z.string(),
  classes: z.string(),
});
export type VariantOption = z.infer<typeof VariantOptionSchema>;

/** A variant axis such as `variant` or `size`. */
export const VariantAxisSchema = z.object({
  name: z.string(),
  options: z.array(VariantOptionSchema),
  defaultOption: z.string(),
});
export type VariantAxis = z.infer<typeof VariantAxisSchema>;

/** The slot that children written plainly inside an instance fill. */
export const DEFAULT_SLOT = "children";

/** A named slot, such as a leading icon. */
export const SlotDefinitionSchema = z.object({
  name: z.string(),
  required: z.boolean().default(false),
  /** Components allowed in the slot. Empty means any. */
  allowedComponents: z.array(ComponentIdSchema).default([]),
});
export type SlotDefinition = z.infer<typeof SlotDefinitionSchema>;

/** Which instance properties page authors may override. */
export const OverrideRulesSchema = z.object({
  /** Keys an instance may set locally, such as `width`. */
  allowed: z.array(PropKeySchema).default([]),
  /** Keys reserved for variants; setting one locally is `no-restyle`. */
  reserved: z.array(PropKeySchema).default([]),
});
export type OverrideRules = z.infer<typeof OverrideRulesSchema>;

/** A component definition owned by the project. */
export const ComponentDefinitionSchema = z.object({
  id: ComponentIdSchema,
  /** The JSX name agents write, such as `Button` or `CardHeader`. */
  name: z.string(),
  description: z.string().default(""),
  source: ComponentSourceSchema,
  properties: z.array(ComponentPropertySchema).default([]),
  variants: z.array(VariantAxisSchema).default([]),
  slots: z.array(SlotDefinitionSchema).default([]),
  /** Example states shown in the specimen, such as `hover`. */
  states: z.array(z.string()).default([]),
  /** Classes every instance gets before variant classes. */
  baseClasses: z.string().default(""),
  /** The component's TSX source, with project token references. */
  tsx: z.string(),
  overrideRules: OverrideRulesSchema,
  specimenArtboardId: ArtboardIdSchema.optional(),
  /** Protected definitions need a replacement before they can be deleted. */
  protected: z.boolean().default(false),
  revision: RevisionSchema,
});
export type ComponentDefinition = z.infer<typeof ComponentDefinitionSchema>;

export const AssetKindSchema = z.enum(["image", "font"]);
export type AssetKind = z.infer<typeof AssetKindSchema>;

/** Whether an asset may be embedded in exports and copies. */
export const AssetLicenseSchema = z.enum([
  "redistributable",
  "restricted",
  "unknown",
]);
export type AssetLicense = z.infer<typeof AssetLicenseSchema>;

/** An image or font, deduplicated by content hash. */
export const AssetSchema = z.object({
  id: AssetIdSchema,
  name: z.string(),
  kind: AssetKindSchema,
  mime: z.string(),
  /** Lowercase hex SHA-256 of the content. */
  sha256: z.string(),
  bytes: UintSchema,
  width: UintSchema.optional(),
  height: UintSchema.optional(),
  license: AssetLicenseSchema,
  /** For fonts that cannot be embedded, the family used instead. */
  fallbackFamily: z.string().optional(),
});
export type Asset = z.infer<typeof AssetSchema>;

/** The whole library at one revision. */
export const LibrarySchema = z.object({
  revision: RevisionSchema,
  collections: z.array(VariableCollectionSchema),
  variables: z.array(VariableSchema),
  components: z.array(ComponentDefinitionSchema),
  assets: z.array(AssetSchema),
});
export type Library = z.infer<typeof LibrarySchema>;
