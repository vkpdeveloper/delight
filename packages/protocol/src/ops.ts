// Mirrors crates/protocol/src/ops.rs: edit operations.
//
// Every change to a project is a list of ops inside one WriteRequest,
// applied atomically: all ops commit together with their revisions, or none
// do. The MCP tools, the editor and the runtime's own jobs all go through
// this one write path.

import { z } from "zod";
import {
  ArtboardIdSchema,
  AssetIdSchema,
  CollectionIdSchema,
  ComponentIdSchema,
  ExceptionIdSchema,
  IssueIdSchema,
  ModeIdSchema,
  NodeIdSchema,
  PageIdSchema,
  UintSchema,
  VariableIdSchema,
} from "./ids";
import {
  AssetSchema,
  ComponentDefinitionSchema,
  VariableTierSchema,
  VariableValueSchema,
} from "./library";
import {
  InstanceDataSchema,
  NodeKindSchema,
  PointSchema,
  ScalarValueSchema,
} from "./model";
import { ExceptionScopeSchema, PolicySchema } from "./policy";
import { PropKeySchema, PropValueSchema, VariableTypeSchema } from "./props";
import { FlowSchema, InteractionSchema } from "./prototype";

export const IndexPositionSchema = z.object({
  index: UintSchema,
});
export type IndexPosition = z.infer<typeof IndexPositionSchema>;

export const SiblingPositionSchema = z.object({
  /** A node, artboard or page ID, matching what is being placed. */
  siblingId: z.string(),
});
export type SiblingPosition = z.infer<typeof SiblingPositionSchema>;

/** Where to put something among its new siblings. Tagged by `kind`. */
export const PositionSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("end") }),
  z.object({ kind: z.literal("start") }),
  IndexPositionSchema.extend({ kind: z.literal("index") }),
  SiblingPositionSchema.extend({ kind: z.literal("before") }),
  SiblingPositionSchema.extend({ kind: z.literal("after") }),
]);
export type Position = z.infer<typeof PositionSchema>;

/** A parent for nodes: an artboard, or a node inside it. */
export const ParentSchema = z.object({
  artboardId: ArtboardIdSchema,
  /** Absent to place directly in the artboard. */
  nodeId: NodeIdSchema.optional(),
});
export type Parent = z.infer<typeof ParentSchema>;

/** A node to create. New nodes are listed parents first. */
export const NewNodeSchema = z.object({
  /** Chosen by the client, or generated when absent. */
  id: NodeIdSchema.optional(),
  /** Another new node in the same op, or absent for the op's parent. */
  parentId: NodeIdSchema.optional(),
  kind: NodeKindSchema,
  name: z.string(),
  props: z.record(PropKeySchema, PropValueSchema).default({}),
  instance: InstanceDataSchema.optional(),
  slot: z.string().optional(),
  /** How the layer responds in a prototype. Left out when there are none. */
  interactions: z.array(InteractionSchema).optional(),
});
export type NewNode = z.infer<typeof NewNodeSchema>;

// ---- Node operations ----

export const InsertNodesSchema = z.object({
  parent: ParentSchema,
  position: PositionSchema,
  nodes: z.array(NewNodeSchema),
});
export type InsertNodes = z.infer<typeof InsertNodesSchema>;

/** Inserts markup written in the accepted TSX subset. */
export const InsertTsxSchema = z.object({
  parent: ParentSchema,
  position: PositionSchema,
  tsx: z.string(),
});
export type InsertTsx = z.infer<typeof InsertTsxSchema>;

/**
 * Sets and unsets properties and plain fields of one node. `interactions`
 * replaces the layer's whole list; an empty list removes them all.
 */
export const PatchNodeSchema = z.object({
  nodeId: NodeIdSchema,
  name: z.string().optional(),
  visible: z.boolean().optional(),
  locked: z.boolean().optional(),
  set: z.record(PropKeySchema, PropValueSchema).default({}),
  unset: z.array(PropKeySchema).default([]),
  interactions: z.array(InteractionSchema).optional(),
});
export type PatchNode = z.infer<typeof PatchNodeSchema>;

/** Reparents or reorders nodes, keeping their IDs, bindings and history. */
export const MoveNodesSchema = z.object({
  nodeIds: z.array(NodeIdSchema),
  parent: ParentSchema,
  position: PositionSchema,
});
export type MoveNodes = z.infer<typeof MoveNodesSchema>;

/** Wraps sibling nodes in a new parent placed where the first was. */
export const WrapNodesSchema = z.object({
  nodeIds: z.array(NodeIdSchema),
  wrapper: NewNodeSchema,
});
export type WrapNodes = z.infer<typeof WrapNodesSchema>;

/** Removes a frame or group and moves its children into its place. */
export const UnwrapNodeSchema = z.object({
  nodeId: NodeIdSchema,
});
export type UnwrapNode = z.infer<typeof UnwrapNodeSchema>;

/** Replaces a subtree with TSX; elements with `data-id` keep identity. */
export const ReplaceTsxSchema = z.object({
  nodeId: NodeIdSchema,
  tsx: z.string(),
});
export type ReplaceTsx = z.infer<typeof ReplaceTsxSchema>;

/** Deletes nodes and their descendants. */
export const DeleteNodesSchema = z.object({
  nodeIds: z.array(NodeIdSchema),
});
export type DeleteNodes = z.infer<typeof DeleteNodesSchema>;

/** Duplicates nodes with new IDs. Instances stay linked. */
export const DuplicateNodesSchema = z.object({
  nodeIds: z.array(NodeIdSchema),
  /** Defaults to the originals' parent, placed after them. */
  parent: ParentSchema.optional(),
  /** Offset for absolutely positioned copies. */
  offset: PointSchema.optional(),
});
export type DuplicateNodes = z.infer<typeof DuplicateNodesSchema>;

/** Changes an instance: variants, properties, a swap or a reset. */
export const SetInstanceSchema = z.object({
  nodeId: NodeIdSchema,
  /** Swaps to another compatible component. */
  componentId: ComponentIdSchema.optional(),
  variants: z.record(z.string(), z.string()).default({}),
  props: z.record(z.string(), ScalarValueSchema).default({}),
  /** Override keys to remove. */
  reset: z.array(PropKeySchema).default([]),
  /** Removes every override. */
  resetAll: z.boolean().default(false),
});
export type SetInstance = z.infer<typeof SetInstanceSchema>;

/** Replaces token bindings with their current resolved values. */
export const UnbindPropsSchema = z.object({
  nodeId: NodeIdSchema,
  keys: z.array(PropKeySchema),
});
export type UnbindProps = z.infer<typeof UnbindPropsSchema>;

// ---- Artboard operations ----

export const CreateArtboardSchema = z.object({
  id: ArtboardIdSchema.optional(),
  pageId: PageIdSchema,
  name: z.string(),
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  modes: z.record(CollectionIdSchema, ModeIdSchema).default({}),
});
export type CreateArtboard = z.infer<typeof CreateArtboardSchema>;

/** Changes artboard fields. Absent fields stay as they are. */
export const UpdateArtboardSchema = z.object({
  artboardId: ArtboardIdSchema,
  name: z.string().optional(),
  x: z.number().optional(),
  y: z.number().optional(),
  width: z.number().optional(),
  height: z.number().optional(),
  /** Replaces the whole mode selection. */
  modes: z.record(CollectionIdSchema, ModeIdSchema).optional(),
  locked: z.boolean().optional(),
  /** Makes the artboard the start of a prototype flow, or renames it. */
  flow: FlowSchema.optional(),
  /** Makes the artboard an ordinary screen again. Left out when false. */
  removeFlow: z.boolean().optional(),
});
export type UpdateArtboard = z.infer<typeof UpdateArtboardSchema>;

/** Moves an artboard to another page or position. */
export const MoveArtboardSchema = z.object({
  artboardId: ArtboardIdSchema,
  pageId: PageIdSchema,
  position: PositionSchema,
});
export type MoveArtboard = z.infer<typeof MoveArtboardSchema>;

/** Duplicates an artboard with new node IDs. */
export const DuplicateArtboardSchema = z.object({
  artboardId: ArtboardIdSchema,
  id: ArtboardIdSchema.optional(),
  /** Defaults to the same page. */
  pageId: PageIdSchema.optional(),
  name: z.string().optional(),
  /** Defaults to beside the original. */
  x: z.number().optional(),
  y: z.number().optional(),
});
export type DuplicateArtboard = z.infer<typeof DuplicateArtboardSchema>;

export const DeleteArtboardSchema = z.object({
  artboardId: ArtboardIdSchema,
});
export type DeleteArtboard = z.infer<typeof DeleteArtboardSchema>;

// ---- Page and project operations ----

export const CreatePageSchema = z.object({
  id: PageIdSchema.optional(),
  name: z.string(),
  position: PositionSchema,
});
export type CreatePage = z.infer<typeof CreatePageSchema>;

export const RenamePageSchema = z.object({
  pageId: PageIdSchema,
  name: z.string(),
});
export type RenamePage = z.infer<typeof RenamePageSchema>;

export const MovePageSchema = z.object({
  pageId: PageIdSchema,
  position: PositionSchema,
});
export type MovePage = z.infer<typeof MovePageSchema>;

/** Duplicates a page with new IDs for the page, its artboards and nodes. */
export const DuplicatePageSchema = z.object({
  pageId: PageIdSchema,
  id: PageIdSchema.optional(),
  name: z.string().optional(),
});
export type DuplicatePage = z.infer<typeof DuplicatePageSchema>;

/** Deletes a page and its artboards. Use a dry run first. */
export const DeletePageSchema = z.object({
  pageId: PageIdSchema,
});
export type DeletePage = z.infer<typeof DeletePageSchema>;

export const RenameProjectSchema = z.object({
  name: z.string(),
});
export type RenameProject = z.infer<typeof RenameProjectSchema>;

// ---- Variable operations ----

export const NewModeSchema = z.object({
  id: ModeIdSchema.optional(),
  name: z.string(),
});
export type NewMode = z.infer<typeof NewModeSchema>;

/** Creates a collection. The first mode is the default. */
export const CreateCollectionSchema = z.object({
  id: CollectionIdSchema.optional(),
  name: z.string(),
  modes: z.array(NewModeSchema),
});
export type CreateCollection = z.infer<typeof CreateCollectionSchema>;

export const UpdateCollectionSchema = z.object({
  collectionId: CollectionIdSchema,
  name: z.string().optional(),
  defaultModeId: ModeIdSchema.optional(),
});
export type UpdateCollection = z.infer<typeof UpdateCollectionSchema>;

export const DeleteCollectionSchema = z.object({
  collectionId: CollectionIdSchema,
});
export type DeleteCollection = z.infer<typeof DeleteCollectionSchema>;

/** Adds a mode; every variable gets the default mode's value for it. */
export const AddModeSchema = z.object({
  collectionId: CollectionIdSchema,
  mode: NewModeSchema,
});
export type AddMode = z.infer<typeof AddModeSchema>;

export const RenameModeSchema = z.object({
  collectionId: CollectionIdSchema,
  modeId: ModeIdSchema,
  name: z.string(),
});
export type RenameMode = z.infer<typeof RenameModeSchema>;

export const RemoveModeSchema = z.object({
  collectionId: CollectionIdSchema,
  modeId: ModeIdSchema,
});
export type RemoveMode = z.infer<typeof RemoveModeSchema>;

export const CreateVariableSchema = z.object({
  id: VariableIdSchema.optional(),
  collectionId: CollectionIdSchema,
  name: z.string(),
  type: VariableTypeSchema,
  tier: VariableTierSchema,
  values: z.record(ModeIdSchema, VariableValueSchema),
  /** Derived from the name when absent. */
  cssName: z.string().optional(),
  description: z.string().default(""),
});
export type CreateVariable = z.infer<typeof CreateVariableSchema>;

/** Renames a variable or sets values per mode. */
export const UpdateVariableSchema = z.object({
  variableId: VariableIdSchema,
  name: z.string().optional(),
  cssName: z.string().optional(),
  description: z.string().optional(),
  values: z.record(ModeIdSchema, VariableValueSchema).default({}),
});
export type UpdateVariable = z.infer<typeof UpdateVariableSchema>;

export const DuplicateVariableSchema = z.object({
  variableId: VariableIdSchema,
  id: VariableIdSchema.optional(),
  name: z.string(),
});
export type DuplicateVariable = z.infer<typeof DuplicateVariableSchema>;

/** Deletes a variable. A referenced variable needs a replacement. */
export const DeleteVariableSchema = z.object({
  variableId: VariableIdSchema,
  replacement: VariableIdSchema.optional(),
});
export type DeleteVariable = z.infer<typeof DeleteVariableSchema>;

/** Moves every binding and alias from one variable to another. */
export const ReplaceVariableSchema = z.object({
  from: VariableIdSchema,
  to: VariableIdSchema,
  /** Empty means the whole project. */
  artboardIds: z.array(ArtboardIdSchema).default([]),
});
export type ReplaceVariable = z.infer<typeof ReplaceVariableSchema>;

// ---- Component operations ----

export const CreateComponentSchema = z.object({
  /** `revision` is ignored and set by the runtime. */
  definition: ComponentDefinitionSchema,
});
export type CreateComponent = z.infer<typeof CreateComponentSchema>;

/** How existing instances follow a breaking definition change. */
export const ComponentMigrationSchema = z.object({
  /** Per axis, old option name to new option name. */
  variantOptions: z
    .record(z.string(), z.record(z.string(), z.string()))
    .default({}),
  /** Values for newly required properties. */
  propertyValues: z.record(z.string(), ScalarValueSchema).default({}),
});
export type ComponentMigration = z.infer<typeof ComponentMigrationSchema>;

/** Replaces a definition; breaking changes need a migration. */
export const UpdateComponentSchema = z.object({
  definition: ComponentDefinitionSchema,
  migration: ComponentMigrationSchema.optional(),
});
export type UpdateComponent = z.infer<typeof UpdateComponentSchema>;

/** Deletes a definition; protected or used ones need a replacement. */
export const DeleteComponentSchema = z.object({
  componentId: ComponentIdSchema,
  replacement: ComponentIdSchema.optional(),
});
export type DeleteComponent = z.infer<typeof DeleteComponentSchema>;

// ---- Asset and policy operations ----

/** Registers an asset whose bytes were already uploaded to the runtime. */
export const AddAssetSchema = z.object({
  asset: AssetSchema,
});
export type AddAsset = z.infer<typeof AddAssetSchema>;

export const RenameAssetSchema = z.object({
  assetId: AssetIdSchema,
  name: z.string(),
});
export type RenameAsset = z.infer<typeof RenameAssetSchema>;

export const DeleteAssetSchema = z.object({
  assetId: AssetIdSchema,
});
export type DeleteAsset = z.infer<typeof DeleteAssetSchema>;

/** Replaces the project policy. Maintainers only. */
export const SetPolicySchema = z.object({
  policy: PolicySchema,
});
export type SetPolicy = z.infer<typeof SetPolicySchema>;

/** Records an exception to a rule with its scope and reason. */
export const RecordExceptionSchema = z.object({
  id: ExceptionIdSchema.optional(),
  rule: z.string(),
  scope: ExceptionScopeSchema,
  reason: z.string(),
  /** The finding that prompted it, if any. */
  issueId: IssueIdSchema.optional(),
});
export type RecordException = z.infer<typeof RecordExceptionSchema>;

export const RemoveExceptionSchema = z.object({
  exceptionId: ExceptionIdSchema,
});
export type RemoveException = z.infer<typeof RemoveExceptionSchema>;

/** One edit operation, tagged by `op`. */
export const OpSchema = z.discriminatedUnion("op", [
  // Nodes.
  InsertNodesSchema.extend({ op: z.literal("insertNodes") }),
  InsertTsxSchema.extend({ op: z.literal("insertTsx") }),
  PatchNodeSchema.extend({ op: z.literal("patchNode") }),
  MoveNodesSchema.extend({ op: z.literal("moveNodes") }),
  WrapNodesSchema.extend({ op: z.literal("wrapNodes") }),
  UnwrapNodeSchema.extend({ op: z.literal("unwrapNode") }),
  ReplaceTsxSchema.extend({ op: z.literal("replaceTsx") }),
  DeleteNodesSchema.extend({ op: z.literal("deleteNodes") }),
  DuplicateNodesSchema.extend({ op: z.literal("duplicateNodes") }),
  SetInstanceSchema.extend({ op: z.literal("setInstance") }),
  UnbindPropsSchema.extend({ op: z.literal("unbindProps") }),
  // Artboards.
  CreateArtboardSchema.extend({ op: z.literal("createArtboard") }),
  UpdateArtboardSchema.extend({ op: z.literal("updateArtboard") }),
  MoveArtboardSchema.extend({ op: z.literal("moveArtboard") }),
  DuplicateArtboardSchema.extend({ op: z.literal("duplicateArtboard") }),
  DeleteArtboardSchema.extend({ op: z.literal("deleteArtboard") }),
  // Pages and the project.
  CreatePageSchema.extend({ op: z.literal("createPage") }),
  RenamePageSchema.extend({ op: z.literal("renamePage") }),
  MovePageSchema.extend({ op: z.literal("movePage") }),
  DuplicatePageSchema.extend({ op: z.literal("duplicatePage") }),
  DeletePageSchema.extend({ op: z.literal("deletePage") }),
  RenameProjectSchema.extend({ op: z.literal("renameProject") }),
  // Variables.
  CreateCollectionSchema.extend({ op: z.literal("createCollection") }),
  UpdateCollectionSchema.extend({ op: z.literal("updateCollection") }),
  DeleteCollectionSchema.extend({ op: z.literal("deleteCollection") }),
  AddModeSchema.extend({ op: z.literal("addMode") }),
  RenameModeSchema.extend({ op: z.literal("renameMode") }),
  RemoveModeSchema.extend({ op: z.literal("removeMode") }),
  CreateVariableSchema.extend({ op: z.literal("createVariable") }),
  UpdateVariableSchema.extend({ op: z.literal("updateVariable") }),
  DuplicateVariableSchema.extend({ op: z.literal("duplicateVariable") }),
  DeleteVariableSchema.extend({ op: z.literal("deleteVariable") }),
  ReplaceVariableSchema.extend({ op: z.literal("replaceVariable") }),
  // Components.
  CreateComponentSchema.extend({ op: z.literal("createComponent") }),
  UpdateComponentSchema.extend({ op: z.literal("updateComponent") }),
  DeleteComponentSchema.extend({ op: z.literal("deleteComponent") }),
  // Assets and policy.
  AddAssetSchema.extend({ op: z.literal("addAsset") }),
  RenameAssetSchema.extend({ op: z.literal("renameAsset") }),
  DeleteAssetSchema.extend({ op: z.literal("deleteAsset") }),
  SetPolicySchema.extend({ op: z.literal("setPolicy") }),
  RecordExceptionSchema.extend({ op: z.literal("recordException") }),
  RemoveExceptionSchema.extend({ op: z.literal("removeException") }),
]);
export type Op = z.infer<typeof OpSchema>;
export type OpName = Op["op"];

/**
 * What part of the project an op changes, which decides the revision it
 * must name in the write's expectations: an artboard's revision, the
 * document revision or the library revision.
 */
export const OpScopeSchema = z.enum(["artboard", "document", "library"]);
export type OpScope = z.infer<typeof OpScopeSchema>;

const OP_SCOPES: Record<OpName, OpScope> = {
  insertNodes: "artboard",
  insertTsx: "artboard",
  patchNode: "artboard",
  moveNodes: "artboard",
  wrapNodes: "artboard",
  unwrapNode: "artboard",
  replaceTsx: "artboard",
  deleteNodes: "artboard",
  duplicateNodes: "artboard",
  setInstance: "artboard",
  unbindProps: "artboard",
  updateArtboard: "artboard",
  createArtboard: "document",
  moveArtboard: "document",
  duplicateArtboard: "document",
  deleteArtboard: "document",
  createPage: "document",
  renamePage: "document",
  movePage: "document",
  duplicatePage: "document",
  deletePage: "document",
  renameProject: "document",
  createCollection: "library",
  updateCollection: "library",
  deleteCollection: "library",
  addMode: "library",
  renameMode: "library",
  removeMode: "library",
  createVariable: "library",
  updateVariable: "library",
  duplicateVariable: "library",
  deleteVariable: "library",
  replaceVariable: "library",
  createComponent: "library",
  updateComponent: "library",
  deleteComponent: "library",
  addAsset: "library",
  renameAsset: "library",
  deleteAsset: "library",
  setPolicy: "library",
  recordException: "library",
  removeException: "library",
};

/** The scope of an op. */
export function opScope(op: Pick<Op, "op">): OpScope {
  return OP_SCOPES[op.op];
}
