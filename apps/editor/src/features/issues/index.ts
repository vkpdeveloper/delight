// The issue list: findings filtered by place, rule, severity, status and
// the agent behind the change, with fixes, agent references and exceptions.

export { IssueRow, type IssueRowProps } from "./issue-row";
export { IssuesPanel } from "./issues-panel";
export {
  ALTERNATIVE_PREFIX,
  agentReference,
  checkLines,
  compareIssues,
  conditionChips,
  describeOp,
  exceptionOp,
  exceptionReaches,
  filterIssues,
  filterOptions,
  fixLabel,
  groupIssues,
  isUnresolved,
  locationText,
  matchesFilters,
  type RecordExceptionOp,
  RULE_NAMES,
  ruleName,
  safeFix,
  statusCounts,
} from "./model";
export type {
  CheckLine,
  ExceptionReach,
  FilterOption,
  IssueFilters,
  IssueGroup,
  IssuePlaces,
  IssuesPanelProps,
  RenderActor,
  RevealTarget,
} from "./types";
