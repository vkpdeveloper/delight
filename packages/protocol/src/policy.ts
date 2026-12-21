// Mirrors the policy half of crates/protocol/src/issues.rs: enforcement,
// rule levels, the project policy and recorded exceptions. It lives in its
// own module here because ops.ts needs these and issues.ts needs ops.ts, and
// an import cycle between schema modules breaks at load time.

import { z } from "zod";
import {
  ActorIdSchema,
  ArtboardIdSchema,
  ComponentIdSchema,
  ExceptionIdSchema,
  NodeIdSchema,
  RevisionSchema,
} from "./ids";

/** How strictly a project enforces its rules. */
export const EnforcementSchema = z.enum(["explore", "guided", "strict"]);
export type Enforcement = z.infer<typeof EnforcementSchema>;

export const RuleLevelSchema = z.enum([
  "off",
  "suggestion",
  "warning",
  "blocking",
]);
export type RuleLevel = z.infer<typeof RuleLevelSchema>;

export const RuleConfigSchema = z.object({
  rule: z.string(),
  level: RuleLevelSchema,
  /** Classes or values the rule allows, such as `w-full`. */
  allow: z.array(z.string()).default([]),
});
export type RuleConfig = z.infer<typeof RuleConfigSchema>;

export const PolicySchema = z.object({
  enforcement: EnforcementSchema,
  rules: z.array(RuleConfigSchema),
});
export type Policy = z.infer<typeof PolicySchema>;

/** Where an exception applies. At least one field is set. */
export const ExceptionScopeSchema = z.object({
  artboardId: ArtboardIdSchema.optional(),
  nodeId: NodeIdSchema.optional(),
  componentId: ComponentIdSchema.optional(),
});
export type ExceptionScope = z.infer<typeof ExceptionScopeSchema>;

/** A recorded exception. Reopened when later edits invalidate it. */
export const PolicyExceptionSchema = z.object({
  id: ExceptionIdSchema,
  rule: z.string(),
  scope: ExceptionScopeSchema,
  reason: z.string(),
  actorId: ActorIdSchema,
  revision: RevisionSchema,
  createdAt: z.string(),
});
export type PolicyException = z.infer<typeof PolicyExceptionSchema>;

/** Delight's rule IDs. */
export const RULES = [
  // Structure (engine).
  "valid-structure",
  // Reuse and styling (Delight rules).
  "no-restyle",
  "no-raw-colors",
  "no-arbitrary-values",
  "no-inline-styles",
  "no-unknown-classes",
  "require-static-classes",
  "duplicate-control",
  "detached-value",
  "prefer-library-component",
  // Prototypes (Delight rules).
  "prototype-broken-link",
  "prototype-keyboard-access",
  // Rendered checks.
  "overflow",
  "contrast",
  "accessible-name",
  "target-size",
] as const;
export type RuleId = (typeof RULES)[number];
