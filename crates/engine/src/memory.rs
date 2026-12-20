//! An in-memory project, the stand-in for the store in tests and examples.

use crate::read::{Commit, DocumentRead, DocumentStore, Receipt};
use delight_protocol::sync::Change;
use delight_protocol::{
    Artboard, ArtboardId, Asset, AssetId, CollectionId, ComponentDefinition, ComponentId,
    Enforcement, ExceptionId, FORMAT_VERSION, Generation, Node, NodeId, OperationId, Page, PageId,
    Policy, PolicyException, Project, ProjectId, PropValue, ProtocolError, Variable,
    VariableCollection, VariableId,
};
use std::collections::{BTreeMap, BTreeSet};

type ChildKey = (ArtboardId, Option<NodeId>);

/// A whole project held in memory. Implements [`DocumentRead`] and
/// [`DocumentStore`]; the `seed_*` methods fill it without going through
/// the engine.
#[derive(Clone, Debug)]
pub struct MemoryDocument {
    project: Project,
    policy: Policy,
    pages: BTreeMap<PageId, Page>,
    artboards: BTreeMap<ArtboardId, Artboard>,
    nodes: BTreeMap<NodeId, Node>,
    children: BTreeMap<ChildKey, BTreeSet<NodeId>>,
    collections: BTreeMap<CollectionId, VariableCollection>,
    variables: BTreeMap<VariableId, Variable>,
    components: BTreeMap<ComponentId, ComponentDefinition>,
    assets: BTreeMap<AssetId, Asset>,
    exceptions: BTreeMap<ExceptionId, PolicyException>,
    receipts: BTreeMap<OperationId, Receipt>,
}

impl MemoryDocument {
    /// An empty project at generation 0 with Guided enforcement.
    pub fn new(project_id: ProjectId, name: impl Into<String>) -> Self {
        let now = crate::time::now_rfc3339();
        Self {
            project: Project {
                id: project_id,
                name: name.into(),
                format_version: FORMAT_VERSION,
                generation: 0,
                document_revision: 0,
                library_revision: 0,
                created_at: now.clone(),
                updated_at: now,
            },
            policy: Policy {
                enforcement: Enforcement::Guided,
                rules: Vec::new(),
            },
            pages: BTreeMap::new(),
            artboards: BTreeMap::new(),
            nodes: BTreeMap::new(),
            children: BTreeMap::new(),
            collections: BTreeMap::new(),
            variables: BTreeMap::new(),
            components: BTreeMap::new(),
            assets: BTreeMap::new(),
            exceptions: BTreeMap::new(),
            receipts: BTreeMap::new(),
        }
    }

    pub fn seed_page(&mut self, page: Page) -> &mut Self {
        self.pages.insert(page.id.clone(), page);
        self
    }

    pub fn seed_artboard(&mut self, artboard: Artboard) -> &mut Self {
        self.artboards.insert(artboard.id.clone(), artboard);
        self
    }

    pub fn seed_node(&mut self, node: Node) -> &mut Self {
        self.upsert_node(node);
        self
    }

    pub fn seed_collection(&mut self, collection: VariableCollection) -> &mut Self {
        self.collections.insert(collection.id.clone(), collection);
        self
    }

    pub fn seed_variable(&mut self, variable: Variable) -> &mut Self {
        self.variables.insert(variable.id.clone(), variable);
        self
    }

    pub fn seed_component(&mut self, component: ComponentDefinition) -> &mut Self {
        self.components.insert(component.id.clone(), component);
        self
    }

    pub fn seed_asset(&mut self, asset: Asset) -> &mut Self {
        self.assets.insert(asset.id.clone(), asset);
        self
    }

    pub fn seed_policy(&mut self, policy: Policy) -> &mut Self {
        self.policy = policy;
        self
    }

    /// Sets the project's revision counters, for seeding.
    pub fn seed_revisions(
        &mut self,
        generation: Generation,
        document_revision: u64,
        library_revision: u64,
    ) -> &mut Self {
        self.project.generation = generation;
        self.project.document_revision = document_revision;
        self.project.library_revision = library_revision;
        self
    }

    /// Stand-in for a checkpoint restore: advances the generation, which
    /// invalidates every outstanding write made against the old one.
    pub fn advance_generation(&mut self) -> Generation {
        self.project.generation += 1;
        self.project.generation
    }

    /// How many nodes the project holds.
    pub fn node_count(&self) -> usize {
        self.nodes.len()
    }

    /// How many receipts are stored.
    pub fn receipt_count(&self) -> usize {
        self.receipts.len()
    }

    fn upsert_node(&mut self, node: Node) {
        if let Some(old) = self.nodes.get(&node.id) {
            let key = (old.artboard_id.clone(), old.parent_id.clone());
            if let Some(set) = self.children.get_mut(&key) {
                set.remove(&node.id);
            }
        }
        self.children
            .entry((node.artboard_id.clone(), node.parent_id.clone()))
            .or_default()
            .insert(node.id.clone());
        self.nodes.insert(node.id.clone(), node);
    }

    fn remove_node(&mut self, id: &NodeId) {
        if let Some(old) = self.nodes.remove(id) {
            let key = (old.artboard_id, old.parent_id);
            if let Some(set) = self.children.get_mut(&key) {
                set.remove(id);
            }
        }
    }

    fn apply_change(&mut self, change: &Change) {
        match change {
            Change::ProjectUpdated(changed) => self.project = changed.project.clone(),
            Change::PageUpserted(changed) => {
                self.pages
                    .insert(changed.page.id.clone(), changed.page.clone());
            }
            Change::PageRemoved(removed) => {
                self.pages.remove(&PageId(removed.id.clone()));
            }
            Change::ArtboardUpserted(changed) => {
                self.artboards
                    .insert(changed.artboard.id.clone(), changed.artboard.clone());
            }
            Change::ArtboardRemoved(removed) => {
                self.artboards.remove(&ArtboardId(removed.id.clone()));
            }
            Change::NodeUpserted(changed) => self.upsert_node(changed.node.clone()),
            Change::NodeRemoved(removed) => self.remove_node(&NodeId(removed.id.clone())),
            Change::CollectionUpserted(changed) => {
                self.collections
                    .insert(changed.collection.id.clone(), changed.collection.clone());
            }
            Change::CollectionRemoved(removed) => {
                self.collections.remove(&CollectionId(removed.id.clone()));
            }
            Change::VariableUpserted(changed) => {
                self.variables
                    .insert(changed.variable.id.clone(), changed.variable.clone());
            }
            Change::VariableRemoved(removed) => {
                self.variables.remove(&VariableId(removed.id.clone()));
            }
            Change::ComponentUpserted(changed) => {
                self.components
                    .insert(changed.component.id.clone(), (*changed.component).clone());
            }
            Change::ComponentRemoved(removed) => {
                self.components.remove(&ComponentId(removed.id.clone()));
            }
            Change::AssetUpserted(changed) => {
                self.assets
                    .insert(changed.asset.id.clone(), changed.asset.clone());
            }
            Change::AssetRemoved(removed) => {
                self.assets.remove(&AssetId(removed.id.clone()));
            }
            Change::PolicyUpdated(changed) => self.policy = changed.policy.clone(),
            Change::ExceptionUpserted(changed) => {
                self.exceptions
                    .insert(changed.exception.id.clone(), changed.exception.clone());
            }
            Change::ExceptionRemoved(removed) => {
                self.exceptions.remove(&ExceptionId(removed.id.clone()));
            }
            // Issues are owned by the lint and render pipeline, not the
            // document.
            Change::IssueUpserted(_) | Change::IssueRemoved(_) => {}
        }
    }

    fn nodes_matching(&self, test: impl Fn(&Node) -> bool) -> Vec<NodeId> {
        self.nodes
            .values()
            .filter(|node| test(node))
            .map(|node| node.id.clone())
            .collect()
    }
}

impl DocumentRead for MemoryDocument {
    fn project(&self) -> Project {
        self.project.clone()
    }

    fn policy(&self) -> Policy {
        self.policy.clone()
    }

    fn page(&self, id: &PageId) -> Option<Page> {
        self.pages.get(id).cloned()
    }

    fn pages(&self) -> Vec<Page> {
        self.pages.values().cloned().collect()
    }

    fn artboard(&self, id: &ArtboardId) -> Option<Artboard> {
        self.artboards.get(id).cloned()
    }

    fn artboards_on_page(&self, page_id: &PageId) -> Vec<Artboard> {
        self.artboards
            .values()
            .filter(|artboard| &artboard.page_id == page_id)
            .cloned()
            .collect()
    }

    fn node(&self, id: &NodeId) -> Option<Node> {
        self.nodes.get(id).cloned()
    }

    fn children(&self, artboard_id: &ArtboardId, parent_id: Option<&NodeId>) -> Vec<Node> {
        let key = (artboard_id.clone(), parent_id.cloned());
        self.children
            .get(&key)
            .map(|ids| {
                ids.iter()
                    .filter_map(|id| self.nodes.get(id).cloned())
                    .collect()
            })
            .unwrap_or_default()
    }

    fn collection(&self, id: &CollectionId) -> Option<VariableCollection> {
        self.collections.get(id).cloned()
    }

    fn collections(&self) -> Vec<VariableCollection> {
        self.collections.values().cloned().collect()
    }

    fn variable(&self, id: &VariableId) -> Option<Variable> {
        self.variables.get(id).cloned()
    }

    fn variables(&self) -> Vec<Variable> {
        self.variables.values().cloned().collect()
    }

    fn component(&self, id: &ComponentId) -> Option<ComponentDefinition> {
        self.components.get(id).cloned()
    }

    fn components(&self) -> Vec<ComponentDefinition> {
        self.components.values().cloned().collect()
    }

    fn asset(&self, id: &AssetId) -> Option<Asset> {
        self.assets.get(id).cloned()
    }

    fn assets(&self) -> Vec<Asset> {
        self.assets.values().cloned().collect()
    }

    fn exception(&self, id: &ExceptionId) -> Option<PolicyException> {
        self.exceptions.get(id).cloned()
    }

    fn exceptions(&self) -> Vec<PolicyException> {
        self.exceptions.values().cloned().collect()
    }

    fn variable_bindings(&self, id: &VariableId) -> Vec<NodeId> {
        self.nodes_matching(|node| crate::validate::node_binds(node, id))
    }

    fn component_instances(&self, id: &ComponentId) -> Vec<NodeId> {
        self.nodes_matching(|node| {
            node.instance
                .as_ref()
                .is_some_and(|instance| &instance.component_id == id)
        })
    }

    fn asset_users(&self, id: &AssetId) -> Vec<NodeId> {
        self.nodes_matching(|node| {
            matches!(
                node.props.get(&delight_protocol::PropKey::new("assetId")),
                Some(PropValue::String(value)) if value.value == id.0
            )
        })
    }

    fn prototype_links_to(&self, target: &str) -> Vec<NodeId> {
        self.nodes_matching(|node| {
            node.interactions.iter().any(|interaction| {
                interaction
                    .artboard()
                    .is_some_and(|id| id.as_str() == target)
                    || interaction.node().is_some_and(|id| id.as_str() == target)
            })
        })
    }

    fn receipt(&self, operation_id: &OperationId) -> Option<Receipt> {
        self.receipts.get(operation_id).cloned()
    }
}

impl DocumentStore for MemoryDocument {
    fn commit(&mut self, commit: &Commit) -> Result<(), ProtocolError> {
        for change in &commit.changes {
            self.apply_change(change);
        }
        self.project = commit.project.clone();
        self.receipts
            .insert(commit.operation_id.clone(), commit.receipt.clone());
        Ok(())
    }
}
