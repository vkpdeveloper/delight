// Mirrors crates/protocol/src/history.rs: the activity log, undo,
// checkpoints, compare and restore.
//
// History is linear. Restoring a checkpoint saves the outgoing state as an
// automatic checkpoint, makes the restored state current and advances the
// project generation in one step.

import { z } from "zod";
import { ActorSchema } from "./actor";
import {
  ArtboardIdSchema,
  CheckpointIdSchema,
  ComponentIdSchema,
  GenerationSchema,
  OperationIdSchema,
  PageIdSchema,
  RevisionSchema,
  UintSchema,
  VariableIdSchema,
} from "./ids";

/** Counts of what one committed write changed. */
export const ChangeSummarySchema = z.object({
  created: UintSchema,
  updated: UintSchema,
  deleted: UintSchema,
  artboardIds: z.array(ArtboardIdSchema).default([]),
  componentIds: z.array(ComponentIdSchema).default([]),
  variableIds: z.array(VariableIdSchema).default([]),
});
export type ChangeSummary = z.infer<typeof ChangeSummarySchema>;

/** One committed write, attributed. */
export const HistoryEntrySchema = z.object({
  /** Position in the project's linear history. */
  sequence: UintSchema,
  operationId: OperationIdSchema,
  /**
   * The actor as it was when it wrote: for agents, the client, model and
   * reasoning effort.
   */
  actor: ActorSchema,
  label: z.string().optional(),
  at: z.string(),
  generation: GenerationSchema,
  documentRevision: RevisionSchema,
  libraryRevision: RevisionSchema,
  artboards: z.record(ArtboardIdSchema, RevisionSchema).default({}),
  summary: ChangeSummarySchema,
  /** Whether the actor can still undo it (no conflicting newer change). */
  undoable: z.boolean(),
});
export type HistoryEntry = z.infer<typeof HistoryEntrySchema>;

/**
 * A named or automatic checkpoint: an immutable state of page order,
 * geometry, nodes, definitions, variables, modes, assets, rules and
 * exceptions.
 */
export const CheckpointSchema = z.object({
  id: CheckpointIdSchema,
  name: z.string(),
  note: z.string().default(""),
  author: ActorSchema,
  createdAt: z.string(),
  generation: GenerationSchema,
  documentRevision: RevisionSchema,
  libraryRevision: RevisionSchema,
  /** Artboards that changed since the previous checkpoint. */
  changedArtboards: z.array(ArtboardIdSchema).default([]),
  /** Made by the runtime, for example before a restore. */
  automatic: z.boolean().default(false),
  /** Bytes this checkpoint holds that no other version shares. */
  bytes: UintSchema,
});
export type Checkpoint = z.infer<typeof CheckpointSchema>;

export const CheckpointVersionSchema = z.object({
  checkpointId: CheckpointIdSchema,
});
export type CheckpointVersion = z.infer<typeof CheckpointVersionSchema>;

/** A version to compare: the current state or a checkpoint. */
export const VersionRefSchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("current") }),
  CheckpointVersionSchema.extend({ kind: z.literal("checkpoint") }),
]);
export type VersionRef = z.infer<typeof VersionRefSchema>;

export const ArtboardChangeKindSchema = z.enum([
  "added",
  "removed",
  "changed",
  "moved",
]);
export type ArtboardChangeKind = z.infer<typeof ArtboardChangeKindSchema>;

export const ArtboardChangeSchema = z.object({
  artboardId: ArtboardIdSchema,
  name: z.string(),
  pageId: PageIdSchema,
  change: ArtboardChangeKindSchema,
});
export type ArtboardChange = z.infer<typeof ArtboardChangeSchema>;

/** Differences between two versions. */
export const ComparisonSchema = z.object({
  from: VersionRefSchema,
  to: VersionRefSchema,
  artboards: z.array(ArtboardChangeSchema),
  components: z.array(ComponentIdSchema),
  variables: z.array(VariableIdSchema),
});
export type Comparison = z.infer<typeof ComparisonSchema>;

/** What a restore would touch, shown for confirmation. */
export const RestorePlanSchema = z.object({
  checkpointId: CheckpointIdSchema,
  /** Actors with live sessions on the project now. */
  activeEditors: z.array(ActorSchema),
  affectedArtboards: z.array(ArtboardIdSchema),
  /** Pass back as `expectedGeneration` to confirm. */
  expectedGeneration: GenerationSchema,
});
export type RestorePlan = z.infer<typeof RestorePlanSchema>;

/**
 * How recovering one historical artboard treats library differences:
 * `useCurrentLibrary` rebinds to today's library; `preserveAppearance`
 * imports missing or changed dependencies under distinct IDs and never
 * overwrites the live library.
 */
export const RecoverModeSchema = z.enum([
  "useCurrentLibrary",
  "preserveAppearance",
]);
export type RecoverMode = z.infer<typeof RecoverModeSchema>;
