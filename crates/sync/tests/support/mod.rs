//! An in-memory project that stands in for the storage layer, plus actor
//! fixtures and a viewer that applies what the hub sends.

#![allow(dead_code)]

use delight_protocol::sync::{
    ArtboardChanged, ArtboardSnapshot, Change, NodeChanged, OutlineSnapshot, Patch, ProjectChanged,
    Removed, ServerMessage, Snapshot, Subscription,
};
use delight_protocol::{
    Actor, ActorId, ActorKind, AgentInfo, AgentSessionId, Artboard, ArtboardId, ClientInfo,
    ClientKind, ErrorCode, Node, NodeId, NodeKind, OperationId, Page, PageId, Project, ProjectId,
    ProtocolError, SubscriptionId,
};
use delight_sync::{Commit, CommitChange, Hub, SnapshotSource, SourceSnapshot};
use std::collections::{BTreeMap, HashMap};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};

pub fn agent(
    name: &str,
    color: &str,
    client: &str,
    kind: ClientKind,
    model: &str,
    effort: &str,
) -> Actor {
    Actor {
        id: ActorId::generate(),
        kind: ActorKind::Agent,
        display_name: name.to_owned(),
        color: color.to_owned(),
        agent: Some(AgentInfo {
            session_id: AgentSessionId::generate(),
            client: ClientInfo {
                name: client.to_owned(),
                version: "1.0.0".to_owned(),
            },
            client_kind: kind,
            model: model.to_owned(),
            reasoning_effort: effort.to_owned(),
        }),
    }
}

pub fn amber_falcon() -> Actor {
    agent(
        "Amber Falcon",
        "#e5484d",
        "codex-mcp-client",
        ClientKind::Codex,
        "gpt-6.3-astra",
        "high",
    )
}

pub fn cobalt_heron() -> Actor {
    agent(
        "Cobalt Heron",
        "#0090ff",
        "claude-code",
        ClientKind::ClaudeCode,
        "claude-sonnet-4-5",
        "medium",
    )
}

pub fn person(name: &str) -> Actor {
    Actor {
        id: ActorId::generate(),
        kind: ActorKind::Person,
        display_name: name.to_owned(),
        color: "#3e63dd".to_owned(),
        agent: None,
    }
}

struct Data {
    project: Project,
    pages: Vec<Page>,
    artboards: BTreeMap<ArtboardId, Artboard>,
    nodes: BTreeMap<NodeId, Node>,
}

/// One project held in memory. Each write commits under the project lock
/// and publishes before releasing it, so commits reach the hub in order, as
/// the real write path does.
pub struct MemoryProject {
    data: Mutex<Data>,
}

impl MemoryProject {
    pub fn new(artboards: usize) -> Arc<Self> {
        let project_id = ProjectId::generate();
        let page = Page {
            id: PageId::generate(),
            name: "Billing".to_owned(),
            order: "a0".to_owned(),
        };
        let artboards = (0..artboards)
            .map(|index| {
                let artboard = Artboard {
                    id: ArtboardId::generate(),
                    page_id: page.id.clone(),
                    name: format!("Artboard {index}"),
                    order: format!("a{index}"),
                    x: 0.0,
                    y: 0.0,
                    width: 1280.0,
                    height: 960.0,
                    revision: 0,
                    modes: BTreeMap::new(),
                    locked: false,
                    last_edited_by: None,
                    flow: None,
                };
                (artboard.id.clone(), artboard)
            })
            .collect();
        Arc::new(Self {
            data: Mutex::new(Data {
                project: Project {
                    id: project_id,
                    name: "Acme Billing".to_owned(),
                    format_version: 1,
                    generation: 1,
                    document_revision: 0,
                    library_revision: 0,
                    created_at: "2026-12-17T08:00:00.000Z".to_owned(),
                    updated_at: "2026-12-17T08:00:00.000Z".to_owned(),
                },
                pages: vec![page],
                artboards,
                nodes: BTreeMap::new(),
            }),
        })
    }

    fn lock(&self) -> MutexGuard<'_, Data> {
        self.data.lock().unwrap_or_else(PoisonError::into_inner)
    }

    pub fn project_id(&self) -> ProjectId {
        self.lock().project.id.clone()
    }

    pub fn page_id(&self) -> PageId {
        self.lock().pages[0].id.clone()
    }

    pub fn artboard_ids(&self) -> Vec<ArtboardId> {
        self.lock().artboards.keys().cloned().collect()
    }

    pub fn generation(&self) -> u64 {
        self.lock().project.generation
    }

    /// Inserts a node, or renames it when `existing` is given.
    pub fn write_node(
        &self,
        hub: &Hub,
        actor: &Actor,
        artboard_id: &ArtboardId,
        existing: Option<&NodeId>,
        label: &str,
    ) -> NodeId {
        let mut data = self.lock();
        let node_id = existing.cloned().unwrap_or_else(NodeId::generate);
        let artboard = data
            .artboards
            .get_mut(artboard_id)
            .expect("artboard exists");
        artboard.revision += 1;
        artboard.last_edited_by = Some(actor.id.clone());
        let artboard = artboard.clone();
        let order = format!("a{}", artboard.revision);
        let node = data.nodes.entry(node_id.clone()).or_insert_with(|| Node {
            id: node_id.clone(),
            artboard_id: artboard_id.clone(),
            parent_id: None,
            order,
            kind: NodeKind::Frame,
            name: String::new(),
            visible: true,
            locked: false,
            props: BTreeMap::new(),
            instance: None,
            slot: None,
            last_edited_by: None,
            last_edited_revision: 0,
            interactions: Vec::new(),
        });
        node.name = format!("{label} at {}", artboard.revision);
        node.last_edited_by = Some(actor.id.clone());
        node.last_edited_revision = artboard.revision;
        let node = node.clone();
        data.project.document_revision += 1;
        let project = data.project.clone();
        let commit = self
            .commit_base(&data, actor, label)
            .with_artboard_revision(artboard.id.clone(), artboard.revision)
            .with_change(Change::NodeUpserted(NodeChanged { node }))
            .with_change(Change::ProjectUpdated(ProjectChanged { project }))
            .with_change(Change::ArtboardUpserted(ArtboardChanged { artboard }));
        hub.publish(commit);
        node_id
    }

    pub fn delete_node(&self, hub: &Hub, actor: &Actor, node_id: &NodeId) {
        let mut data = self.lock();
        let node = data.nodes.remove(node_id).expect("node exists");
        let artboard = data
            .artboards
            .get_mut(&node.artboard_id)
            .expect("artboard exists");
        artboard.revision += 1;
        let artboard = artboard.clone();
        data.project.document_revision += 1;
        let project = data.project.clone();
        let commit = self
            .commit_base(&data, actor, "Removing a node")
            .with_artboard_revision(artboard.id.clone(), artboard.revision)
            .with_change(CommitChange::in_artboard(
                Change::NodeRemoved(Removed {
                    id: node_id.to_string(),
                }),
                artboard.id.clone(),
            ))
            .with_change(Change::ArtboardUpserted(ArtboardChanged { artboard }))
            .with_change(Change::ProjectUpdated(ProjectChanged { project }));
        hub.publish(commit);
    }

    pub fn rename_project(&self, hub: &Hub, actor: &Actor, name: &str) {
        let mut data = self.lock();
        data.project.name = name.to_owned();
        data.project.document_revision += 1;
        let project = data.project.clone();
        let commit = self
            .commit_base(&data, actor, "Renaming the project")
            .with_change(Change::ProjectUpdated(ProjectChanged { project }));
        hub.publish(commit);
    }

    /// A restore: the generation advances.
    pub fn restore(&self) -> u64 {
        let mut data = self.lock();
        data.project.generation += 1;
        data.project.generation
    }

    fn commit_base(&self, data: &Data, actor: &Actor, label: &str) -> Commit {
        Commit::new(
            data.project.id.clone(),
            data.project.generation,
            data.project.document_revision,
            data.project.library_revision,
        )
        .with_actor(actor.clone())
        .with_operation(OperationId::generate())
        .with_label(label)
    }

    pub fn read(&self, subscription: &Subscription) -> Result<SourceSnapshot, ProtocolError> {
        let data = self.lock();
        match subscription {
            Subscription::Outline(_) => Ok(SourceSnapshot {
                generation: data.project.generation,
                revision: data.project.document_revision,
                snapshot: Snapshot::Outline(OutlineSnapshot {
                    project: data.project.clone(),
                    pages: data.pages.clone(),
                    artboards: data.artboards.values().cloned().collect(),
                }),
            }),
            Subscription::Artboard(scope) => {
                let artboard = data
                    .artboards
                    .get(&scope.artboard_id)
                    .ok_or_else(|| ProtocolError::new(ErrorCode::NotFound, "No such artboard."))?;
                Ok(SourceSnapshot {
                    generation: data.project.generation,
                    revision: artboard.revision,
                    snapshot: Snapshot::Artboard(ArtboardSnapshot {
                        artboard: artboard.clone(),
                        nodes: data
                            .nodes
                            .values()
                            .filter(|node| node.artboard_id == scope.artboard_id)
                            .cloned()
                            .collect(),
                    }),
                })
            }
            _ => Err(ProtocolError::new(
                ErrorCode::NotFound,
                "This stand-in serves outlines and artboards only.",
            )),
        }
    }
}

impl SnapshotSource for MemoryProject {
    fn snapshot(&self, subscription: &Subscription) -> Result<SourceSnapshot, ProtocolError> {
        self.read(subscription)
    }
}

/// What a viewer has built for one subscription from snapshots and patches.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct View {
    pub project: Option<Project>,
    pub artboards: BTreeMap<String, Artboard>,
    pub nodes: BTreeMap<String, Node>,
}

impl View {
    pub fn from_snapshot(snapshot: &Snapshot) -> Self {
        let mut view = Self::default();
        match snapshot {
            Snapshot::Outline(outline) => {
                view.project = Some(outline.project.clone());
                for artboard in &outline.artboards {
                    view.artboards
                        .insert(artboard.id.to_string(), artboard.clone());
                }
            }
            Snapshot::Artboard(detail) => {
                view.artboards
                    .insert(detail.artboard.id.to_string(), detail.artboard.clone());
                for node in &detail.nodes {
                    view.nodes.insert(node.id.to_string(), node.clone());
                }
            }
            _ => {}
        }
        view
    }

    pub fn apply(&mut self, patch: &Patch) {
        for change in &patch.changes {
            match change {
                Change::ProjectUpdated(changed) => self.project = Some(changed.project.clone()),
                Change::ArtboardUpserted(changed) => {
                    self.artboards
                        .insert(changed.artboard.id.to_string(), changed.artboard.clone());
                }
                Change::ArtboardRemoved(removed) => {
                    self.artboards.remove(&removed.id);
                }
                Change::NodeUpserted(changed) => {
                    self.nodes
                        .insert(changed.node.id.to_string(), changed.node.clone());
                }
                Change::NodeRemoved(removed) => {
                    self.nodes.remove(&removed.id);
                }
                _ => {}
            }
        }
    }
}

/// A client that applies every message it reads and checks that each
/// subscription's `seq` has no gaps.
#[derive(Default)]
pub struct Viewer {
    pub views: HashMap<SubscriptionId, View>,
    pub seqs: HashMap<SubscriptionId, u64>,
    pub gaps: Vec<String>,
    pub resyncs: Vec<SubscriptionId>,
    pub messages: Vec<ServerMessage>,
}

impl Viewer {
    pub fn handle(&mut self, message: ServerMessage) {
        match &message {
            ServerMessage::Subscribed(subscribed) => {
                self.seqs
                    .insert(subscribed.subscription_id.clone(), subscribed.seq);
                self.views.insert(
                    subscribed.subscription_id.clone(),
                    View::from_snapshot(&subscribed.snapshot),
                );
            }
            ServerMessage::Patch(patch) => {
                let expected = self
                    .seqs
                    .get(&patch.subscription_id)
                    .map_or(1, |seq| seq + 1);
                if patch.seq != expected {
                    self.gaps.push(format!(
                        "{}: expected seq {expected}, got {}",
                        patch.subscription_id, patch.seq
                    ));
                }
                self.seqs.insert(patch.subscription_id.clone(), patch.seq);
                if let Some(view) = self.views.get_mut(&patch.subscription_id) {
                    view.apply(patch);
                }
            }
            ServerMessage::ResyncRequired(required) => {
                self.resyncs.push(required.subscription_id.clone());
            }
            _ => {}
        }
        self.messages.push(message);
    }
}
