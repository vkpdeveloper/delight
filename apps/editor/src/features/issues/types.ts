import type {
  Actor,
  CheckSummary,
  Issue,
  IssueStatus,
  Op,
  PreviewConditions,
  Severity,
  SuggestedFix,
} from "@delight/protocol";
import type { ReactNode } from "react";

/** How widely an exception applies. */
export type ExceptionReach = "layer" | "artboard" | "component";

/** Names for the IDs a finding carries, read from the live document. */
export interface IssuePlaces {
  pageName(id: string): string | undefined;
  artboardName(id: string): string | undefined;
  nodeName(id: string): string | undefined;
  componentName(id: string): string | undefined;
  /** A token's name, such as `--primary`, for describing fixes. */
  variableName(id: string): string | undefined;
  /** A collection's mode name, for describing preview conditions. */
  modeName(collectionId: string, modeId: string): string | undefined;
}

/** The list's filters. Each is off when unset. */
export interface IssueFilters {
  pageId?: string;
  artboardId?: string;
  componentId?: string;
  rule?: string;
  severity?: Severity;
  /** `unresolved` shows open and stale findings, the default. */
  status?: IssueStatus | "unresolved";
  /** Findings on changes this actor made. */
  actorId?: string;
}

/** One entry of a filter menu, with how many findings it would show. */
export interface FilterOption {
  value: string;
  label: string;
  count: number;
}

/** One row of the list: a finding, or findings that share a root cause. */
export interface IssueGroup {
  key: string;
  /** The finding shown for the group. */
  lead: Issue;
  /** Every finding in the group, the lead first. */
  issues: Issue[];
}

/** What the strip above the list says about the checks. */
export interface CheckLine {
  family: "lint" | "visual" | "stale";
  tone: "ok" | "pending" | "unavailable" | "failed";
  text: string;
}

/** Revealing a finding: the element, and the preview it was found under. */
export interface RevealTarget {
  issue: Issue;
  pageId?: string;
  artboardId?: string;
  nodeId?: string;
  conditions?: PreviewConditions;
}

export type RenderActor = (actor: Actor) => ReactNode;

export interface IssuesPanelProps {
  issues: readonly Issue[];
  /** Finds an actor by ID, for change authors and the agent filter. */
  actor(id: string): Actor | undefined;
  places: IssuePlaces;
  /** The checks of the latest write, when there was one. */
  checks?: CheckSummary;
  /** Whether this person may write: without it the actions are hidden. */
  canEdit?: boolean;
  /** Shows the element under the conditions the finding was made in. */
  onReveal(target: RevealTarget): void;
  /** Applies a fix as one write. Rejects with a message the list shows. */
  onApplyFix(issue: Issue, fix: SuggestedFix): Promise<void> | void;
  /** Records an exception as one write. */
  onRecordException(
    issue: Issue,
    op: Extract<Op, { op: "recordException" }>,
  ): Promise<void> | void;
  /** Hands the agent reference to the person, usually by copying it. */
  onSendToAgent(issue: Issue, reference: string): Promise<void> | void;
  /** The runtime's address, for links in agent references. */
  origin?: string;
  /** Draws an actor. Defaults to the shared ActorBadge. */
  renderActor?: RenderActor;
}
