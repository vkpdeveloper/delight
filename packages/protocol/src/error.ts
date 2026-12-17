// Mirrors crates/protocol/src/error.rs: error codes shared by MCP tools, the
// write path and live sync. Codes are stable; messages are for people.

import { z } from "zod";
import {
  ArtboardIdSchema,
  GenerationSchema,
  RevisionSchema,
  UintSchema,
} from "./ids";

export const ErrorCodeSchema = z.enum([
  // Request shape.
  "invalid_request",
  "invalid_op",
  "payload_too_large",
  // Identity and access.
  "unauthorized",
  "permission_denied",
  "agent_identity_required",
  // Targets.
  "not_found",
  "project_not_open",
  "locked",
  // Concurrency.
  "stale_revision",
  "stale_generation",
  "operation_id_reused",
  "conflict",
  // Validation.
  "invalid_tsx",
  "unknown_component",
  "unknown_class",
  "unknown_property",
  "type_mismatch",
  "unit_mismatch",
  "token_cycle",
  "unresolved_alias",
  "referenced_by_others",
  "migration_required",
  "policy_blocked",
  // Capacity.
  "rate_limited",
  "queue_full",
  // Checks.
  "render_unavailable",
  "lint_unavailable",
  // Files.
  "unsupported_format",
  "newer_format",
  "integrity_failed",
  "disk_full",
  "io",
  // Anything else.
  "internal",
]);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

const RETRYABLE_CODES: ReadonlySet<ErrorCode> = new Set<ErrorCode>([
  "rate_limited",
  "queue_full",
  "render_unavailable",
  "lint_unavailable",
]);

/** Whether retrying the same request later may succeed. */
export function isRetryable(code: ErrorCode): boolean {
  return RETRYABLE_CODES.has(code);
}

/** The project's revisions at the time of an error. */
export const CurrentRevisionsSchema = z.object({
  generation: GenerationSchema,
  documentRevision: RevisionSchema,
  libraryRevision: RevisionSchema,
  artboards: z.record(ArtboardIdSchema, RevisionSchema).default({}),
});
export type CurrentRevisions = z.infer<typeof CurrentRevisionsSchema>;

/** An error returned by any Delight interface. */
export const ProtocolErrorSchema = z.object({
  code: ErrorCodeSchema,
  message: z.string(),
  /** Index of the failing op in the batch. */
  opIndex: UintSchema.optional(),
  /** Path to the offending value, such as `ops[2].set.fill`. */
  path: z.string().optional(),
  /** For TSX errors, the 1-based line and column. */
  line: UintSchema.optional(),
  column: UintSchema.optional(),
  /** The current markup of the target, so the caller can rebase. */
  snippet: z.string().optional(),
  /** What to do next, in one sentence. */
  nextAction: z.string().optional(),
  /** Current revisions, for stale and conflict errors. */
  current: CurrentRevisionsSchema.optional(),
  retryAfterMs: UintSchema.optional(),
});
export type ProtocolError = z.infer<typeof ProtocolErrorSchema>;
