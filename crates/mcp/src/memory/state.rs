//! The stand-in's data for one project.

use delight_protocol::mcp::{ProjectSummary, SharedSelection};
use delight_protocol::{
    Actor, Artboard, ArtboardId, AssetId, Checkpoint, CheckpointId, HistoryEntry, Issue, Library,
    Node, OperationId, Page, Policy, PolicyException, Project, WriteResult,
};
use std::collections::BTreeMap;

/// Everything a checkpoint captures and a write changes.
#[derive(Clone, Debug, PartialEq)]
pub struct ProjectState {
    pub project: Project,
    pub file_name: String,
    pub open: bool,
    pub pages: Vec<Page>,
    pub artboards: Vec<Artboard>,
    pub nodes: Vec<Node>,
    pub library: Library,
    pub policy: Policy,
    pub exceptions: Vec<PolicyException>,
    pub issues: Vec<Issue>,
}

impl ProjectState {
    pub fn summary(&self) -> ProjectSummary {
        ProjectSummary {
            project: self.project.clone(),
            file_name: self.file_name.clone(),
            link: format!("/p/{}", self.project.id),
            missing: false,
        }
    }

    pub fn artboard(&self, id: &ArtboardId) -> Option<&Artboard> {
        self.artboards.iter().find(|artboard| artboard.id == *id)
    }

    /// Rough size in bytes, for checkpoints.
    pub fn approximate_bytes(&self) -> u64 {
        let nodes: usize = self
            .nodes
            .iter()
            .map(|node| 96 + node.name.len() + node.props.len() * 48)
            .sum();
        (nodes + self.artboards.len() * 128 + self.library.variables.len() * 96 + 1024) as u64
    }
}

/// A stored write result and the request it answered, for replays.
#[derive(Clone, Debug, PartialEq)]
pub struct Receipt {
    pub request: serde_json::Value,
    pub result: WriteResult,
}

/// One undoable step: the state before and after a write.
#[derive(Clone, Debug, PartialEq)]
pub struct UndoStep {
    pub sequence: u64,
    pub before: ProjectState,
    pub after: ProjectState,
}

/// A project and everything the stand-in keeps beside it.
#[derive(Clone, Debug)]
pub struct ProjectEntry {
    pub state: ProjectState,
    pub selections: Vec<SharedSelection>,
    pub agents: Vec<Actor>,
    pub history: Vec<HistoryEntry>,
    pub receipts: BTreeMap<OperationId, Receipt>,
    pub checkpoints: Vec<(Checkpoint, ProjectState)>,
    /// Checkpoints by the operation ID that created them, for replays.
    pub checkpoint_ops: BTreeMap<OperationId, CheckpointId>,
    pub asset_bytes: BTreeMap<AssetId, Vec<u8>>,
    /// Undoable steps per agent session, newest last.
    pub undo: BTreeMap<String, Vec<UndoStep>>,
    /// Undone steps per agent session, newest last.
    pub redo: BTreeMap<String, Vec<UndoStep>>,
}

impl ProjectEntry {
    pub fn new(state: ProjectState) -> Self {
        Self {
            state,
            selections: Vec::new(),
            agents: Vec::new(),
            history: Vec::new(),
            receipts: BTreeMap::new(),
            checkpoints: Vec::new(),
            checkpoint_ops: BTreeMap::new(),
            asset_bytes: BTreeMap::new(),
            undo: BTreeMap::new(),
            redo: BTreeMap::new(),
        }
    }
}
