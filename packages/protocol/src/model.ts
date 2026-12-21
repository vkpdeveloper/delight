// Mirrors crates/protocol/src/model.rs: project, pages, artboards and nodes.
//
// The tree is stored flat. Each node names its artboard and its parent
// (absent for a direct child of the artboard) and carries an `order` key.
// Siblings sort by `order` compared as byte strings. Order keys are
// fractional indexes chosen by the runtime; clients say where to insert with
// a Position and never invent order keys.

import { z } from "zod";
import {
  ActorIdSchema,
  ArtboardIdSchema,
  CollectionIdSchema,
  ComponentIdSchema,
  GenerationSchema,
  ModeIdSchema,
  NodeIdSchema,
  PageIdSchema,
  ProjectIdSchema,
  RevisionSchema,
  UintSchema,
} from "./ids";
import { PropKeySchema, PropValueSchema } from "./props";
import { FlowSchema, InteractionSchema } from "./prototype";

/** Project metadata. One project is one `.delight` file. */
export const ProjectSchema = z.object({
  id: ProjectIdSchema,
  name: z.string(),
  formatVersion: UintSchema,
  /** Advances when a checkpoint is restored. */
  generation: GenerationSchema,
  /** Revision of pages, artboard placement and project settings. */
  documentRevision: RevisionSchema,
  /** Revision of variables, components, assets and rules. */
  libraryRevision: RevisionSchema,
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type Project = z.infer<typeof ProjectSchema>;

/** A named canvas. */
export const PageSchema = z.object({
  id: PageIdSchema,
  name: z.string(),
  order: z.string(),
});
export type Page = z.infer<typeof PageSchema>;

/** A bounded design on a page, with its own revision. */
export const ArtboardSchema = z.object({
  id: ArtboardIdSchema,
  pageId: PageIdSchema,
  name: z.string(),
  order: z.string(),
  /** Position on the page canvas, in canvas pixels. Never exported. */
  x: z.number(),
  y: z.number(),
  /** Saved size. Previewing at another width never changes it. */
  width: z.number(),
  height: z.number(),
  revision: RevisionSchema,
  /** Mode chosen per collection; unlisted collections use their default. */
  modes: z.record(CollectionIdSchema, ModeIdSchema).default({}),
  locked: z.boolean().default(false),
  lastEditedBy: ActorIdSchema.optional(),
  /** Present when the artboard starts a prototype flow. */
  flow: FlowSchema.optional(),
});
export type Artboard = z.infer<typeof ArtboardSchema>;

/** What a node is. */
export const NodeKindSchema = z.enum([
  "frame",
  "group",
  "text",
  "shape",
  "image",
  "instance",
]);
export type NodeKind = z.infer<typeof NodeKindSchema>;

/** A scalar component property value. */
export const ScalarValueSchema = z.union([z.boolean(), z.number(), z.string()]);
export type ScalarValue = z.infer<typeof ScalarValueSchema>;

/** What makes a node a linked instance. */
export const InstanceDataSchema = z.object({
  componentId: ComponentIdSchema,
  /** Chosen option per variant axis, such as `variant: primary`. */
  variants: z.record(z.string(), z.string()).default({}),
  /** Values for declared component properties, such as `label`. */
  props: z.record(z.string(), ScalarValueSchema).default({}),
});
export type InstanceData = z.infer<typeof InstanceDataSchema>;

/** A layer. */
export const NodeSchema = z.object({
  id: NodeIdSchema,
  artboardId: ArtboardIdSchema,
  /** Absent for a direct child of the artboard. */
  parentId: NodeIdSchema.optional(),
  order: z.string(),
  kind: NodeKindSchema,
  name: z.string(),
  visible: z.boolean().default(true),
  locked: z.boolean().default(false),
  /** Visual properties; on an instance, local overrides. */
  props: z.record(PropKeySchema, PropValueSchema).default({}),
  /** Present exactly when `kind` is `instance`. */
  instance: InstanceDataSchema.optional(),
  /** When the parent is an instance, the slot this node fills. */
  slot: z.string().optional(),
  /** The actor whose committed write last changed this node. */
  lastEditedBy: ActorIdSchema.optional(),
  /** The artboard revision of that write. */
  lastEditedRevision: RevisionSchema.default(0),
  /**
   * How the layer responds in a prototype, in order. Left out when there are
   * none, so designs without prototypes serialize as they always have.
   */
  interactions: z.array(InteractionSchema).optional(),
});
export type Node = z.infer<typeof NodeSchema>;

/** A two-dimensional point in artboard coordinates. */
export const PointSchema = z.object({
  x: z.number(),
  y: z.number(),
});
export type Point = z.infer<typeof PointSchema>;

/** A rectangle in artboard coordinates. */
export const RectSchema = z.object({
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
});
export type Rect = z.infer<typeof RectSchema>;
