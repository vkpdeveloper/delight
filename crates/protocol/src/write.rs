//! The write path: requests, expectations, results and checks.
//!
//! An agent or the editor sends one [`WriteRequest`]: a batch of ops with an
//! operation ID and the revisions it was made against. The runtime checks
//! scope, policy and dependencies, commits the changes and the new revisions
//! together, records a receipt under the operation ID and returns a
//! [`WriteResult`]. Viewers subscribed to the changed scopes then get patches.
//!
//! Revision rules:
//! - Every op on an artboard's nodes needs that artboard's revision in
//!   `expect.artboards`. Structural ops need `expect.document`. Library ops
//!   need `expect.library`. See [`crate::ops::Op::scope`].
//! - A stale revision fails the whole batch with `stale_revision`; nothing
//!   changes, and the error carries the current revision and markup.
//! - `expect.generation` must equal the project generation, or the batch
//!   fails with `stale_generation` (a checkpoint was restored).
//! - Retrying with the same operation ID and identical content returns the
//!   original result with `replayed: true`. Different content under a used
//!   operation ID fails with `operation_id_reused`.
//! - A successful save and a verified design are separate results: `checks`
//!   reports each check's own status and never reports an unperformed check
//!   as passed.

use crate::ids::{
    ActorId, ArtboardId, ComponentId, Generation, NodeId, OperationId, ProjectId, Revision,
    VariableId,
};
use crate::ops::Op;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Most ops in one batch.
pub const MAX_OPS_PER_BATCH: usize = 500;
/// Largest TSX source in one op, in bytes.
pub const MAX_TSX_BYTES: usize = 256 * 1024;
/// Longest write label.
pub const MAX_LABEL_LEN: usize = 80;

/// The revisions a batch was made against.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Expectations {
    pub generation: Generation,
    /// Revision of every artboard whose nodes the batch changes.
    #[serde(default)]
    pub artboards: BTreeMap<ArtboardId, Revision>,
    /// Required when the batch changes the library.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub library: Option<Revision>,
    /// Required when the batch changes pages, artboard placement or the
    /// project.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub document: Option<Revision>,
}

/// One atomic batch of edits.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WriteRequest {
    pub project_id: ProjectId,
    pub operation_id: OperationId,
    pub expect: Expectations,
    pub ops: Vec<Op>,
    /// Validates and reports impact without committing.
    #[serde(default)]
    pub dry_run: bool,
    /// What the writer is doing, in a few words ("Adding invoice list").
    /// Shown under an agent's cursor and in history. At most 80 characters.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

/// The kind of an entity a write created.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum EntityKind {
    Page,
    Artboard,
    Node,
    Collection,
    Mode,
    Variable,
    Component,
    Asset,
    Exception,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreatedEntity {
    pub kind: EntityKind,
    pub id: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CheckFailed {
    /// Open findings from this check on the written scope.
    pub issue_count: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CheckNotRun {
    /// Why the check did not run, such as `render_unavailable` or
    /// `lint_runner_missing`.
    pub reason: String,
}

/// The status of one check. `unavailable` is never a pass.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "status", rename_all = "camelCase")]
pub enum CheckStatus {
    Passed,
    Failed(CheckFailed),
    /// Running; the result attaches to this revision when done.
    Pending,
    /// No trusted checker could run.
    Unavailable(CheckNotRun),
    /// Not required for this write.
    Skipped(CheckNotRun),
}

/// The three check families the spec names on every write.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CheckSummary {
    /// Type, reference, slot and revision validity. Always runs before
    /// commit.
    pub structure: CheckStatus,
    /// Tailwind and component contracts (`@shadcn/lint` and Delight rules).
    pub shadcn: CheckStatus,
    /// Rendered checks: bounds, overflow, contrast, accessible semantics.
    pub visual: CheckStatus,
}

/// A likely conflict a dry run found.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct LikelyConflict {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<NodeId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub property: Option<String>,
    pub reason: String,
}

/// What a write would affect, without materializing every instance.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DryRunReport {
    pub affected_definitions: Vec<ComponentId>,
    pub affected_variables: Vec<VariableId>,
    pub affected_artboards: Vec<ArtboardId>,
    pub affected_instances: u64,
    pub likely_conflicts: Vec<LikelyConflict>,
}

/// The result of a committed (or dry-run) batch.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WriteResult {
    pub project_id: ProjectId,
    pub operation_id: OperationId,
    pub actor_id: ActorId,
    pub generation: Generation,
    pub document_revision: Revision,
    pub library_revision: Revision,
    /// New revision of every artboard the batch changed.
    pub artboards: BTreeMap<ArtboardId, Revision>,
    /// Entities created, in op order.
    pub created: Vec<CreatedEntity>,
    pub checks: CheckSummary,
    /// True when this is the stored result of an earlier identical request.
    #[serde(default)]
    pub replayed: bool,
    /// A viewer link to the written work, with `node=` for the created or
    /// changed nodes.
    pub link: String,
    /// Present for dry runs, which commit nothing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dry_run: Option<DryRunReport>,
}
