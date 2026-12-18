//! The complete state of a project at one moment, the input and output of
//! checkpoints.

use crate::error::{HistoryError, Result};
use delight_protocol::{
    Artboard, ArtboardId, Asset, AssetId, CollectionId, ComponentDefinition, ComponentId,
    CurrentRevisions, Library, Node, NodeId, Page, PageId, Policy, PolicyException, Project,
    Variable, VariableCollection, VariableId,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

/// One artboard with all of its nodes. This is the unit checkpoints share
/// between versions: an unchanged artboard is stored once, however many
/// checkpoints include it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArtboardSnapshot {
    pub artboard: Artboard,
    /// Every node of the artboard, sorted by ID so the same content always
    /// encodes to the same bytes.
    pub nodes: Vec<Node>,
}

impl ArtboardSnapshot {
    pub fn new(artboard: Artboard, mut nodes: Vec<Node>) -> Self {
        nodes.sort_by(|a, b| a.id.cmp(&b.id));
        Self { artboard, nodes }
    }

    pub fn node(&self, id: &NodeId) -> Option<&Node> {
        self.nodes.iter().find(|node| &node.id == id)
    }
}

/// Everything a checkpoint keeps: project settings, page order, artboard
/// geometry and nodes, the library (collections and modes, variables,
/// component definitions, assets), the rules and their exceptions.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProjectState {
    pub project: Project,
    pub pages: Vec<Page>,
    pub artboards: Vec<ArtboardSnapshot>,
    pub library: Library,
    pub policy: Policy,
    #[serde(default)]
    pub exceptions: Vec<PolicyException>,
}

impl ProjectState {
    /// Sorts every list into its canonical order: pages by order key, and
    /// artboards, nodes, library entries and exceptions by ID. Checkpoints
    /// always hand back normalized states.
    pub fn normalize(&mut self) {
        self.pages
            .sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));
        self.artboards
            .sort_by(|a, b| a.artboard.id.cmp(&b.artboard.id));
        for snapshot in &mut self.artboards {
            snapshot.nodes.sort_by(|a, b| a.id.cmp(&b.id));
        }
        self.library.collections.sort_by(|a, b| a.id.cmp(&b.id));
        self.library.variables.sort_by(|a, b| a.id.cmp(&b.id));
        self.library.components.sort_by(|a, b| a.id.cmp(&b.id));
        self.library.assets.sort_by(|a, b| a.id.cmp(&b.id));
        self.exceptions.sort_by(|a, b| a.id.cmp(&b.id));
    }

    /// The same state, normalized.
    pub fn normalized(mut self) -> Self {
        self.normalize();
        self
    }

    pub fn page(&self, id: &PageId) -> Option<&Page> {
        self.pages.iter().find(|page| &page.id == id)
    }

    pub fn artboard(&self, id: &ArtboardId) -> Option<&ArtboardSnapshot> {
        self.artboards
            .iter()
            .find(|snapshot| &snapshot.artboard.id == id)
    }

    pub fn collection(&self, id: &CollectionId) -> Option<&VariableCollection> {
        self.library
            .collections
            .iter()
            .find(|collection| &collection.id == id)
    }

    pub fn variable(&self, id: &VariableId) -> Option<&Variable> {
        self.library
            .variables
            .iter()
            .find(|variable| &variable.id == id)
    }

    pub fn component(&self, id: &ComponentId) -> Option<&ComponentDefinition> {
        self.library
            .components
            .iter()
            .find(|component| &component.id == id)
    }

    pub fn asset(&self, id: &AssetId) -> Option<&Asset> {
        self.library.assets.iter().find(|asset| &asset.id == id)
    }

    /// The project's revisions, for errors that carry them.
    pub fn current_revisions(&self) -> CurrentRevisions {
        CurrentRevisions {
            generation: self.project.generation,
            document_revision: self.project.document_revision,
            library_revision: self.project.library_revision,
            artboards: self
                .artboards
                .iter()
                .map(|snapshot| (snapshot.artboard.id.clone(), snapshot.artboard.revision))
                .collect::<BTreeMap<_, _>>(),
        }
    }

    /// Checks that the state is self-consistent enough to snapshot: IDs are
    /// unique and every node belongs to the artboard that holds it.
    pub fn check(&self) -> Result<()> {
        unique(self.pages.iter().map(|page| page.id.as_str()), "pages")?;
        unique(
            self.artboards
                .iter()
                .map(|snapshot| snapshot.artboard.id.as_str()),
            "artboards",
        )?;
        unique(
            self.artboards
                .iter()
                .flat_map(|snapshot| snapshot.nodes.iter().map(|node| node.id.as_str())),
            "nodes",
        )?;
        unique(
            self.library
                .collections
                .iter()
                .map(|collection| collection.id.as_str()),
            "library.collections",
        )?;
        unique(
            self.library
                .variables
                .iter()
                .map(|variable| variable.id.as_str()),
            "library.variables",
        )?;
        unique(
            self.library
                .components
                .iter()
                .map(|component| component.id.as_str()),
            "library.components",
        )?;
        unique(
            self.library.assets.iter().map(|asset| asset.id.as_str()),
            "library.assets",
        )?;
        unique(
            self.exceptions
                .iter()
                .map(|exception| exception.id.as_str()),
            "exceptions",
        )?;
        for snapshot in &self.artboards {
            if let Some(node) = snapshot
                .nodes
                .iter()
                .find(|node| node.artboard_id != snapshot.artboard.id)
            {
                return Err(HistoryError::invalid(format!(
                    "Node `{}` names artboard `{}` but is stored under `{}`.",
                    node.id, node.artboard_id, snapshot.artboard.id
                ))
                .with_path(format!("artboards.{}.nodes", snapshot.artboard.id)));
            }
        }
        Ok(())
    }
}

fn unique<'a>(ids: impl Iterator<Item = &'a str>, path: &str) -> Result<()> {
    let mut seen = BTreeSet::new();
    for id in ids {
        if !seen.insert(id) {
            return Err(
                HistoryError::invalid(format!("`{id}` appears twice in {path}.")).with_path(path),
            );
        }
    }
    Ok(())
}
