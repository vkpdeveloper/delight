//! One issue list for people and agents, and the policy that produces it.

use crate::ids::{
    ActorId, ArtboardId, CollectionId, ComponentId, ExceptionId, IssueId, ModeId, NodeId, PageId,
    ProjectId, Revision,
};
use crate::ops::Op;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Where a finding came from.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum IssueSource {
    /// The Rust engine's structural validation. Always fails on invalid.
    Engine,
    /// Delight's own rules on changed nodes. Uncertain results are
    /// suggestions.
    Delight,
    /// The official `@shadcn/lint` on generated TSX.
    ShadcnLint,
    /// Rendered checks in a connected browser or the optional renderer.
    Render,
    /// A person's review.
    Reviewer,
}

#[derive(
    Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize, JsonSchema,
)]
#[serde(rename_all = "camelCase")]
pub enum Severity {
    Blocking,
    Warning,
    Suggestion,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum IssueStatus {
    Open,
    Resolved,
    /// Covered by a recorded exception.
    Excepted,
    /// The revision it was found on has been superseded; rerun the check.
    Stale,
}

/// The preview conditions that produced a finding. Selecting the finding
/// reveals the element under these conditions.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PreviewConditions {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<f64>,
    #[serde(default)]
    pub modes: BTreeMap<CollectionId, ModeId>,
    /// A component or preview state such as `hover` or `disabled`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<String>,
}

/// A fix the issue list can preview and apply as one write.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SuggestedFix {
    pub description: String,
    pub ops: Vec<Op>,
}

/// One finding.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Issue {
    pub id: IssueId,
    pub project_id: ProjectId,
    pub source: IssueSource,
    /// A rule ID from [`RULES`], or a `@shadcn/lint` rule name.
    pub rule: String,
    pub severity: Severity,
    pub status: IssueStatus,
    pub message: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_id: Option<PageId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artboard_id: Option<ArtboardId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<NodeId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub component_id: Option<ComponentId>,
    /// The artboard (or library) revision the finding was made on.
    pub revision: Revision,
    /// Who made the change that produced the finding.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub change_author: Option<ActorId>,
    /// Who or what reported it.
    pub reported_by: ActorId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub conditions: Option<PreviewConditions>,
    /// Fixes, the preferred one first. Empty when no fix is certain, for
    /// example when primary and informational blue both fit.
    #[serde(default)]
    pub suggestions: Vec<SuggestedFix>,
    /// Groups findings that share one root cause, shown once with the
    /// affected instances.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root_cause: Option<String>,
    pub created_at: String,
}

/// How strictly a project enforces its rules.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum Enforcement {
    /// Experiments allowed; findings collected. Invalid documents,
    /// unauthorized ops and unsafe markup are still blocked.
    Explore,
    /// The default: valid edits save at once; findings attach to the
    /// revision.
    Guided,
    /// Edits are staged and validated against required rules first; a
    /// blocking finding or an unavailable required checker leaves the shared
    /// design unchanged.
    Strict,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum RuleLevel {
    Off,
    Suggestion,
    Warning,
    Blocking,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RuleConfig {
    pub rule: String,
    pub level: RuleLevel,
    /// Classes or values the rule allows, such as `w-full` for
    /// `no-arbitrary-values`.
    #[serde(default)]
    pub allow: Vec<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Policy {
    pub enforcement: Enforcement,
    pub rules: Vec<RuleConfig>,
}

/// Where an exception applies. At least one field is set.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ExceptionScope {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artboard_id: Option<ArtboardId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<NodeId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub component_id: Option<ComponentId>,
}

/// A recorded exception. Reopened when later edits invalidate it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PolicyException {
    pub id: ExceptionId,
    pub rule: String,
    pub scope: ExceptionScope,
    pub reason: String,
    pub actor_id: ActorId,
    pub revision: Revision,
    pub created_at: String,
}

/// Delight's rule IDs.
pub const RULES: &[&str] = &[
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
];
