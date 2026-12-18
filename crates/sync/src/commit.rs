//! What the write path hands the hub after a durable commit.

use delight_protocol::sync::{Change, CursorNode, CursorTarget};
use delight_protocol::{
    Actor, ArtboardId, Generation, NodeId, OperationId, PageId, ProjectId, Revision,
};
use std::collections::BTreeMap;

/// One change of a commit, with the artboard it belongs to so the hub can
/// route it to `artboard` and per-artboard `issues` subscriptions.
///
/// [`CommitChange::new`] reads the artboard from upserts. Removals carry only
/// an ID, so a node or issue removal names its artboard with
/// [`CommitChange::in_artboard`].
#[derive(Clone, Debug, PartialEq)]
pub struct CommitChange {
    pub change: Change,
    pub artboard_id: Option<ArtboardId>,
}

impl CommitChange {
    pub fn new(change: Change) -> Self {
        let artboard_id = artboard_of(&change);
        Self {
            change,
            artboard_id,
        }
    }

    pub fn in_artboard(change: Change, artboard_id: ArtboardId) -> Self {
        Self {
            change,
            artboard_id: Some(artboard_id),
        }
    }
}

impl From<Change> for CommitChange {
    fn from(change: Change) -> Self {
        Self::new(change)
    }
}

fn artboard_of(change: &Change) -> Option<ArtboardId> {
    match change {
        Change::ArtboardUpserted(changed) => Some(changed.artboard.id.clone()),
        Change::ArtboardRemoved(removed) => ArtboardId::parse(&removed.id).ok(),
        Change::NodeUpserted(changed) => Some(changed.node.artboard_id.clone()),
        Change::IssueUpserted(changed) => changed.issue.artboard_id.clone(),
        _ => None,
    }
}

/// A durably committed write (or a runtime job such as lint publishing
/// issues), ready to fan out.
///
/// Publish commits of one project in commit order, after the commit is
/// durable and the write is acknowledged. Publishing never blocks on viewers.
#[derive(Clone, Debug, PartialEq)]
pub struct Commit {
    pub project_id: ProjectId,
    pub generation: Generation,
    /// The document revision after the commit.
    pub document_revision: Revision,
    /// The library revision after the commit.
    pub library_revision: Revision,
    /// The new revision of every artboard the commit changed.
    pub artboards: BTreeMap<ArtboardId, Revision>,
    pub operation_id: Option<OperationId>,
    /// Who made the change. An agent's commit moves its presence.
    pub actor: Option<Actor>,
    /// The write's label, shown under an agent's name.
    pub label: Option<String>,
    /// The node to put the writer's cursor on. Without it, the first created
    /// or changed node in `changes` is used.
    pub focus: Option<CursorNode>,
    /// The page the writer worked on, when the changes do not show it.
    pub page_id: Option<PageId>,
    pub changes: Vec<CommitChange>,
}

impl Commit {
    pub fn new(
        project_id: ProjectId,
        generation: Generation,
        document_revision: Revision,
        library_revision: Revision,
    ) -> Self {
        Self {
            project_id,
            generation,
            document_revision,
            library_revision,
            artboards: BTreeMap::new(),
            operation_id: None,
            actor: None,
            label: None,
            focus: None,
            page_id: None,
            changes: Vec::new(),
        }
    }

    pub fn with_actor(mut self, actor: Actor) -> Self {
        self.actor = Some(actor);
        self
    }

    pub fn with_operation(mut self, operation_id: OperationId) -> Self {
        self.operation_id = Some(operation_id);
        self
    }

    pub fn with_label(mut self, label: impl Into<String>) -> Self {
        self.label = Some(label.into());
        self
    }

    pub fn with_focus(mut self, artboard_id: ArtboardId, node_id: NodeId) -> Self {
        self.focus = Some(CursorNode {
            artboard_id,
            node_id,
        });
        self
    }

    pub fn with_page(mut self, page_id: PageId) -> Self {
        self.page_id = Some(page_id);
        self
    }

    pub fn with_artboard_revision(mut self, artboard_id: ArtboardId, revision: Revision) -> Self {
        self.artboards.insert(artboard_id, revision);
        self
    }

    pub fn with_change(mut self, change: impl Into<CommitChange>) -> Self {
        self.changes.push(change.into());
        self
    }

    /// Where the writer was working: `focus`, else the first created or
    /// changed node. `None` when the commit touched no node, because a cursor
    /// is only sent when a real position exists.
    pub fn cursor(&self) -> Option<CursorTarget> {
        if let Some(focus) = &self.focus {
            return Some(CursorTarget::Node(focus.clone()));
        }
        self.changes.iter().find_map(|change| match &change.change {
            Change::NodeUpserted(changed) => Some(CursorTarget::Node(CursorNode {
                artboard_id: changed.node.artboard_id.clone(),
                node_id: changed.node.id.clone(),
            })),
            _ => None,
        })
    }

    /// The page an artboard of this commit sits on, from an upserted artboard
    /// record, else `page_id`.
    pub(crate) fn page_of(&self, artboard_id: &ArtboardId) -> Option<PageId> {
        self.changes
            .iter()
            .find_map(|change| match &change.change {
                Change::ArtboardUpserted(changed) if &changed.artboard.id == artboard_id => {
                    Some(changed.artboard.page_id.clone())
                }
                _ => None,
            })
            .or_else(|| self.page_id.clone())
    }

    /// The first artboard any change belongs to.
    pub(crate) fn first_artboard(&self) -> Option<ArtboardId> {
        self.changes
            .iter()
            .find_map(|change| change.artboard_id.clone())
            .or_else(|| self.artboards.keys().next().cloned())
    }
}
