//! The `.delight` store seen through the engine's [`DocumentRead`] and
//! [`DocumentStore`] traits.

use delight_engine::{Commit, DocumentRead, DocumentStore, Receipt, now_rfc3339};
use delight_protocol::sync::Change;
use delight_protocol::{
    Actor, ActorId, Artboard, ArtboardId, Asset, AssetId, ChangeSummary, CollectionId,
    ComponentDefinition, ComponentId, ExceptionId, HistoryEntry, Library, Node, NodeId,
    OperationId, Page, PageId, Policy, PolicyException, Project, ProtocolError, Variable,
    VariableCollection, VariableId,
};
use delight_store::{Store, UsageKind};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

/// Locks a mutex, carrying on after a panic in another holder: every value
/// guarded here stays consistent between statements.
pub(crate) fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(PoisonError::into_inner)
}

/// Every actor the runtime has seen, so a commit that only names its actor
/// can stamp the whole actor on its history entry.
#[derive(Clone, Debug, Default)]
pub struct Actors(Arc<Mutex<BTreeMap<ActorId, Actor>>>);

impl Actors {
    pub fn remember(&self, actor: &Actor) {
        lock(&self.0).insert(actor.id.clone(), actor.clone());
    }

    pub fn get(&self, id: &ActorId) -> Option<Actor> {
        lock(&self.0).get(id).cloned()
    }
}

/// One open `.delight` file, readable from any thread.
///
/// Reads that fail (a disk error) are logged and answered as missing; the
/// engine then refuses the write that needed them, and the store reports
/// the real error on the next commit.
pub struct StoreDoc {
    store: Mutex<Store>,
    project: Project,
    policy: Policy,
    library: Mutex<Option<Library>>,
    actors: Actors,
    /// Asset bytes the next commit stores with its `addAsset`.
    pending_content: Vec<Vec<u8>>,
    /// Where the nodes removed by the last commit lived, read before it.
    removed_nodes: BTreeMap<NodeId, ArtboardId>,
}

impl std::fmt::Debug for StoreDoc {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("StoreDoc")
            .field("project", &self.project.id)
            .finish_non_exhaustive()
    }
}

impl StoreDoc {
    pub fn new(store: Store, actors: Actors) -> Result<Self, ProtocolError> {
        let project = store.project()?;
        let policy = store.policy()?;
        Ok(Self {
            store: Mutex::new(store),
            project,
            policy,
            library: Mutex::new(None),
            actors,
            pending_content: Vec::new(),
            removed_nodes: BTreeMap::new(),
        })
    }

    /// Runs `f` on the store.
    pub fn store<T>(&self, f: impl FnOnce(&Store) -> T) -> T {
        f(&lock(&self.store))
    }

    /// Runs `f` on the store for a change outside the engine (checkpoints,
    /// restore), then rereads the cached records.
    pub fn store_mut<T>(&mut self, f: impl FnOnce(&mut Store) -> T) -> T {
        let out = f(&mut lock(&self.store));
        self.refresh();
        out
    }

    /// Bytes for the asset the next commit adds.
    pub fn stage_content(&mut self, bytes: Vec<u8>) {
        self.pending_content.push(bytes);
    }

    /// Drops staged bytes the last write did not use.
    pub fn clear_staged(&mut self) {
        self.pending_content.clear();
    }

    /// The artboard a node removed by the last commit belonged to.
    pub fn removed_node_artboard(&self, id: &str) -> Option<ArtboardId> {
        self.removed_nodes.get(&NodeId(id.to_owned())).cloned()
    }

    pub fn library(&self) -> Library {
        let mut cached = lock(&self.library);
        if let Some(library) = cached.as_ref() {
            return library.clone();
        }
        match lock(&self.store).library() {
            Ok(library) => {
                *cached = Some(library.clone());
                library
            }
            Err(error) => {
                // Not cached, so the next read tries the store again.
                tracing::warn!(%error, "reading the library failed");
                Library {
                    revision: self.project.library_revision,
                    collections: Vec::new(),
                    variables: Vec::new(),
                    components: Vec::new(),
                    assets: Vec::new(),
                }
            }
        }
    }

    fn refresh(&mut self) {
        let store = lock(&self.store);
        match store.project() {
            Ok(project) => self.project = project,
            Err(error) => tracing::warn!(%error, "rereading the project record failed"),
        }
        match store.policy() {
            Ok(policy) => self.policy = policy,
            Err(error) => tracing::warn!(%error, "rereading the policy failed"),
        }
        drop(store);
        *lock(&self.library) = None;
    }

    fn read<T: Default>(&self, f: impl FnOnce(&Store) -> delight_store::Result<T>) -> T {
        match f(&lock(&self.store)) {
            Ok(value) => value,
            Err(error) => {
                tracing::warn!(%error, "store read failed");
                T::default()
            }
        }
    }

    fn summarize(&self, commit: &Commit) -> ChangeSummary {
        let library = self.library();
        let store = lock(&self.store);
        let mut summary = ChangeSummary {
            created: 0,
            updated: 0,
            deleted: 0,
            artboard_ids: Vec::new(),
            component_ids: Vec::new(),
            variable_ids: Vec::new(),
        };
        let mut artboards = BTreeSet::new();
        let mut components = BTreeSet::new();
        let mut variables = BTreeSet::new();
        for change in &commit.changes {
            let existed = match change {
                Change::PageUpserted(changed) => {
                    Some(matches!(store.page(&changed.page.id), Ok(Some(_))))
                }
                Change::ArtboardUpserted(changed) => {
                    artboards.insert(changed.artboard.id.clone());
                    Some(matches!(store.artboard(&changed.artboard.id), Ok(Some(_))))
                }
                Change::NodeUpserted(changed) => {
                    artboards.insert(changed.node.artboard_id.clone());
                    Some(matches!(store.node(&changed.node.id), Ok(Some(_))))
                }
                Change::CollectionUpserted(changed) => Some(
                    library
                        .collections
                        .iter()
                        .any(|known| known.id == changed.collection.id),
                ),
                Change::VariableUpserted(changed) => {
                    variables.insert(changed.variable.id.clone());
                    Some(
                        library
                            .variables
                            .iter()
                            .any(|known| known.id == changed.variable.id),
                    )
                }
                Change::ComponentUpserted(changed) => {
                    components.insert(changed.component.id.clone());
                    Some(
                        library
                            .components
                            .iter()
                            .any(|known| known.id == changed.component.id),
                    )
                }
                Change::AssetUpserted(changed) => Some(
                    library
                        .assets
                        .iter()
                        .any(|known| known.id == changed.asset.id),
                ),
                Change::PageRemoved(_)
                | Change::ArtboardRemoved(_)
                | Change::NodeRemoved(_)
                | Change::CollectionRemoved(_)
                | Change::VariableRemoved(_)
                | Change::ComponentRemoved(_)
                | Change::AssetRemoved(_) => {
                    summary.deleted += 1;
                    if let Change::ArtboardRemoved(removed) = change {
                        artboards.insert(ArtboardId(removed.id.clone()));
                    }
                    if let Change::NodeRemoved(removed) = change
                        && let Some(artboard) = self.removed_nodes.get(&NodeId(removed.id.clone()))
                    {
                        artboards.insert(artboard.clone());
                    }
                    if let Change::ComponentRemoved(removed) = change {
                        components.insert(ComponentId(removed.id.clone()));
                    }
                    if let Change::VariableRemoved(removed) = change {
                        variables.insert(VariableId(removed.id.clone()));
                    }
                    None
                }
                _ => Some(true),
            };
            match existed {
                Some(true) => summary.updated += 1,
                Some(false) => summary.created += 1,
                None => {}
            }
        }
        summary.artboard_ids = artboards.into_iter().collect();
        summary.component_ids = components.into_iter().collect();
        summary.variable_ids = variables.into_iter().collect();
        summary
    }
}

impl DocumentRead for StoreDoc {
    fn project(&self) -> Project {
        self.project.clone()
    }

    fn policy(&self) -> Policy {
        self.policy.clone()
    }

    fn page(&self, id: &PageId) -> Option<Page> {
        self.read(|store| store.page(id))
    }

    fn pages(&self) -> Vec<Page> {
        self.read(|store| store.pages())
    }

    fn artboard(&self, id: &ArtboardId) -> Option<Artboard> {
        self.read(|store| store.artboard(id))
    }

    fn artboards_on_page(&self, page_id: &PageId) -> Vec<Artboard> {
        self.read(|store| store.artboards(page_id))
    }

    fn node(&self, id: &NodeId) -> Option<Node> {
        self.read(|store| store.node(id))
    }

    fn children(&self, artboard_id: &ArtboardId, parent_id: Option<&NodeId>) -> Vec<Node> {
        let store = lock(&self.store);
        match parent_id {
            None => match store.subtree(artboard_id, None, 1) {
                Ok(subtree) => subtree
                    .nodes
                    .into_iter()
                    .filter(|entry| entry.depth == 1)
                    .map(|entry| entry.node)
                    .collect(),
                Err(_) => Vec::new(),
            },
            Some(parent) => match store.subtree(artboard_id, Some(parent), 1) {
                Ok(subtree) => subtree
                    .nodes
                    .into_iter()
                    .filter(|entry| entry.depth == 1)
                    .map(|entry| entry.node)
                    .collect(),
                Err(_) => Vec::new(),
            },
        }
    }

    fn collection(&self, id: &CollectionId) -> Option<VariableCollection> {
        self.library()
            .collections
            .into_iter()
            .find(|candidate| candidate.id == *id)
    }

    fn collections(&self) -> Vec<VariableCollection> {
        self.library().collections
    }

    fn variable(&self, id: &VariableId) -> Option<Variable> {
        self.library()
            .variables
            .into_iter()
            .find(|candidate| candidate.id == *id)
    }

    fn variables(&self) -> Vec<Variable> {
        self.library().variables
    }

    fn component(&self, id: &ComponentId) -> Option<ComponentDefinition> {
        self.library()
            .components
            .into_iter()
            .find(|candidate| candidate.id == *id)
    }

    fn components(&self) -> Vec<ComponentDefinition> {
        self.library().components
    }

    fn asset(&self, id: &AssetId) -> Option<Asset> {
        self.library()
            .assets
            .into_iter()
            .find(|candidate| candidate.id == *id)
    }

    fn assets(&self) -> Vec<Asset> {
        self.library().assets
    }

    fn exception(&self, id: &ExceptionId) -> Option<PolicyException> {
        self.exceptions()
            .into_iter()
            .find(|candidate| candidate.id == *id)
    }

    fn exceptions(&self) -> Vec<PolicyException> {
        self.read(|store| store.exceptions())
    }

    fn variable_bindings(&self, id: &VariableId) -> Vec<NodeId> {
        node_usages(self, id.as_str())
    }

    fn component_instances(&self, id: &ComponentId) -> Vec<NodeId> {
        node_usages(self, id.as_str())
    }

    fn asset_users(&self, id: &AssetId) -> Vec<NodeId> {
        node_usages(self, id.as_str())
    }

    fn prototype_links_to(&self, target: &str) -> Vec<NodeId> {
        self.read(|store| store.prototype_links_to(target))
    }

    fn receipt(&self, operation_id: &OperationId) -> Option<Receipt> {
        self.read(|store| store.receipt(operation_id))
            .map(|receipt| Receipt {
                fingerprint: receipt.request_hash,
                result: receipt.result,
            })
    }
}

fn node_usages(doc: &StoreDoc, target: &str) -> Vec<NodeId> {
    doc.read(|store| store.usages(target))
        .into_iter()
        .filter(|usage| usage.kind == UsageKind::Node)
        .map(|usage| NodeId(usage.id))
        .collect()
}

impl DocumentStore for StoreDoc {
    fn commit(&mut self, commit: &Commit) -> Result<(), ProtocolError> {
        let mut removed = BTreeMap::new();
        {
            let store = lock(&self.store);
            for change in &commit.changes {
                if let Change::NodeRemoved(gone) = change {
                    let id = NodeId(gone.id.clone());
                    if let Ok(Some(node)) = store.node(&id) {
                        removed.insert(id, node.artboard_id);
                    }
                }
            }
        }
        self.removed_nodes = removed;

        let actor = self.actors.get(&commit.actor_id);
        let at = now_rfc3339();
        let result = &commit.receipt.result;
        let history = match (&actor, commit.changes.is_empty()) {
            (Some(actor), false) => {
                let summary = self.summarize(commit);
                let sequence = self.read(|store| store.next_history_sequence());
                Some(HistoryEntry {
                    sequence,
                    operation_id: commit.operation_id.clone(),
                    actor: actor.clone(),
                    label: commit.label.clone(),
                    at: at.clone(),
                    generation: result.generation,
                    document_revision: result.document_revision,
                    library_revision: result.library_revision,
                    artboards: result.artboards.clone(),
                    summary,
                    undoable: true,
                })
            }
            _ => None,
        };
        let stored = delight_store::Commit {
            receipt: delight_store::Receipt {
                operation_id: commit.operation_id.clone(),
                actor_id: commit.actor_id.clone(),
                request_hash: commit.receipt.fingerprint.clone(),
                committed_at: at,
                result: result.clone(),
            },
            expected: None,
            changes: commit.changes.clone(),
            history,
            actors: actor.into_iter().collect(),
            asset_content: std::mem::take(&mut self.pending_content),
        };
        let outcome = lock(&self.store).commit(&stored);
        self.refresh();
        outcome.map_err(ProtocolError::from)
    }
}
