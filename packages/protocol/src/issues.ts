// Mirrors crates/protocol/src/issues.rs: one issue list for people and
// agents. The policy types are in policy.ts.

import { z } from "zod";
import {
  ActorIdSchema,
  ArtboardIdSchema,
  CollectionIdSchema,
  ComponentIdSchema,
  IssueIdSchema,
  ModeIdSchema,
  NodeIdSchema,
  PageIdSchema,
  ProjectIdSchema,
  RevisionSchema,
} from "./ids";
import { OpSchema } from "./ops";

/** Where a finding came from. */
export const IssueSourceSchema = z.enum([
  "engine",
  "delight",
  "shadcnLint",
  "render",
  "reviewer",
]);
export type IssueSource = z.infer<typeof IssueSourceSchema>;

export const SeveritySchema = z.enum(["blocking", "warning", "suggestion"]);
export type Severity = z.infer<typeof SeveritySchema>;

export const IssueStatusSchema = z.enum([
  "open",
  "resolved",
  "excepted",
  "stale",
]);
export type IssueStatus = z.infer<typeof IssueStatusSchema>;

/** The preview conditions that produced a finding. */
export const PreviewConditionsSchema = z.object({
  width: z.number().optional(),
  modes: z.record(CollectionIdSchema, ModeIdSchema).default({}),
  /** A component or preview state such as `hover` or `disabled`. */
  state: z.string().optional(),
});
export type PreviewConditions = z.infer<typeof PreviewConditionsSchema>;

/** A fix the issue list can preview and apply as one write. */
export const SuggestedFixSchema = z.object({
  description: z.string(),
  ops: z.array(OpSchema),
});
export type SuggestedFix = z.infer<typeof SuggestedFixSchema>;

/** One finding. */
export const IssueSchema = z.object({
  id: IssueIdSchema,
  projectId: ProjectIdSchema,
  source: IssueSourceSchema,
  /** A rule ID from RULES, or a `@shadcn/lint` rule name. */
  rule: z.string(),
  severity: SeveritySchema,
  status: IssueStatusSchema,
  message: z.string(),
  pageId: PageIdSchema.optional(),
  artboardId: ArtboardIdSchema.optional(),
  nodeId: NodeIdSchema.optional(),
  componentId: ComponentIdSchema.optional(),
  /** The artboard (or library) revision the finding was made on. */
  revision: RevisionSchema,
  /** Who made the change that produced the finding. */
  changeAuthor: ActorIdSchema.optional(),
  /** Who or what reported it. */
  reportedBy: ActorIdSchema,
  conditions: PreviewConditionsSchema.optional(),
  /** Fixes, the preferred one first. Empty when no fix is certain. */
  suggestions: z.array(SuggestedFixSchema).default([]),
  /** Groups findings that share one root cause. */
  rootCause: z.string().optional(),
  createdAt: z.string(),
});
export type Issue = z.infer<typeof IssueSchema>;
