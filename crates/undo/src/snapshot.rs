//! What undo reads of a project: a [`Source`], and [`Snapshot`]s of the
//! parts one write or one undo needs.

use crate::record::{Entity, Record};
use delight_protocol::{
    Actor, ActorId, Artboard, ArtboardId, ComponentDefinition, ComponentId, Node, NodeId, Page,
    PageId, Project, ProtocolError, Variable, VariableId,
};
use std::collections::{BTreeMap, BTreeSet};

/// Read access to one project as it is now.
///
/// The server implements it over the runtime; tests implement it over the
/// write engine's in-memory document.
pub trait Source {
    fn project(&self) -> Result<Project, ProtocolError>;
    fn pages(&self) -> Result<Vec<Page>, ProtocolError>;
    /// Every artboard of the project, on every page.
    fn artboards(&self) -> Result<Vec<Artboard>, ProtocolError>;
    /// Every node of one artboard.
    fn nodes(&self, artboard: &ArtboardId) -> Result<Vec<Node>, ProtocolError>;
    /// The artboard a node is on, if it exists.
    fn locate_node(&self, node: &NodeId) -> Result<Option<ArtboardId>, ProtocolError>;
    fn variables(&self) -> Result<Vec<Variable>, ProtocolError>;
    /// One component definition, if it is in the library. Undo reads the
    /// ones a restored prototype `set` or `toggle` names.
    fn component(&self, id: &ComponentId) -> Result<Option<ComponentDefinition>, ProtocolError>;
    /// One node, if it exists.
    fn node(&self, id: &NodeId) -> Result<Option<Node>, ProtocolError> {
        let Some(artboard) = self.locate_node(id)? else {
            return Ok(None);
        };
        Ok(self
            .nodes(&artboard)?
            .into_iter()
            .find(|node| node.id == *id))
    }
    /// A node and every node under it, or nothing when it does not exist.
    fn subtree(&self, id: &NodeId) -> Result<Vec<Node>, ProtocolError> {
        let Some(artboard) = self.locate_node(id)? else {
            return Ok(Vec::new());
        };
        Ok(descendants(self.nodes(&artboard)?, id))
    }
    /// An actor by ID, for naming who made a conflicting change.
    fn actor(&self, id: &ActorId) -> Option<Actor> {
        let _ = id;
        None
    }
}

/// `root` and every node under it, out of all the nodes of its artboard.
pub fn descendants(nodes: Vec<Node>, root: &NodeId) -> Vec<Node> {
    let mut children: BTreeMap<Option<NodeId>, Vec<Node>> = BTreeMap::new();
    let mut found = None;
    for node in nodes {
        if node.id == *root {
            found = Some(node);
        } else {
            children
                .entry(node.parent_id.clone())
                .or_default()
                .push(node);
        }
    }
    let Some(root) = found else {
        return Vec::new();
    };
    let mut out = Vec::new();
    let mut next = vec![root];
    while let Some(node) = next.pop() {
        if let Some(below) = children.remove(&Some(node.id.clone())) {
            next.extend(below);
        }
        out.push(node);
    }
    out
}

/// Which parts of a project to read beyond its outline (project, pages and
/// artboard records, which are always read).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Scope {
    /// Artboards whose nodes are all read.
    pub artboards: BTreeSet<ArtboardId>,
    /// Nodes read with everything under them.
    pub subtrees: BTreeSet<NodeId>,
    /// Nodes read on their own.
    pub nodes: BTreeSet<NodeId>,
    pub variables: bool,
}

/// Part of a project at one moment: always the outline, and the nodes of
/// the artboards and the variables its scope asked for.
#[derive(Clone, Debug)]
pub struct Snapshot {
    pub project: Project,
    pub pages: BTreeMap<PageId, Page>,
    pub artboards: BTreeMap<ArtboardId, Artboard>,
    /// Nodes read, per artboard: every node of the artboards in `full`,
    /// and only the nodes asked for on the others.
    pub nodes: BTreeMap<ArtboardId, BTreeMap<NodeId, Node>>,
    /// Artboards whose nodes were all read.
    pub full: BTreeSet<ArtboardId>,
    /// Present when variables were read.
    pub variables: Option<BTreeMap<VariableId, Variable>>,
    /// Component definitions read for prototype interactions undo may put
    /// back. A definition missing here is not in the library.
    pub components: BTreeMap<ComponentId, ComponentDefinition>,
}

impl Snapshot {
    /// Reads the outline and everything `scope` names.
    pub fn load<S: Source + ?Sized>(source: &S, scope: &Scope) -> Result<Self, ProtocolError> {
        let mut snapshot = Self::outline(source)?;
        for id in &scope.artboards {
            snapshot.load_artboard(source, id)?;
        }
        for id in &scope.subtrees {
            let nodes = source.subtree(id)?;
            snapshot.add_nodes(nodes);
        }
        for id in &scope.nodes {
            if let Some(node) = source.node(id)? {
                snapshot.add_nodes([node]);
            }
        }
        if scope.variables {
            snapshot.load_variables(source)?;
        }
        Ok(snapshot)
    }

    /// Reads only the project, its pages and its artboard records.
    pub fn outline<S: Source + ?Sized>(source: &S) -> Result<Self, ProtocolError> {
        Ok(Self {
            project: source.project()?,
            pages: source
                .pages()?
                .into_iter()
                .map(|page| (page.id.clone(), page))
                .collect(),
            artboards: source
                .artboards()?
                .into_iter()
                .map(|artboard| (artboard.id.clone(), artboard))
                .collect(),
            nodes: BTreeMap::new(),
            components: BTreeMap::new(),
            full: BTreeSet::new(),
            variables: None,
        })
    }

    /// Adds nodes read on their own. A node already read stays as it was.
    fn add_nodes(&mut self, nodes: impl IntoIterator<Item = Node>) {
        for node in nodes {
            if self.full.contains(&node.artboard_id) || self.node(&node.id).is_some() {
                continue;
            }
            self.nodes
                .entry(node.artboard_id.clone())
                .or_default()
                .insert(node.id.clone(), node);
        }
    }

    /// Reads one artboard's nodes, unless they are read already or the
    /// artboard does not exist.
    pub fn load_artboard<S: Source + ?Sized>(
        &mut self,
        source: &S,
        id: &ArtboardId,
    ) -> Result<(), ProtocolError> {
        if self.full.contains(id) || !self.artboards.contains_key(id) {
            return Ok(());
        }
        // Nodes read on their own may have moved here from another artboard
        // in this snapshot's view; the artboard's own read wins.
        for nodes in self.nodes.values_mut() {
            nodes.retain(|_, node| node.artboard_id != *id);
        }
        let nodes = source
            .nodes(id)?
            .into_iter()
            .map(|node| (node.id.clone(), node))
            .collect();
        self.nodes.insert(id.clone(), nodes);
        self.full.insert(id.clone());
        Ok(())
    }

    pub fn load_variables<S: Source + ?Sized>(&mut self, source: &S) -> Result<(), ProtocolError> {
        if self.variables.is_none() {
            self.variables = Some(
                source
                    .variables()?
                    .into_iter()
                    .map(|variable| (variable.id.clone(), variable))
                    .collect(),
            );
        }
        Ok(())
    }

    /// Makes sure a node is read if it exists anywhere in the project.
    pub fn find_node<S: Source + ?Sized>(
        &mut self,
        source: &S,
        id: &NodeId,
    ) -> Result<(), ProtocolError> {
        if self.node(id).is_some() {
            return Ok(());
        }
        if let Some(artboard) = source.locate_node(id)? {
            self.load_artboard(source, &artboard)?;
        }
        Ok(())
    }

    /// The artboards whose nodes were all read.
    pub fn scope(&self) -> Scope {
        Scope {
            artboards: self.full.clone(),
            variables: self.variables.is_some(),
            ..Scope::default()
        }
    }

    pub fn node(&self, id: &NodeId) -> Option<&Node> {
        self.nodes.values().find_map(|nodes| nodes.get(id))
    }

    /// Whether any of this artboard's nodes were read.
    pub fn has_nodes_of(&self, artboard: &ArtboardId) -> bool {
        self.nodes.contains_key(artboard)
    }

    /// The record of an entity as it is in this snapshot, if it exists.
    /// A node on an artboard that was not read counts as missing.
    pub fn record(&self, entity: &Entity) -> Option<Record> {
        match entity {
            Entity::Project => Some(Record::Project(self.project.clone())),
            Entity::Page(id) => self.pages.get(id).cloned().map(Record::Page),
            Entity::Artboard(id) => self.artboards.get(id).cloned().map(Record::Artboard),
            Entity::Node(id) => self.node(id).cloned().map(Record::Node),
            Entity::Variable(id) => self
                .variables
                .as_ref()
                .and_then(|variables| variables.get(id))
                .cloned()
                .map(Record::Variable),
        }
    }

    /// Pages in order.
    pub fn sorted_pages(&self) -> Vec<&Page> {
        let mut pages: Vec<_> = self.pages.values().collect();
        pages.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));
        pages
    }

    /// Artboards of one page in order.
    pub fn artboards_on(&self, page: &PageId) -> Vec<&Artboard> {
        let mut artboards: Vec<_> = self
            .artboards
            .values()
            .filter(|artboard| artboard.page_id == *page)
            .collect();
        artboards.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));
        artboards
    }

    /// Direct children of an artboard (`parent` `None`) or of a node, in
    /// order. Empty when the artboard's nodes were not read.
    pub fn children(&self, artboard: &ArtboardId, parent: Option<&NodeId>) -> Vec<&Node> {
        let mut children: Vec<_> = self
            .nodes
            .get(artboard)
            .into_iter()
            .flat_map(|nodes| nodes.values())
            .filter(|node| node.parent_id.as_ref() == parent)
            .collect();
        children.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));
        children
    }
}
