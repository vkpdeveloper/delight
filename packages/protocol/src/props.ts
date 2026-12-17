// Mirrors crates/protocol/src/props.rs: node property keys and values.
//
// A node's visual state is a map from property key to property value. A key
// is a registered property name, optionally prefixed with a responsive
// breakpoint (`md:gap` applies from the `md` breakpoint up). A value is a
// literal or a token binding. The registry itself (PROPERTIES, BREAKPOINTS,
// ALLOWED_TAGS) is in properties.ts.

import { z } from "zod";
import { VariableIdSchema } from "./ids";

/** A property key such as `gap`, `fill` or `md:paddingLeft`. */
export const PropKeySchema = z.string();
export type PropKey = z.infer<typeof PropKeySchema>;

/** Units for numeric values. `none` is a plain number. */
export const UnitSchema = z.enum([
  "none",
  "px",
  "rem",
  "em",
  "percent",
  "deg",
  "ms",
]);
export type Unit = z.infer<typeof UnitSchema>;

export const NumberValueSchema = z.object({
  value: z.number(),
  unit: UnitSchema,
});
export type NumberValue = z.infer<typeof NumberValueSchema>;

export const StringValueSchema = z.object({
  value: z.string(),
});
export type StringValue = z.infer<typeof StringValueSchema>;

export const BoolValueSchema = z.object({
  value: z.boolean(),
});
export type BoolValue = z.infer<typeof BoolValueSchema>;

/** A CSS color: `#rrggbb`, `#rrggbbaa` or `oklch(L C H / A)`. */
export const ColorValueSchema = z.object({
  value: z.string(),
});
export type ColorValue = z.infer<typeof ColorValueSchema>;

/** A binding to a variable by ID. The value resolves per mode. */
export const TokenRefSchema = z.object({
  variableId: VariableIdSchema,
});
export type TokenRef = z.infer<typeof TokenRefSchema>;

/**
 * One box shadow. `color` is a CSS color. To use tokens, bind the whole shadow
 * to a `shadow` variable, or bind just its color with `colorToken`.
 */
export const ShadowSchema = z.object({
  x: z.number(),
  y: z.number(),
  blur: z.number(),
  spread: z.number(),
  /**
   * The literal color. When `colorToken` is set, this is the fallback used
   * where the variable can't be resolved, and writers keep it equal to the
   * variable's value in its collection's default mode.
   */
  color: z.string(),
  /** Binds the color to a `color` variable, resolved per mode. */
  colorToken: TokenRefSchema.optional(),
  inset: z.boolean().default(false),
});
export type Shadow = z.infer<typeof ShadowSchema>;

export const ShadowsValueSchema = z.object({
  value: z.array(ShadowSchema),
});
export type ShadowsValue = z.infer<typeof ShadowsValueSchema>;

/** A property value: a literal or a token binding, tagged by `kind`. */
export const PropValueSchema = z.discriminatedUnion("kind", [
  NumberValueSchema.extend({ kind: z.literal("number") }),
  StringValueSchema.extend({ kind: z.literal("string") }),
  BoolValueSchema.extend({ kind: z.literal("bool") }),
  ColorValueSchema.extend({ kind: z.literal("color") }),
  ShadowsValueSchema.extend({ kind: z.literal("shadows") }),
  TokenRefSchema.extend({ kind: z.literal("token") }),
]);
export type PropValue = z.infer<typeof PropValueSchema>;

/** The kind of a property value. */
export const ValueKindSchema = z.enum([
  "number",
  "string",
  "bool",
  "color",
  "shadows",
  "token",
]);
export type ValueKind = z.infer<typeof ValueKindSchema>;

/** The type of a variable. */
export const VariableTypeSchema = z.enum([
  "color",
  "dimension",
  "number",
  "string",
  "boolean",
  "fontFamily",
  "fontWeight",
  "typography",
  "shadow",
]);
export type VariableType = z.infer<typeof VariableTypeSchema>;

/** Which part of the inspector a property belongs to. */
export const PropGroupSchema = z.enum([
  "geometry",
  "layout",
  "appearance",
  "text",
  "image",
  "semantics",
]);
export type PropGroup = z.infer<typeof PropGroupSchema>;
