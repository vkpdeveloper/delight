//! What undo reads of a project: a [`Source`], and [`Snapshot`]s of the
//! parts one write or one undo needs.

use crate::record::{Entity, Record};
use delight_protocol::{
    Actor, ActorId, Artboard, ArtboardId, Node, NodeId, Page, PageId, Project, ProtocolError,
    Variable, VariableId,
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
    /// An actor by ID, for naming who made a conflicting change.
    fn actor(&self, id: &ActorId) -> Option<Actor> {
        let _ = id;
        None
    }
}

/// Which parts of a project to read beyond its outline (project, pages and
/// artboard records, which are always read).
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Scope {
    /// Artboards whose nodes are read.
    pub artboards: BTreeSet<ArtboardId>,
    pub variables: bool,
}

/// Part of a project at one moment: always the outline, and the nodes of
/// the artboards and the variables its scope asked for.
#[derive(Clone, Debug)]
pub struct Snapshot {
    pub project: Project,
    pub pages: BTreeMap<PageId, Page>,
    pub artboards: BTreeMap<ArtboardId, Artboard>,
    /// Nodes of the artboards read, per artboard.
    pub nodes: BTreeMap<ArtboardId, BTreeMap<NodeId, Node>>,
    /// Present when variables were read.
    pub variables: Option<BTreeMap<VariableId, Variable>>,
}

impl Snapshot {
    /// Reads the outline and everything `scope` names.
    pub fn load<S: Source + ?Sized>(source: &S, scope: &Scope) -> Result<Self, ProtocolError> {
        let mut snapshot = Self::outline(source)?;
        for id in &scope.artboards {
            snapshot.load_artboard(source, id)?;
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
            variables: None,
        })
    }

    /// Reads one artboard's nodes, unless they are read already or the
    /// artboard does not exist.
    pub fn load_artboard<S: Source + ?Sized>(
        &mut self,
        source: &S,
        id: &ArtboardId,
    ) -> Result<(), ProtocolError> {
        if self.nodes.contains_key(id) || !self.artboards.contains_key(id) {
            return Ok(());
        }
        let nodes = source
            .nodes(id)?
            .into_iter()
            .map(|node| (node.id.clone(), node))
            .collect();
        self.nodes.insert(id.clone(), nodes);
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

    /// The artboards whose nodes were read.
    pub fn scope(&self) -> Scope {
        Scope {
            artboards: self.nodes.keys().cloned().collect(),
            variables: self.variables.is_some(),
        }
    }

    pub fn node(&self, id: &NodeId) -> Option<&Node> {
        self.nodes.values().find_map(|nodes| nodes.get(id))
    }

    /// Whether this artboard's nodes were read.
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
