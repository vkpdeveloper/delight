//! Planning and performing a restore.

use crate::History;
use crate::attribution::validate_actor;
use crate::checkpoints::{AssetSource, MAX_CHECKPOINT_NAME, NewCheckpoint};
use crate::error::{HistoryError, Result};
use crate::state::ProjectState;
use crate::store::{ActivityRecord, SnapshotStore};
use delight_protocol::{
    Actor, ArtboardChangeKind, ChangeSummary, Checkpoint, CheckpointId, CheckpointVersion,
    Comparison, ErrorCode, Generation, HistoryEntry, MAX_LABEL_LEN, OperationId, RestorePlan,
    VersionRef,
};
use std::collections::BTreeMap;

/// A confirmed restore.
#[derive(Clone, Debug, PartialEq)]
pub struct RestoreRequest {
    pub checkpoint_id: CheckpointId,
    /// From [`RestorePlan::expected_generation`]. A restore against any other
    /// generation fails with `stale_generation`.
    pub expected_generation: Generation,
    pub operation_id: OperationId,
    /// Who restores, as they are now.
    pub actor: Actor,
    /// RFC 3339 UTC.
    pub at: String,
}

/// The outcome of a restore, for the runtime to commit.
#[derive(Clone, Debug, PartialEq)]
pub struct Restored {
    /// The new current state: the checkpoint's content with the generation
    /// advanced and every revision moved past the outgoing state's.
    pub state: ProjectState,
    /// The automatic checkpoint of the outgoing state.
    pub saved: Checkpoint,
    /// The restore's entry in the activity log.
    pub entry: HistoryEntry,
    /// What changed, from the outgoing state to the restored one.
    pub comparison: Comparison,
}

impl<S: SnapshotStore> History<S> {
    /// What restoring a checkpoint would touch, with the generation to pass
    /// back to confirm. `active_editors` are the actors with live sessions on
    /// the project now.
    pub fn plan_restore(
        &self,
        checkpoint_id: &CheckpointId,
        current: &ProjectState,
        active_editors: Vec<Actor>,
    ) -> Result<RestorePlan> {
        let comparison = self.compare(
            &VersionRef::Current,
            &checkpoint_ref(checkpoint_id),
            current,
        )?;
        Ok(RestorePlan {
            checkpoint_id: checkpoint_id.clone(),
            active_editors,
            affected_artboards: comparison
                .artboards
                .iter()
                .map(|change| change.artboard_id.clone())
                .collect(),
            expected_generation: current.project.generation,
        })
    }

    /// Restores a checkpoint. Saves the outgoing state as an automatic
    /// checkpoint, records the restore in the activity log and returns the
    /// state to make current. The runtime commits that state in the same
    /// transaction, publishes `generationChanged`, and from then on refuses
    /// writes made against the old generation with `stale_generation`.
    pub fn restore(
        &mut self,
        request: RestoreRequest,
        current: &ProjectState,
        assets: &dyn AssetSource,
    ) -> Result<Restored> {
        validate_actor(&request.actor)?;
        if !request.operation_id.is_valid() {
            return Err(HistoryError::invalid(format!(
                "`{}` is not a valid operation ID.",
                request.operation_id
            ))
            .with_path("operationId"));
        }
        if request.expected_generation != current.project.generation {
            return Err(HistoryError::new(
                ErrorCode::StaleGeneration,
                format!(
                    "The project is at generation {}, not {}; another restore happened since \
                     the plan.",
                    current.project.generation, request.expected_generation
                ),
            )
            .with_current(current.current_revisions())
            .with_next_action("Plan the restore again and confirm with its expectedGeneration."));
        }
        let record = self.record(&request.checkpoint_id)?;
        let manifest = self.manifest(&record)?;
        let mut state = self.state_from(&manifest)?;
        if state.project.id != current.project.id {
            return Err(HistoryError::invalid(format!(
                "Checkpoint `{}` belongs to project `{}`, not `{}`.",
                request.checkpoint_id, state.project.id, current.project.id
            ))
            .with_path("checkpointId"));
        }
        let comparison = self.compare(
            &VersionRef::Current,
            &checkpoint_ref(&request.checkpoint_id),
            current,
        )?;

        let saved = self.create_checkpoint(
            current,
            assets,
            NewCheckpoint {
                id: None,
                name: clip(
                    &format!("Before restoring {}", record.checkpoint.name),
                    MAX_CHECKPOINT_NAME,
                ),
                note: format!(
                    "Saved automatically before restoring \"{}\".",
                    record.checkpoint.name
                ),
                author: request.actor.clone(),
                created_at: request.at.clone(),
                automatic: true,
            },
        )?;

        let generation = current.project.generation + 1;
        let document_revision = current.project.document_revision + 1;
        let library_revision = current.project.library_revision + 1;
        state.project.generation = generation;
        state.project.document_revision = document_revision;
        state.project.library_revision = library_revision;
        state.project.created_at = current.project.created_at.clone();
        state.project.updated_at = request.at.clone();
        state.library.revision = library_revision;
        let mut revisions = BTreeMap::new();
        for snapshot in &mut state.artboards {
            let live = current
                .artboard(&snapshot.artboard.id)
                .map_or(0, |live| live.artboard.revision);
            snapshot.artboard.revision = live.max(snapshot.artboard.revision) + 1;
            revisions.insert(snapshot.artboard.id.clone(), snapshot.artboard.revision);
        }

        let count = |kinds: &[ArtboardChangeKind]| {
            comparison
                .artboards
                .iter()
                .filter(|change| kinds.contains(&change.change))
                .count() as u32
        };
        let affected: Vec<_> = comparison
            .artboards
            .iter()
            .map(|change| change.artboard_id.clone())
            .collect();
        let entry = HistoryEntry {
            sequence: self.store.last_sequence()? + 1,
            operation_id: request.operation_id,
            actor: request.actor,
            label: Some(clip(
                &format!("Restored {}", record.checkpoint.name),
                MAX_LABEL_LEN,
            )),
            at: request.at,
            generation,
            document_revision,
            library_revision,
            artboards: revisions
                .into_iter()
                .filter(|(id, _)| affected.contains(id))
                .collect(),
            summary: ChangeSummary {
                created: count(&[ArtboardChangeKind::Added]),
                updated: count(&[ArtboardChangeKind::Changed, ArtboardChangeKind::Moved]),
                deleted: count(&[ArtboardChangeKind::Removed]),
                artboard_ids: affected,
                component_ids: comparison.components.clone(),
                variable_ids: comparison.variables.clone(),
            },
            undoable: false,
        };
        self.store.append_activity(&ActivityRecord {
            entry: entry.clone(),
            touched: Vec::new(),
        })?;
        Ok(Restored {
            state,
            saved,
            entry,
            comparison,
        })
    }
}

fn checkpoint_ref(id: &CheckpointId) -> VersionRef {
    VersionRef::Checkpoint(CheckpointVersion {
        checkpoint_id: id.clone(),
    })
}

/// Cuts text to at most `max` characters.
pub(crate) fn clip(text: &str, max: usize) -> String {
    text.chars().take(max).collect()
}
