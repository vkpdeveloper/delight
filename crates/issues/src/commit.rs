//! Storing a recheck: one commit that carries only issue changes, so the
//! list persists with the project and every viewer gets the same patch.

use delight_engine::{Commit, DocumentRead, Receipt};
use delight_protocol::sync::Change;
use delight_protocol::{ActorId, CheckNotRun, CheckStatus, CheckSummary, OperationId, WriteResult};
use std::collections::BTreeMap;

/// The reason recorded on the checks of an issue-only commit.
pub const ISSUES_ONLY: &str = "issues_only";

/// A commit that stores `changes` (issue upserts and removals) without
/// moving any revision. `reporter` is the checker's actor; it is never a
/// person, so the commit makes no history entry.
pub fn issue_commit(view: &dyn DocumentRead, reporter: &ActorId, changes: Vec<Change>) -> Commit {
    let project = view.project();
    let operation_id = OperationId::generate();
    let skipped = || {
        CheckStatus::Skipped(CheckNotRun {
            reason: ISSUES_ONLY.to_owned(),
        })
    };
    let result = WriteResult {
        project_id: project.id.clone(),
        operation_id: operation_id.clone(),
        actor_id: reporter.clone(),
        generation: project.generation,
        document_revision: project.document_revision,
        library_revision: project.library_revision,
        artboards: BTreeMap::new(),
        created: Vec::new(),
        checks: CheckSummary {
            structure: skipped(),
            shadcn: skipped(),
            visual: skipped(),
        },
        replayed: false,
        link: String::new(),
        dry_run: None,
    };
    Commit {
        operation_id,
        actor_id: reporter.clone(),
        label: Some(String::from("Checks")),
        project,
        changes,
        receipt: Receipt {
            fingerprint: format!("{ISSUES_ONLY}:{}", result.operation_id),
            result,
        },
        cursor: None,
        reshaped_artboards: Default::default(),
    }
}

/// Whether every change in a commit is an issue change, so it needs no
/// recheck of its own.
pub fn only_issues(changes: &[Change]) -> bool {
    !changes.is_empty()
        && changes
            .iter()
            .all(|change| matches!(change, Change::IssueUpserted(_) | Change::IssueRemoved(_)))
}
