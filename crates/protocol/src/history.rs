//! History: the activity log, undo, checkpoints, compare and restore.
//!
//! History is linear. Restoring a checkpoint saves the outgoing state as an
//! automatic checkpoint, makes the restored state current and advances the
//! project generation in one step.

use crate::actor::Actor;
use crate::ids::{
    ArtboardId, CheckpointId, ComponentId, Generation, OperationId, PageId, Revision, VariableId,
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Counts of what one committed write changed.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ChangeSummary {
    pub created: u32,
    pub updated: u32,
    pub deleted: u32,
    #[serde(default)]
    pub artboard_ids: Vec<ArtboardId>,
    #[serde(default)]
    pub component_ids: Vec<ComponentId>,
    #[serde(default)]
    pub variable_ids: Vec<VariableId>,
}

/// One committed write, attributed.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct HistoryEntry {
    /// Position in the project's linear history.
    pub sequence: u64,
    pub operation_id: OperationId,
    /// The actor as it was when it wrote: for agents, the client, model and
    /// reasoning effort.
    pub actor: Actor,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    pub at: String,
    pub generation: Generation,
    pub document_revision: Revision,
    pub library_revision: Revision,
    #[serde(default)]
    pub artboards: BTreeMap<ArtboardId, Revision>,
    pub summary: ChangeSummary,
    /// Whether the actor can still undo it (no conflicting newer change).
    pub undoable: bool,
}

/// A named or automatic checkpoint: an immutable state of page order,
/// geometry, nodes, definitions, variables, modes, assets, rules and
/// exceptions.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Checkpoint {
    pub id: CheckpointId,
    pub name: String,
    #[serde(default)]
    pub note: String,
    pub author: Actor,
    pub created_at: String,
    pub generation: Generation,
    pub document_revision: Revision,
    pub library_revision: Revision,
    /// Artboards that changed since the previous checkpoint.
    #[serde(default)]
    pub changed_artboards: Vec<ArtboardId>,
    /// Made by the runtime, for example before a restore.
    #[serde(default)]
    pub automatic: bool,
    /// Bytes this checkpoint holds that no other version shares.
    pub bytes: u64,
}

/// A version to compare: the current state or a checkpoint.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum VersionRef {
    Current,
    Checkpoint(CheckpointVersion),
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointVersion {
    pub checkpoint_id: CheckpointId,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ArtboardChangeKind {
    Added,
    Removed,
    Changed,
    Moved,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ArtboardChange {
    pub artboard_id: ArtboardId,
    pub name: String,
    pub page_id: PageId,
    pub change: ArtboardChangeKind,
}

/// Differences between two versions.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Comparison {
    pub from: VersionRef,
    pub to: VersionRef,
    pub artboards: Vec<ArtboardChange>,
    pub components: Vec<ComponentId>,
    pub variables: Vec<VariableId>,
}

/// What a restore would touch, shown for confirmation.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RestorePlan {
    pub checkpoint_id: CheckpointId,
    /// Actors with live sessions on the project now.
    pub active_editors: Vec<Actor>,
    pub affected_artboards: Vec<ArtboardId>,
    /// Pass back as `expectedGeneration` to confirm.
    pub expected_generation: Generation,
}

/// How recovering one historical artboard treats library differences.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum RecoverMode {
    /// Rebind to today's library.
    UseCurrentLibrary,
    /// Import missing or changed dependencies under distinct IDs. Never
    /// overwrites the live library.
    PreserveAppearance,
}
