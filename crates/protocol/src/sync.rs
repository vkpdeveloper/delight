//! The live sync protocol between the runtime and the editor.
//!
//! One WebSocket per editor tab at `/ws`. Messages are JSON text frames, one
//! message per frame, tagged by `type`.
//!
//! Flow:
//! 1. The client sends [`ClientMessage::Hello`]; the server answers
//!    [`ServerMessage::Welcome`] with the session's actor and limits.
//! 2. The client subscribes to what it shows: the project outline, the
//!    library, presence, issues and the few artboards that need detail. Each
//!    subscription answers with a full snapshot.
//! 3. Every committed write produces a [`Patch`] per affected subscription.
//!    Patches carry a per-subscription `seq` that increases by one. A client
//!    that sees a gap, or receives [`ServerMessage::ResyncRequired`], asks for
//!    a fresh snapshot with [`ClientMessage::Resync`].
//! 4. Patch changes are whole-record upserts and removals, so applying one
//!    twice is harmless.
//! 5. A restore sends [`ServerMessage::GenerationChanged`]; the client drops
//!    pending writes made against the old generation and resubscribes.
//!
//! The server keeps a bounded queue per subscriber. A slow viewer never
//! blocks an acknowledged save: when its queue overflows, its subscription is
//! marked behind and it gets `resyncRequired` instead of the backlog. A tab
//! that is hidden should unsubscribe from artboard detail and resubscribe on
//! return.
//!
//! Agents at work: when an agent's write commits, the runtime first updates
//! the agent's presence (cursor on the first created or changed node, its
//! activity and the write's label), then sends the patch with the same
//! `cursor`, so the editor can move the agent's cursor to the spot and
//! animate the elements arriving or moving there.

use crate::actor::Actor;
use crate::error::ProtocolError;
use crate::ids::{
    ActorId, ArtboardId, Generation, NodeId, OperationId, PageId, ProjectId, Revision,
    SubscriptionId,
};
use crate::issues::{Issue, Policy, PolicyException};
use crate::library::{Asset, ComponentDefinition, Library, Variable, VariableCollection};
use crate::model::{Artboard, Node, Page, Project};
use crate::write::{WriteRequest, WriteResult};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// Version of this protocol. Bumped on any incompatible change.
pub const PROTOCOL_VERSION: u32 = 1;

// ---- Subscriptions and snapshots ----

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ProjectScope {
    pub project_id: ProjectId,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ArtboardScope {
    pub project_id: ProjectId,
    pub artboard_id: ArtboardId,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct IssuesScope {
    pub project_id: ProjectId,
    /// Limits the stream to one artboard.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artboard_id: Option<ArtboardId>,
}

/// Something a client can watch.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Subscription {
    /// The project, its pages and artboard placement (no nodes).
    Outline(ProjectScope),
    /// Variables, collections, components and assets.
    Library(ProjectScope),
    /// One artboard with all its nodes.
    Artboard(ArtboardScope),
    /// Who is here and where their cursors are.
    Presence(ProjectScope),
    Issues(IssuesScope),
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct OutlineSnapshot {
    pub project: Project,
    pub pages: Vec<Page>,
    pub artboards: Vec<Artboard>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct LibrarySnapshot {
    pub library: Library,
    pub policy: Policy,
    /// Every recorded rule exception. Patches on this subscription keep it
    /// current with `exceptionUpserted` and `exceptionRemoved`.
    #[serde(default)]
    pub exceptions: Vec<PolicyException>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ArtboardSnapshot {
    pub artboard: Artboard,
    pub nodes: Vec<Node>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PresenceSnapshot {
    pub presence: Vec<PresenceState>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct IssuesSnapshot {
    pub issues: Vec<Issue>,
}

/// The full state of a subscription, matching its kind.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Snapshot {
    Outline(OutlineSnapshot),
    Library(LibrarySnapshot),
    Artboard(ArtboardSnapshot),
    Presence(PresenceSnapshot),
    Issues(IssuesSnapshot),
}

// ---- Changes and patches ----

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Removed {
    pub id: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ProjectChanged {
    pub project: Project,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PageChanged {
    pub page: Page,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ArtboardChanged {
    pub artboard: Artboard,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NodeChanged {
    pub node: Node,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CollectionChanged {
    pub collection: VariableCollection,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct VariableChanged {
    pub variable: Variable,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ComponentChanged {
    pub component: Box<ComponentDefinition>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AssetChanged {
    pub asset: Asset,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct IssueChanged {
    pub issue: Box<Issue>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PolicyChanged {
    pub policy: Policy,
}

/// A recorded rule exception, created or changed by `recordException`.
/// Exceptions are library-scoped, so these travel on library subscriptions.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ExceptionChanged {
    pub exception: PolicyException,
}

/// One change in a patch: a whole-record upsert or a removal by ID.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum Change {
    ProjectUpdated(ProjectChanged),
    PageUpserted(PageChanged),
    PageRemoved(Removed),
    ArtboardUpserted(ArtboardChanged),
    ArtboardRemoved(Removed),
    NodeUpserted(NodeChanged),
    NodeRemoved(Removed),
    CollectionUpserted(CollectionChanged),
    CollectionRemoved(Removed),
    VariableUpserted(VariableChanged),
    VariableRemoved(Removed),
    ComponentUpserted(ComponentChanged),
    ComponentRemoved(Removed),
    AssetUpserted(AssetChanged),
    AssetRemoved(Removed),
    IssueUpserted(IssueChanged),
    IssueRemoved(Removed),
    PolicyUpdated(PolicyChanged),
    ExceptionUpserted(ExceptionChanged),
    /// Removed by `removeException`. `id` is the exception ID.
    ExceptionRemoved(Removed),
}

/// The changes one committed write made to one subscription's scope.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Patch {
    pub subscription_id: SubscriptionId,
    /// Increases by exactly one per patch on this subscription.
    pub seq: u64,
    pub generation: Generation,
    /// The revision of the subscription's scope after this patch: the
    /// artboard revision, the document revision (outline) or the library
    /// revision.
    pub revision: Revision,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub operation_id: Option<OperationId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actor_id: Option<ActorId>,
    /// Where the writer was working, for animating its cursor and the
    /// arriving elements.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<CursorTarget>,
    pub changes: Vec<Change>,
}

// ---- Presence ----

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CursorPoint {
    pub artboard_id: ArtboardId,
    pub x: f64,
    pub y: f64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CursorNode {
    pub artboard_id: ArtboardId,
    pub node_id: NodeId,
}

/// Where a cursor is. People send points; the runtime places agents on the
/// node they are working on, which the editor resolves to its rendered box.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum CursorTarget {
    Point(CursorPoint),
    Node(CursorNode),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum Activity {
    Idle,
    Reading,
    Writing,
    Inspecting,
    Reviewing,
}

/// What a person's client reports. A person's viewport is never shared.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PresenceUpdate {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_id: Option<PageId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artboard_id: Option<ArtboardId>,
    /// Only when a real pointer position exists.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<CursorTarget>,
    #[serde(default)]
    pub selection: Vec<NodeId>,
    /// The agent this person is following, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub following: Option<ActorId>,
}

/// One actor's live presence. Expires on disconnect and is never saved.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PresenceState {
    /// Display name, color and, for agents, client kind, model and
    /// reasoning effort for the cursor label.
    pub actor: Actor,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_id: Option<PageId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artboard_id: Option<ArtboardId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<CursorTarget>,
    #[serde(default)]
    pub selection: Vec<NodeId>,
    pub activity: Activity,
    /// The label of the actor's latest write, shown under an agent's name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub following: Option<ActorId>,
    pub updated_at: String,
}

// ---- Messages ----

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Hello {
    pub protocol_version: u32,
    /// Stable per tab, so a reconnect can be matched to its session.
    pub client_id: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Subscribe {
    pub request_id: String,
    pub subscription: Subscription,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Unsubscribe {
    pub subscription_id: SubscriptionId,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Write {
    pub request_id: String,
    pub request: Box<WriteRequest>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SetPresence {
    pub project_id: ProjectId,
    pub update: PresenceUpdate,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Resync {
    pub subscription_id: SubscriptionId,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Ping {
    /// Client clock in milliseconds, echoed back in `pong`.
    pub t: u64,
}

/// Editor to runtime.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ClientMessage {
    Hello(Hello),
    Subscribe(Subscribe),
    Unsubscribe(Unsubscribe),
    Write(Write),
    Presence(SetPresence),
    Resync(Resync),
    Ping(Ping),
}

/// Limits the server enforces on this connection.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SyncLimits {
    pub max_message_bytes: u32,
    pub max_ops_per_batch: u32,
    /// Patches queued per subscription before it must resync.
    pub max_queued_patches: u32,
    /// Presence expires this long after the last update or disconnect.
    pub presence_ttl_ms: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Welcome {
    pub protocol_version: u32,
    pub session_id: String,
    pub actor: Actor,
    pub server_time: String,
    pub limits: SyncLimits,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Subscribed {
    pub request_id: String,
    pub subscription_id: SubscriptionId,
    /// The `seq` of the next patch is `seq + 1`.
    pub seq: u64,
    pub generation: Generation,
    pub snapshot: Snapshot,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WriteAccepted {
    pub request_id: String,
    pub result: WriteResult,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ErrorMessage {
    /// The request this answers, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub request_id: Option<String>,
    pub error: ProtocolError,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PresenceUpserted {
    pub project_id: ProjectId,
    pub state: PresenceState,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PresenceRemoved {
    pub project_id: ProjectId,
    pub actor_id: ActorId,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ResyncReason {
    /// The subscriber's queue overflowed.
    Behind,
    /// The runtime could not produce a patch for this change.
    Unpatchable,
    /// The server restarted or the project reopened.
    Reopened,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ResyncRequired {
    pub subscription_id: SubscriptionId,
    pub reason: ResyncReason,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct GenerationChanged {
    pub project_id: ProjectId,
    pub generation: Generation,
    /// The checkpoint that was restored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checkpoint_id: Option<crate::ids::CheckpointId>,
    pub actor_id: ActorId,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Pong {
    pub t: u64,
}

/// Runtime to editor.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum ServerMessage {
    Welcome(Box<Welcome>),
    Subscribed(Box<Subscribed>),
    Patch(Box<Patch>),
    WriteAccepted(Box<WriteAccepted>),
    Error(Box<ErrorMessage>),
    PresenceUpserted(Box<PresenceUpserted>),
    PresenceRemoved(PresenceRemoved),
    ResyncRequired(ResyncRequired),
    GenerationChanged(GenerationChanged),
    Pong(Pong),
}
