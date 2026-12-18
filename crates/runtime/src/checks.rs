//! A hook for the design checks (W2-03): the engine's checker, the work
//! each commit triggers, and `lint run`. The runtime knows nothing about
//! the checks themselves; the server attaches them with
//! [`crate::Runtime::attach_checks`].

use crate::doc::StoreDoc;
use crate::project::OpenProject;
use delight_engine::{
    CheckFamily, Checker, Commit, DocumentRead, DocumentStore, ProjectWriter, StagedCheck,
};
use delight_mcp::{Availability, LintRun, LintScope};
use delight_protocol::sync::Change;
use delight_protocol::{Actor, ArtboardId, CheckStatus, ProtocolError};
use delight_sync::{Commit as SyncCommit, CommitChange, Hub};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

/// Work that finishes off the write thread: the first step runs on its own
/// thread (a slow external check), and what it returns runs back on the
/// project's write thread, where it may return one more commit to store.
pub type Later = Box<dyn FnOnce() -> Apply + Send>;

/// The part of [`Later`] that runs on the write thread.
pub type Apply = Box<dyn FnOnce(&StoreDoc) -> Option<Commit> + Send>;

/// What a commit set off.
#[derive(Default)]
pub struct FollowUp {
    /// Stored and published right after the commit, before the next write.
    pub commit: Option<Commit>,
    /// Run in the background; each may store one more commit later.
    pub later: Vec<Later>,
}

/// The design checks, as the runtime calls them.
pub trait Checks: Send + Sync {
    /// Who the follow-up commits are published as.
    fn actor(&self) -> Actor;

    /// The checker the engine runs while it stages and commits a write.
    fn checker(&self) -> Arc<dyn Checker>;

    /// Runs on the write thread right after `commit` was stored.
    fn after_commit(&self, doc: &StoreDoc, commit: &Commit) -> FollowUp;

    /// `lint run`: checks `scope` now. The commit, if any, stores what the
    /// run found.
    fn run(
        &self,
        doc: &StoreDoc,
        scope: &LintScope,
    ) -> Result<(Availability<LintRun>, FollowUp), ProtocolError>;
}

/// An attached checker behind the engine's `Checker` trait.
pub(crate) struct SharedChecker(pub(crate) Arc<dyn Checker>);

impl Checker for SharedChecker {
    fn check_staged(
        &self,
        family: CheckFamily,
        view: &dyn DocumentRead,
        changes: &[Change],
    ) -> StagedCheck {
        self.0.check_staged(family, view, changes)
    }

    fn after_commit(&self, family: CheckFamily) -> CheckStatus {
        self.0.after_commit(family)
    }
}

/// The write-thread lane the checks' own work waits in.
const LANE: &str = "checks";

/// Stores and publishes what a commit set off, and starts its background
/// work. Runs on the project's write thread.
pub(crate) fn follow_up(
    project: &Arc<OpenProject>,
    writer: &ProjectWriter<StoreDoc>,
    hub: &Hub,
    checks: &Arc<dyn Checks>,
    follow: FollowUp,
) {
    if let Some(commit) = &follow.commit {
        store_and_publish(writer, hub, &checks.actor(), commit);
    }
    for later in follow.later {
        let project = project.clone();
        let hub = hub.clone();
        let actor = checks.actor();
        let spawned = std::thread::Builder::new()
            .name("delight-checks".into())
            .spawn(move || {
                let apply = later();
                // A closed project drops the result; the next run redoes it.
                let _ = project.submit(LANE, move |writer| {
                    if let Some(commit) = writer.read(|doc| apply(doc)) {
                        store_and_publish(writer, &hub, &actor, &commit);
                    }
                    Ok(())
                });
            });
        if let Err(error) = spawned {
            tracing::warn!(%error, "could not start a background check");
        }
    }
}

/// Stores one checks commit and hands it to the hub. A failure is logged:
/// the write it follows is already saved, and the next commit rechecks.
fn store_and_publish(writer: &ProjectWriter<StoreDoc>, hub: &Hub, actor: &Actor, commit: &Commit) {
    // Removals carry only an ID; route each to the artboard it was on. The
    // whole list is read only when something is removed.
    let removed: BTreeSet<&str> = commit
        .changes
        .iter()
        .filter_map(|change| match change {
            Change::IssueRemoved(removed) => Some(removed.id.as_str()),
            _ => None,
        })
        .collect();
    let artboards: BTreeMap<String, ArtboardId> = if removed.is_empty() {
        BTreeMap::new()
    } else {
        writer.read(|doc| {
            doc.store(|store| store.issues(None))
                .unwrap_or_default()
                .into_iter()
                .filter(|issue| removed.contains(issue.id.0.as_str()))
                .filter_map(|issue| Some((issue.id.0, issue.artboard_id?)))
                .collect()
        })
    };
    if let Err(error) = writer.with_store_mut(|doc| doc.commit(commit)) {
        tracing::warn!(%error, "could not store the checks' results");
        return;
    }
    let project = writer.read(DocumentRead::project);
    let mut out = SyncCommit::new(
        project.id,
        project.generation,
        project.document_revision,
        project.library_revision,
    )
    .with_actor(actor.clone())
    .with_operation(commit.operation_id.clone());
    for change in &commit.changes {
        let entry = match change {
            Change::IssueRemoved(removed) => match artboards.get(&removed.id) {
                Some(artboard) => CommitChange::in_artboard(change.clone(), artboard.clone()),
                None => CommitChange::new(change.clone()),
            },
            _ => CommitChange::new(change.clone()),
        };
        out.changes.push(entry);
    }
    hub.publish(out);
}
