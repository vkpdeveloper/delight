// Mirrors crates/protocol/src/write.rs: requests, expectations, results and
// checks.
//
// Revision rules:
// - Every op on an artboard's nodes needs that artboard's revision in
//   `expect.artboards`. Structural ops need `expect.document`. Library ops
//   need `expect.library`. See opScope.
// - A stale revision fails the whole batch with `stale_revision`.
// - `expect.generation` must equal the project generation, or the batch
//   fails with `stale_generation`.
// - Retrying with the same operation ID and identical content returns the
//   original result with `replayed: true`; different content under a used
//   operation ID fails with `operation_id_reused`.
// - `checks` reports each check's own status and never reports an
//   unperformed check as passed.

import { z } from "zod";
import {
  ActorIdSchema,
  ArtboardIdSchema,
  ComponentIdSchema,
  GenerationSchema,
  NodeIdSchema,
  OperationIdSchema,
  ProjectIdSchema,
  RevisionSchema,
  UintSchema,
  VariableIdSchema,
} from "./ids";
import { OpSchema } from "./ops";

/** Most ops in one batch. */
export const MAX_OPS_PER_BATCH = 500;
/** Largest TSX source in one op, in bytes. */
export const MAX_TSX_BYTES = 256 * 1024;
/** Longest write label. */
export const MAX_LABEL_LEN = 80;

/** The revisions a batch was made against. */
export const ExpectationsSchema = z.object({
  generation: GenerationSchema,
  /** Revision of every artboard whose nodes the batch changes. */
  artboards: z.record(ArtboardIdSchema, RevisionSchema).default({}),
  /** Required when the batch changes the library. */
  library: RevisionSchema.optional(),
  /** Required when the batch changes pages, placement or the project. */
  document: RevisionSchema.optional(),
});
export type Expectations = z.infer<typeof ExpectationsSchema>;

/** One atomic batch of edits. */
export const WriteRequestSchema = z.object({
  projectId: ProjectIdSchema,
  operationId: OperationIdSchema,
  expect: ExpectationsSchema,
  ops: z.array(OpSchema),
  /** Validates and reports impact without committing. */
  dryRun: z.boolean().default(false),
  /** What the writer is doing, in a few words. Shown under the cursor. */
  label: z.string().optional(),
});
export type WriteRequest = z.infer<typeof WriteRequestSchema>;

/** The kind of an entity a write created. */
export const EntityKindSchema = z.enum([
  "page",
  "artboard",
  "node",
  "collection",
  "mode",
  "variable",
  "component",
  "asset",
  "exception",
]);
export type EntityKind = z.infer<typeof EntityKindSchema>;

export const CreatedEntitySchema = z.object({
  kind: EntityKindSchema,
  id: z.string(),
});
export type CreatedEntity = z.infer<typeof CreatedEntitySchema>;

export const CheckFailedSchema = z.object({
  /** Open findings from this check on the written scope. */
  issueCount: UintSchema,
});
export type CheckFailed = z.infer<typeof CheckFailedSchema>;

export const CheckNotRunSchema = z.object({
  /** Why the check did not run, such as `render_unavailable`. */
  reason: z.string(),
});
export type CheckNotRun = z.infer<typeof CheckNotRunSchema>;

/** The status of one check, tagged by `status`. `unavailable` never passes. */
export const CheckStatusSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("passed") }),
  CheckFailedSchema.extend({ status: z.literal("failed") }),
  z.object({ status: z.literal("pending") }),
  CheckNotRunSchema.extend({ status: z.literal("unavailable") }),
  CheckNotRunSchema.extend({ status: z.literal("skipped") }),
]);
export type CheckStatus = z.infer<typeof CheckStatusSchema>;

/** The three check families on every write. */
export const CheckSummarySchema = z.object({
  /** Type, reference, slot and revision validity. Always runs first. */
  structure: CheckStatusSchema,
  /** Tailwind and component contracts. */
  shadcn: CheckStatusSchema,
  /** Rendered checks: bounds, overflow, contrast, accessible semantics. */
  visual: CheckStatusSchema,
});
export type CheckSummary = z.infer<typeof CheckSummarySchema>;

/** A likely conflict a dry run found. */
export const LikelyConflictSchema = z.object({
  nodeId: NodeIdSchema.optional(),
  property: z.string().optional(),
  reason: z.string(),
});
export type LikelyConflict = z.infer<typeof LikelyConflictSchema>;

/** What a write would affect, without materializing every instance. */
export const DryRunReportSchema = z.object({
  affectedDefinitions: z.array(ComponentIdSchema),
  affectedVariables: z.array(VariableIdSchema),
  affectedArtboards: z.array(ArtboardIdSchema),
  affectedInstances: UintSchema,
  likelyConflicts: z.array(LikelyConflictSchema),
});
export type DryRunReport = z.infer<typeof DryRunReportSchema>;

/** The result of a committed (or dry-run) batch. */
export const WriteResultSchema = z.object({
  projectId: ProjectIdSchema,
  operationId: OperationIdSchema,
  actorId: ActorIdSchema,
  generation: GenerationSchema,
  documentRevision: RevisionSchema,
  libraryRevision: RevisionSchema,
  /** New revision of every artboard the batch changed. */
  artboards: z.record(ArtboardIdSchema, RevisionSchema),
  /** Entities created, in op order. */
  created: z.array(CreatedEntitySchema),
  checks: CheckSummarySchema,
  /** True when this is the stored result of an earlier identical request. */
  replayed: z.boolean().default(false),
  /** A viewer link to the written work. */
  link: z.string(),
  /** Present for dry runs, which commit nothing. */
  dryRun: DryRunReportSchema.optional(),
});
export type WriteResult = z.infer<typeof WriteResultSchema>;
