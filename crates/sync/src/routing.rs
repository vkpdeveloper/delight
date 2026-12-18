//! Which changes reach which subscription, at what revision, and how
//! patches for the same record are coalesced within a frame.

use crate::commit::{Commit, CommitChange};
use delight_protocol::sync::{Change, CursorTarget, Subscription};
use delight_protocol::{ActorId, ArtboardId, Generation, OperationId, ProjectId, Revision};
use std::collections::HashMap;

/// A patch waiting for the next frame. Its `seq` is given when it is sent.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct PendingPatch {
    pub generation: Generation,
    pub revision: Revision,
    pub operation_id: Option<OperationId>,
    pub actor_id: Option<ActorId>,
    pub cursor: Option<CursorTarget>,
    pub changes: Vec<Change>,
}

pub(crate) fn subscription_project(subscription: &Subscription) -> &ProjectId {
    match subscription {
        Subscription::Outline(scope)
        | Subscription::Library(scope)
        | Subscription::Presence(scope) => &scope.project_id,
        Subscription::Artboard(scope) => &scope.project_id,
        Subscription::Issues(scope) => &scope.project_id,
    }
}

pub(crate) fn is_presence(subscription: &Subscription) -> bool {
    matches!(subscription, Subscription::Presence(_))
}

/// Whether a change belongs in a subscription's scope.
pub(crate) fn applies(subscription: &Subscription, change: &CommitChange) -> bool {
    use Change as C;
    match subscription {
        Subscription::Outline(_) => matches!(
            change.change,
            C::ProjectUpdated(_)
                | C::PageUpserted(_)
                | C::PageRemoved(_)
                | C::ArtboardUpserted(_)
                | C::ArtboardRemoved(_)
        ),
        Subscription::Library(_) => matches!(
            change.change,
            C::CollectionUpserted(_)
                | C::CollectionRemoved(_)
                | C::VariableUpserted(_)
                | C::VariableRemoved(_)
                | C::ComponentUpserted(_)
                | C::ComponentRemoved(_)
                | C::AssetUpserted(_)
                | C::AssetRemoved(_)
                | C::PolicyUpdated(_)
                | C::ExceptionUpserted(_)
                | C::ExceptionRemoved(_)
        ),
        Subscription::Artboard(scope) => {
            matches!(
                change.change,
                C::NodeUpserted(_)
                    | C::NodeRemoved(_)
                    | C::ArtboardUpserted(_)
                    | C::ArtboardRemoved(_)
            ) && change.artboard_id.as_ref() == Some(&scope.artboard_id)
        }
        Subscription::Issues(scope) => {
            matches!(change.change, C::IssueUpserted(_) | C::IssueRemoved(_))
                && scope
                    .artboard_id
                    .as_ref()
                    .is_none_or(|artboard_id| change.artboard_id.as_ref() == Some(artboard_id))
        }
        Subscription::Presence(_) => false,
    }
}

/// The subscription's scope revision after a commit. `last` is used when the
/// commit does not say.
pub(crate) fn revision(subscription: &Subscription, commit: &Commit, last: Revision) -> Revision {
    match subscription {
        Subscription::Outline(_) => commit.document_revision,
        Subscription::Library(_) => commit.library_revision,
        Subscription::Artboard(scope) => {
            artboard_revision(commit, &scope.artboard_id).unwrap_or(last)
        }
        Subscription::Issues(scope) => match &scope.artboard_id {
            Some(artboard_id) => artboard_revision(commit, artboard_id).unwrap_or(last),
            None => commit.document_revision,
        },
        Subscription::Presence(_) => last,
    }
}

fn artboard_revision(commit: &Commit, artboard_id: &ArtboardId) -> Option<Revision> {
    commit.artboards.get(artboard_id).copied().or_else(|| {
        commit
            .changes
            .iter()
            .find_map(|change| match &change.change {
                Change::ArtboardUpserted(changed) if &changed.artboard.id == artboard_id => {
                    Some(changed.artboard.revision)
                }
                _ => None,
            })
    })
}

/// Whether patches held while a snapshot was read can be dropped by
/// comparing revisions. Issues can change without any revision moving, so
/// held issue patches are always replayed (changes are whole records, so
/// replaying in order ends at the right state).
pub(crate) fn revision_ordered(subscription: &Subscription) -> bool {
    !matches!(subscription, Subscription::Issues(_))
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
enum Family {
    Project,
    Page,
    Artboard,
    Node,
    Collection,
    Variable,
    Component,
    Asset,
    Issue,
    Policy,
    Exception,
}

fn record_key(change: &Change) -> (Family, &str) {
    match change {
        Change::ProjectUpdated(changed) => (Family::Project, changed.project.id.as_str()),
        Change::PageUpserted(changed) => (Family::Page, changed.page.id.as_str()),
        Change::PageRemoved(removed) => (Family::Page, removed.id.as_str()),
        Change::ArtboardUpserted(changed) => (Family::Artboard, changed.artboard.id.as_str()),
        Change::ArtboardRemoved(removed) => (Family::Artboard, removed.id.as_str()),
        Change::NodeUpserted(changed) => (Family::Node, changed.node.id.as_str()),
        Change::NodeRemoved(removed) => (Family::Node, removed.id.as_str()),
        Change::CollectionUpserted(changed) => (Family::Collection, changed.collection.id.as_str()),
        Change::CollectionRemoved(removed) => (Family::Collection, removed.id.as_str()),
        Change::VariableUpserted(changed) => (Family::Variable, changed.variable.id.as_str()),
        Change::VariableRemoved(removed) => (Family::Variable, removed.id.as_str()),
        Change::ComponentUpserted(changed) => (Family::Component, changed.component.id.as_str()),
        Change::ComponentRemoved(removed) => (Family::Component, removed.id.as_str()),
        Change::AssetUpserted(changed) => (Family::Asset, changed.asset.id.as_str()),
        Change::AssetRemoved(removed) => (Family::Asset, removed.id.as_str()),
        Change::IssueUpserted(changed) => (Family::Issue, changed.issue.id.as_str()),
        Change::IssueRemoved(removed) => (Family::Issue, removed.id.as_str()),
        Change::PolicyUpdated(_) => (Family::Policy, ""),
        Change::ExceptionUpserted(changed) => (Family::Exception, changed.exception.id.as_str()),
        Change::ExceptionRemoved(removed) => (Family::Exception, removed.id.as_str()),
    }
}

/// Coalesces one subscription's patches from one frame.
///
/// Changes are whole-record upserts and removals, so when a later patch in
/// the frame touches the same record, the earlier change is dropped; a patch
/// left with no changes is dropped. Order is kept, and the survivors keep
/// their own operation, actor and cursor.
pub(crate) fn coalesce(patches: Vec<PendingPatch>) -> Vec<PendingPatch> {
    if patches.len() < 2 {
        return patches;
    }
    let mut last: HashMap<(Family, &str), usize> = HashMap::new();
    for (index, patch) in patches.iter().enumerate() {
        for change in &patch.changes {
            last.insert(record_key(change), index);
        }
    }
    let keep: Vec<Vec<bool>> = patches
        .iter()
        .enumerate()
        .map(|(index, patch)| {
            patch
                .changes
                .iter()
                .map(|change| last.get(&record_key(change)) == Some(&index))
                .collect()
        })
        .collect();
    patches
        .into_iter()
        .zip(keep)
        .filter_map(|(mut patch, keep)| {
            let mut keep = keep.into_iter();
            patch.changes.retain(|_| keep.next().unwrap_or(true));
            (!patch.changes.is_empty()).then_some(patch)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use delight_protocol::sync::{PageChanged, Removed};
    use delight_protocol::{Page, PageId};

    fn page(id: &PageId, name: &str) -> Change {
        Change::PageUpserted(PageChanged {
            page: Page {
                id: id.clone(),
                name: name.to_owned(),
                order: "a0".to_owned(),
            },
        })
    }

    fn pending(revision: Revision, changes: Vec<Change>) -> PendingPatch {
        PendingPatch {
            generation: 1,
            revision,
            operation_id: Some(OperationId(format!("op_{revision}"))),
            actor_id: None,
            cursor: None,
            changes,
        }
    }

    #[test]
    fn later_changes_to_the_same_record_win() {
        let a = PageId::generate();
        let b = PageId::generate();
        let out = coalesce(vec![
            pending(1, vec![page(&a, "One"), page(&b, "Kept")]),
            pending(2, vec![page(&a, "Two")]),
            pending(3, vec![Change::PageRemoved(Removed { id: a.to_string() })]),
        ]);
        assert_eq!(out.len(), 2);
        assert_eq!(out[0].revision, 1);
        assert_eq!(out[0].changes, vec![page(&b, "Kept")]);
        assert_eq!(out[1].revision, 3);
        assert_eq!(out[1].operation_id, Some(OperationId("op_3".into())));
    }

    #[test]
    fn distinct_records_are_untouched() {
        let patches = vec![
            pending(1, vec![page(&PageId::generate(), "A")]),
            pending(2, vec![page(&PageId::generate(), "B")]),
        ];
        assert_eq!(coalesce(patches.clone()), patches);
    }
}
