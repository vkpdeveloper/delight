// What the issue list shows, worked out from the findings alone: filters,
// grouping by root cause, where a finding is, the conditions it was found
// under, what a fix does, the exception it records and the reference an
// agent gets. Nothing here draws or writes.

import {
  type Actor,
  type CheckStatus,
  type CheckSummary,
  designLinkToPath,
  type Issue,
  type IssueStatus,
  type Op,
  type PropValue,
  type Severity,
  type SuggestedFix,
} from "@delight/protocol";
import { PROPERTY_LABELS } from "@/features/inspector/model/values";
import type {
  CheckLine,
  ExceptionReach,
  FilterOption,
  IssueFilters,
  IssueGroup,
  IssuePlaces,
} from "./types";

/** Suggestions that start with this are alternatives to pick between. */
export const ALTERNATIVE_PREFIX = "Alternative: ";

const SEVERITY_RANK: Record<Severity, number> = {
  blocking: 0,
  warning: 1,
  suggestion: 2,
};

const STATUS_RANK: Record<IssueStatus, number> = {
  open: 0,
  stale: 1,
  excepted: 2,
  resolved: 3,
};

export const SEVERITY_WORD: Record<Severity, string> = {
  blocking: "Blocking",
  warning: "Warning",
  suggestion: "Suggestion",
};

/** Delight's rules as people read them, for the list and its filter. */
export const RULE_NAMES: Readonly<Record<string, string>> = {
  "valid-structure": "Broken structure",
  "no-restyle": "Restyled component",
  "no-raw-colors": "Color not from tokens",
  "no-arbitrary-values": "Value off the scale",
  "no-inline-styles": "Inline style",
  "no-unknown-classes": "Unknown style",
  "require-static-classes": "Style that can't be checked",
  "duplicate-control": "Duplicate control",
  "detached-value": "Value copied from a token",
  "prefer-library-component": "Library component available",
  overflow: "Content overflows",
  contrast: "Low contrast",
  "accessible-name": "Missing accessible name",
  "target-size": "Small tap target",
};

/**
 * A rule's name for people: Delight's own rules by name, and any other
 * rule (such as a shadcn lint rule) in words, so "no-empty-button"
 * reads "No empty button".
 */
export function ruleName(rule: string): string {
  const known = RULE_NAMES[rule];
  if (known !== undefined) return known;
  const words = rule
    .replace(/^@?[\w-]+\//, "")
    .replace(/[-_]+/g, " ")
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .trim()
    .toLowerCase();
  return words === ""
    ? "Other"
    : words.charAt(0).toUpperCase() + words.slice(1);
}

export const STATUS_WORD: Record<IssueStatus, string> = {
  open: "Open",
  stale: "Stale",
  excepted: "Excepted",
  resolved: "Resolved",
};

/** Whether a finding still asks for work. */
export function isUnresolved(issue: Issue): boolean {
  return issue.status === "open" || issue.status === "stale";
}

/** Whether a finding passes the filters. */
export function matchesFilters(issue: Issue, filters: IssueFilters): boolean {
  const status = filters.status ?? "unresolved";
  if (status === "unresolved" ? !isUnresolved(issue) : issue.status !== status)
    return false;
  if (filters.pageId !== undefined && issue.pageId !== filters.pageId)
    return false;
  if (
    filters.artboardId !== undefined &&
    issue.artboardId !== filters.artboardId
  )
    return false;
  if (
    filters.componentId !== undefined &&
    issue.componentId !== filters.componentId
  )
    return false;
  if (filters.rule !== undefined && issue.rule !== filters.rule) return false;
  if (filters.severity !== undefined && issue.severity !== filters.severity)
    return false;
  if (filters.actorId !== undefined && issue.changeAuthor !== filters.actorId)
    return false;
  return true;
}

/** Most pressing first: status, then severity, then oldest first. */
export function compareIssues(a: Issue, b: Issue): number {
  return (
    STATUS_RANK[a.status] - STATUS_RANK[b.status] ||
    SEVERITY_RANK[a.severity] - SEVERITY_RANK[b.severity] ||
    a.createdAt.localeCompare(b.createdAt) ||
    a.id.localeCompare(b.id)
  );
}

/** The findings that pass the filters, most pressing first. */
export function filterIssues(
  issues: readonly Issue[],
  filters: IssueFilters,
): Issue[] {
  return issues
    .filter((issue) => matchesFilters(issue, filters))
    .sort(compareIssues);
}

/**
 * Findings that share a root cause become one row, shown once with the
 * elements it affects. Order follows the most pressing finding of each row.
 */
export function groupIssues(issues: readonly Issue[]): IssueGroup[] {
  const groups: IssueGroup[] = [];
  const byCause = new Map<string, IssueGroup>();
  for (const issue of [...issues].sort(compareIssues)) {
    const cause =
      issue.rootCause === undefined
        ? undefined
        : `${issue.status}\u001f${issue.rootCause}`;
    const existing = cause === undefined ? undefined : byCause.get(cause);
    if (existing !== undefined) {
      existing.issues.push(issue);
      continue;
    }
    const group: IssueGroup = { key: issue.id, lead: issue, issues: [issue] };
    if (cause !== undefined) byCause.set(cause, group);
    groups.push(group);
  }
  return groups;
}

/** How many findings each status has, for the status tabs. */
export function statusCounts(
  issues: readonly Issue[],
): Record<IssueStatus | "unresolved", number> {
  const counts = { unresolved: 0, open: 0, stale: 0, excepted: 0, resolved: 0 };
  for (const issue of issues) {
    counts[issue.status] += 1;
    if (isUnresolved(issue)) counts.unresolved += 1;
  }
  return counts;
}

function options(
  issues: readonly Issue[],
  value: (issue: Issue) => string | undefined,
  label: (value: string) => string,
): FilterOption[] {
  const counts = new Map<string, number>();
  for (const issue of issues) {
    const key = value(issue);
    if (key !== undefined) counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return [...counts]
    .map(([key, count]) => ({ value: key, label: label(key), count }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

/** The entries of each filter menu, from the findings the status shows. */
export function filterOptions(
  issues: readonly Issue[],
  places: IssuePlaces,
  actor: (id: string) => Actor | undefined,
) {
  return {
    pages: options(
      issues,
      (issue) => issue.pageId,
      (id) => places.pageName(id) ?? "Page",
    ),
    artboards: options(
      issues,
      (issue) => issue.artboardId,
      (id) => places.artboardName(id) ?? "Artboard",
    ),
    components: options(
      issues,
      (issue) => issue.componentId,
      (id) => places.componentName(id) ?? "Component",
    ),
    rules: options(
      issues,
      (issue) => issue.rule,
      (rule) => ruleName(rule),
    ),
    severities: options(
      issues,
      (issue) => issue.severity,
      (severity) => SEVERITY_WORD[severity as Severity],
    ).sort(
      (a, b) =>
        SEVERITY_RANK[a.value as Severity] - SEVERITY_RANK[b.value as Severity],
    ),
    authors: options(
      issues,
      (issue) => issue.changeAuthor,
      (id) => actor(id)?.displayName ?? "Unknown",
    ),
  };
}

/** Where a finding is, as "Page · Artboard · Layer". */
export function locationText(issue: Issue, places: IssuePlaces): string {
  const parts = [
    issue.pageId === undefined ? undefined : places.pageName(issue.pageId),
    issue.artboardId === undefined
      ? undefined
      : places.artboardName(issue.artboardId),
    issue.nodeId === undefined ? undefined : places.nodeName(issue.nodeId),
  ].filter((part): part is string => part !== undefined && part !== "");
  if (parts.length === 0 && issue.componentId !== undefined) {
    const name = places.componentName(issue.componentId);
    if (name !== undefined) parts.push(`${name} definition`);
  }
  return parts.join(" · ");
}

/** The preview conditions a finding was made under, one chip each. */
export function conditionChips(issue: Issue, places: IssuePlaces): string[] {
  const conditions = issue.conditions;
  if (conditions === undefined) return [];
  const chips: string[] = [];
  if (conditions.width !== undefined)
    chips.push(`${Math.round(conditions.width)} px wide`);
  for (const [collectionId, modeId] of Object.entries(conditions.modes)) {
    // A mode this project no longer has gets no chip rather than its id.
    const mode = places.modeName(collectionId, modeId);
    if (mode !== undefined) chips.push(mode);
  }
  if (conditions.state !== undefined && conditions.state !== "") {
    // "focus-visible" reads "Focus visible", like the other chips.
    const words = conditions.state.replace(/-/g, " ");
    chips.push(words.charAt(0).toUpperCase() + words.slice(1));
  }
  return chips;
}

/** The fix the list may apply in one step, unless the fixes are choices. */
export function safeFix(issue: Issue): SuggestedFix | undefined {
  const first = issue.suggestions[0];
  if (first === undefined || first.description.startsWith(ALTERNATIVE_PREFIX))
    return undefined;
  return first;
}

/** A fix's description without the alternative marker. */
export function fixLabel(fix: SuggestedFix): string {
  return fix.description.startsWith(ALTERNATIVE_PREFIX)
    ? fix.description.slice(ALTERNATIVE_PREFIX.length)
    : fix.description;
}

const NUMBER_UNIT: Partial<Record<string, string>> = {
  none: "",
  px: " px",
  percent: "%",
};

function valueText(value: PropValue, places: IssuePlaces): string {
  switch (value.kind) {
    case "token":
      return places.variableName(value.variableId) ?? "a token";
    case "color":
      return value.value;
    case "number": {
      const unit = NUMBER_UNIT[value.unit] ?? ` ${value.unit}`;
      return `${value.value}${unit}`;
    }
    case "string":
      return `"${value.value}"`;
    case "bool":
      return value.value ? "on" : "off";
    case "shadows":
      return "a shadow";
  }
}

/** A layer property as the inspector names it, in lowercase for a sentence. */
function fieldName(key: string): string {
  return PROPERTY_LABELS[key]?.toLowerCase() ?? key;
}

/** What one op of a fix will change, in words, for the preview. */
export function describeOp(op: Op, places: IssuePlaces): string {
  switch (op.op) {
    case "patchNode": {
      const layer = places.nodeName(op.nodeId) ?? "the layer";
      const sets = Object.entries(op.set).map(
        ([key, value]) => `${fieldName(key)} to ${valueText(value, places)}`,
      );
      const unsets = op.unset.map((key) => `clear ${fieldName(key)}`);
      const changes = [...sets, ...unsets];
      if (op.name !== undefined) changes.push(`rename to "${op.name}"`);
      return changes.length === 0
        ? `Update ${layer}`
        : `Set ${changes.join(", ")} on ${layer}`;
    }
    case "setInstance": {
      const layer = places.nodeName(op.nodeId) ?? "the instance";
      const variants = Object.entries(op.variants).map(
        ([axis, option]) => `${axis} ${option}`,
      );
      if (op.componentId !== undefined) {
        const name =
          places.componentName(op.componentId) ?? "another component";
        return `Swap ${layer} to ${name}`;
      }
      return variants.length === 0
        ? `Update ${layer}`
        : `Use ${variants.join(", ")} on ${layer}`;
    }
    case "replaceTsx":
      return `Rebuild ${places.nodeName(op.nodeId) ?? "the layer"}`;
    case "deleteNodes":
      return `Delete ${op.nodeIds.length === 1 ? (places.nodeName(op.nodeIds[0] ?? "") ?? "a layer") : `${op.nodeIds.length} layers`}`;
    default:
      return "Update the design";
  }
}

export type RecordExceptionOp = Extract<Op, { op: "recordException" }>;

/** The reaches an exception can have for this finding. */
export function exceptionReaches(issue: Issue): ExceptionReach[] {
  const reaches: ExceptionReach[] = [];
  if (issue.nodeId !== undefined) reaches.push("layer");
  if (issue.artboardId !== undefined) reaches.push("artboard");
  if (issue.componentId !== undefined) reaches.push("component");
  return reaches;
}

export const REACH_WORD: Record<ExceptionReach, string> = {
  layer: "This layer",
  artboard: "This artboard",
  component: "This component",
};

/**
 * The `recordException` op for a finding, or `undefined` when the reason is
 * empty or the finding has nothing at that reach.
 */
export function exceptionOp(
  issue: Issue,
  reach: ExceptionReach,
  reason: string,
): RecordExceptionOp | undefined {
  const why = reason.trim();
  if (why === "") return undefined;
  let scope: RecordExceptionOp["scope"];
  switch (reach) {
    case "layer":
      if (issue.nodeId === undefined) return undefined;
      scope = { artboardId: issue.artboardId, nodeId: issue.nodeId };
      break;
    case "artboard":
      if (issue.artboardId === undefined) return undefined;
      scope = { artboardId: issue.artboardId };
      break;
    case "component":
      if (issue.componentId === undefined) return undefined;
      scope = { componentId: issue.componentId };
      break;
  }
  return {
    op: "recordException",
    rule: issue.rule,
    scope,
    reason: why,
    issueId: issue.id,
  };
}

/**
 * The reference an agent gets: what is wrong, where to open it, the fix if
 * there is one, and how to fetch it with the lint tool.
 */
export function agentReference(issue: Issue, origin = ""): string {
  const path = designLinkToPath({
    projectId: issue.projectId,
    pageId: issue.pageId,
    artboardId: issue.artboardId,
    nodeIds: issue.nodeId === undefined ? [] : [issue.nodeId],
  });
  const lines = [
    `Delight finding ${issue.id} (${issue.rule}, ${issue.severity}): ${issue.message}`,
    `Open: ${origin.replace(/\/+$/, "")}${path}`,
  ];
  const fix = safeFix(issue);
  if (fix !== undefined) lines.push(`Suggested fix: ${fix.description}`);
  lines.push(
    `Fetch it with the lint tool: action "list", projectId "${issue.projectId}", filter {"status": "open"}.`,
  );
  return lines.join("\n");
}

function lintLine(status: CheckStatus): CheckLine | undefined {
  switch (status.status) {
    case "pending":
      return {
        family: "lint",
        tone: "pending",
        text: "Component checks are running",
      };
    case "unavailable":
      return {
        family: "lint",
        tone: "unavailable",
        text:
          status.reason === "lint_runner_missing"
            ? "Component checks can't run on this computer"
            : "Component checks can't run right now",
      };
    case "failed":
      return {
        family: "lint",
        tone: "failed",
        text: `Component checks found ${status.issueCount} ${status.issueCount === 1 ? "problem" : "problems"}`,
      };
    case "passed":
      return { family: "lint", tone: "ok", text: "Component checks passed" };
    case "skipped":
      return undefined;
  }
}

function visualLine(status: CheckStatus): CheckLine | undefined {
  switch (status.status) {
    case "pending":
      return {
        family: "visual",
        tone: "pending",
        text: "Visual checks are running",
      };
    case "unavailable":
      return {
        family: "visual",
        tone: "unavailable",
        text: "Visual checks can't run right now",
      };
    case "failed":
      return {
        family: "visual",
        tone: "failed",
        text: `Visual checks found ${status.issueCount} ${status.issueCount === 1 ? "problem" : "problems"}`,
      };
    case "passed":
      return { family: "visual", tone: "ok", text: "Visual checks passed" };
    case "skipped":
      return undefined;
  }
}

/**
 * The strip above the list: pending and unavailable checks from the latest
 * write, and findings whose revision newer edits superseded.
 */
export function checkLines(
  checks: CheckSummary | undefined,
  issues: readonly Issue[],
): CheckLine[] {
  const lines: CheckLine[] = [];
  if (checks !== undefined) {
    const lint = lintLine(checks.shadcn);
    if (lint !== undefined) lines.push(lint);
    const visual = visualLine(checks.visual);
    if (visual !== undefined) lines.push(visual);
  }
  const stale = issues.filter((issue) => issue.status === "stale").length;
  if (stale > 0) {
    lines.push({
      family: "stale",
      tone: "pending",
      text: `${stale} ${stale === 1 ? "finding is" : "findings are"} from before your latest edits and will be checked again`,
    });
  }
  return lines;
}
