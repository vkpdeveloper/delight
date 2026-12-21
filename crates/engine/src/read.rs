//! How the engine reads a project and how a commit is handed to the store.

use delight_protocol::sync::{Change, CursorTarget};
use delight_protocol::{
    ActorId, Artboard, ArtboardId, Asset, AssetId, CollectionId, ComponentDefinition, ComponentId,
    ExceptionId, Node, NodeId, OperationId, Page, PageId, Policy, PolicyException, Project,
    Variable, VariableCollection, VariableId, WriteResult,
};
use std::collections::BTreeSet;

/// The stored answer to a committed write, kept under its operation ID so a
/// retry returns the original result instead of applying the batch again.
#[derive(Clone, Debug, PartialEq)]
pub struct Receipt {
    /// [`crate::request_fingerprint`] of the request that committed.
    pub fingerprint: String,
    pub result: WriteResult,
}

/// Read access to one project at one moment.
///
/// The store implements this on the `.delight` file (W2-01);
/// [`crate::MemoryDocument`] implements it in memory. Lists may come back in
/// any order. Lookups of something that does not exist return `None`.
pub trait DocumentRead {
    fn project(&self) -> Project;
    fn policy(&self) -> Policy;

    fn page(&self, id: &PageId) -> Option<Page>;
    fn pages(&self) -> Vec<Page>;

    fn artboard(&self, id: &ArtboardId) -> Option<Artboard>;
    fn artboards_on_page(&self, page_id: &PageId) -> Vec<Artboard>;

    fn node(&self, id: &NodeId) -> Option<Node>;
    /// Direct children of an artboard (`parent_id` `None`) or of a node.
    fn children(&self, artboard_id: &ArtboardId, parent_id: Option<&NodeId>) -> Vec<Node>;

    fn collection(&self, id: &CollectionId) -> Option<VariableCollection>;
    fn collections(&self) -> Vec<VariableCollection>;
    fn variable(&self, id: &VariableId) -> Option<Variable>;
    fn variables(&self) -> Vec<Variable>;
    fn component(&self, id: &ComponentId) -> Option<ComponentDefinition>;
    fn components(&self) -> Vec<ComponentDefinition>;
    fn asset(&self, id: &AssetId) -> Option<Asset>;
    fn assets(&self) -> Vec<Asset>;
    fn exception(&self, id: &ExceptionId) -> Option<PolicyException>;
    fn exceptions(&self) -> Vec<PolicyException>;

    /// Nodes with a `token` property bound to this variable.
    fn variable_bindings(&self, id: &VariableId) -> Vec<NodeId>;
    /// Instance nodes linked to this component.
    fn component_instances(&self, id: &ComponentId) -> Vec<NodeId>;
    /// Image nodes whose `assetId` names this asset.
    fn asset_users(&self, id: &AssetId) -> Vec<NodeId>;
    /// Nodes with an interaction that names this artboard or node (an
    /// `ab_…` or `n_…` ID), so findings about broken prototype links can be
    /// checked again when it is deleted or comes back. A store that keeps
    /// no index of them returns nothing.
    fn prototype_links_to(&self, target: &str) -> Vec<NodeId> {
        let _ = target;
        Vec::new()
    }

    /// The receipt stored for an operation ID, if that write committed.
    fn receipt(&self, operation_id: &OperationId) -> Option<Receipt>;
}

/// Children sorted by `order` (byte order), then by ID.
pub fn sorted_children(
    view: &dyn DocumentRead,
    artboard_id: &ArtboardId,
    parent_id: Option<&NodeId>,
) -> Vec<Node> {
    let mut children = view.children(artboard_id, parent_id);
    children.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));
    children
}

/// Everything one committed write changes, applied by the store in one
/// transaction.
#[derive(Clone, Debug, PartialEq)]
pub struct Commit {
    pub operation_id: OperationId,
    pub actor_id: ActorId,
    pub label: Option<String>,
    /// The project record after the write, with its new revisions.
    pub project: Project,
    /// Whole-record upserts and removals, in the order they happened.
    pub changes: Vec<Change>,
    /// Stored under the operation ID.
    pub receipt: Receipt,
    /// Where the writer worked: the first created or changed node. The sync
    /// hub sends it in the writer's presence and in each patch.
    pub cursor: Option<CursorTarget>,
    /// Artboards whose own record changed in this write: created, renamed,
    /// resized, given new modes or moved. An artboard that only took a new
    /// revision because its layers changed is not listed, so checks can
    /// look at just the changed layers instead of the whole artboard.
    pub reshaped_artboards: BTreeSet<ArtboardId>,
}

impl Commit {
    /// Whether the write changed nothing (it still stores its receipt).
    pub fn is_empty(&self) -> bool {
        self.changes.is_empty()
    }
}

/// A store the engine can commit to.
pub trait DocumentStore: DocumentRead {
    /// Applies a commit atomically: every change, the project record and the
    /// receipt, durably, or nothing.
    fn commit(&mut self, commit: &Commit) -> Result<(), delight_protocol::ProtocolError>;
}
