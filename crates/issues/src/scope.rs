//! What a commit asks to be checked again.

use delight_engine::DocumentRead;
use delight_protocol::sync::Change;
use delight_protocol::{ArtboardId, ComponentId, ExceptionId, NodeId};
use std::collections::{BTreeMap, BTreeSet};

/// The part of the project a recheck covers.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct RecheckScope {
    /// Artboards to check: the changed nodes, or every node when `None`.
    pub artboards: BTreeMap<ArtboardId, Option<BTreeSet<NodeId>>>,
    /// Component definitions to check: the listed ones, or every one when
    /// the inner value is `None`. `None` checks no definitions.
    pub definitions: Option<Option<BTreeSet<ComponentId>>>,
    /// Every artboard, whatever `artboards` lists.
    pub everything: bool,
    /// Something was removed or an exception changed: findings on what is
    /// gone are dropped and exceptions are applied again, with no rule run.
    pub refresh: bool,
    /// Exceptions recorded or changed by this commit. They apply to the
    /// findings they cover now; older exceptions keep covering only the
    /// findings they already covered, until those elements change.
    pub new_exceptions: BTreeSet<ExceptionId>,
}

impl RecheckScope {
    /// Every artboard and every definition.
    pub fn everything() -> Self {
        Self {
            everything: true,
            definitions: Some(None),
            ..Self::default()
        }
    }

    /// One artboard, or one node on it.
    pub fn artboard(artboard_id: ArtboardId, node_id: Option<NodeId>) -> Self {
        let mut scope = Self::default();
        scope
            .artboards
            .insert(artboard_id, node_id.map(|id| BTreeSet::from([id])));
        scope
    }

    pub fn is_empty(&self) -> bool {
        !self.everything && self.artboards.is_empty() && self.definitions.is_none() && !self.refresh
    }

    /// Adds an artboard, widening an earlier node list to the whole
    /// artboard when `nodes` is `None`.
    fn add(&mut self, artboard_id: ArtboardId, nodes: Option<BTreeSet<NodeId>>) {
        match (self.artboards.get_mut(&artboard_id), nodes) {
            (Some(existing), Some(nodes)) => {
                if let Some(existing) = existing {
                    existing.extend(nodes);
                }
            }
            (Some(existing), None) => *existing = None,
            (None, nodes) => {
                self.artboards.insert(artboard_id, nodes);
            }
        }
    }

    fn add_node(&mut self, artboard_id: ArtboardId, node_id: NodeId) {
        self.add(artboard_id, Some(BTreeSet::from([node_id])));
    }

    fn add_definition(&mut self, component_id: ComponentId) {
        match &mut self.definitions {
            Some(None) => {}
            Some(Some(ids)) => {
                ids.insert(component_id);
            }
            None => self.definitions = Some(Some(BTreeSet::from([component_id]))),
        }
    }

    /// What `changes` (one commit, already applied to `view`) ask to be
    /// checked again:
    ///
    /// - a changed node is rechecked on its artboard;
    /// - a changed artboard (its modes, its size) is rechecked whole;
    /// - a changed component definition is rechecked, with every artboard
    ///   holding one of its instances;
    /// - a changed token or collection rechecks everything, since values
    ///   that copy a token depend on every token;
    /// - a policy change rechecks everything.
    ///
    /// Removals and exception changes set [`RecheckScope::refresh`]. A
    /// change with nothing to check gives an empty scope.
    pub fn from_changes(view: &dyn DocumentRead, changes: &[Change]) -> Self {
        let mut scope = Self::default();
        let mut whole_library = false;
        for change in changes {
            match change {
                Change::NodeUpserted(changed) => {
                    scope.add_node(changed.node.artboard_id.clone(), changed.node.id.clone());
                }
                Change::ArtboardUpserted(changed) => {
                    scope.add(changed.artboard.id.clone(), None);
                }
                Change::ComponentUpserted(changed) => {
                    let id = changed.component.id.clone();
                    for node_id in view.component_instances(&id) {
                        if let Some(node) = view.node(&node_id) {
                            scope.add_node(node.artboard_id, node.id);
                        }
                    }
                    scope.add_definition(id);
                }
                Change::ComponentRemoved(_)
                | Change::VariableUpserted(_)
                | Change::VariableRemoved(_)
                | Change::CollectionUpserted(_)
                | Change::CollectionRemoved(_)
                | Change::PolicyUpdated(_) => whole_library = true,
                Change::ExceptionUpserted(changed) => {
                    scope.refresh = true;
                    scope.new_exceptions.insert(changed.exception.id.clone());
                }
                Change::NodeRemoved(_)
                | Change::ArtboardRemoved(_)
                | Change::PageRemoved(_)
                | Change::ExceptionRemoved(_) => scope.refresh = true,
                Change::ProjectUpdated(_)
                | Change::PageUpserted(_)
                | Change::AssetUpserted(_)
                | Change::AssetRemoved(_)
                | Change::IssueUpserted(_)
                | Change::IssueRemoved(_) => {}
            }
        }
        if whole_library {
            return Self {
                refresh: scope.refresh,
                new_exceptions: scope.new_exceptions,
                ..Self::everything()
            };
        }
        scope
    }
}
