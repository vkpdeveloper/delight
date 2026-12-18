//! The sync hub: subscriptions, patch fan-out, queues and presence.

use crate::clock::{Clock, SystemClock, format_rfc3339_ms};
use crate::commit::Commit;
use crate::config::HubConfig;
use crate::outbox::Outbox;
use crate::routing::{self, PendingPatch};
use crate::source::{SnapshotSource, SourceSnapshot};
use delight_protocol::sync::{
    Activity, CursorTarget, ErrorMessage, GenerationChanged, Patch, PresenceRemoved,
    PresenceSnapshot, PresenceState, PresenceUpdate, PresenceUpserted, ResyncReason,
    ResyncRequired, ServerMessage, Snapshot, Subscribed, Subscription, SyncLimits,
};
use delight_protocol::{
    Actor, ActorId, ActorKind, ArtboardId, CheckpointId, ErrorCode, Generation, PageId, ProjectId,
    ProtocolError, Revision, SubscriptionId,
};
use std::collections::{BTreeMap, BTreeSet, HashMap};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard, PoisonError};
use std::time::Duration;
use tokio::task::JoinHandle;
use tokio::time::MissedTickBehavior;

/// Identifies one live connection (one editor tab).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub struct ConnectionId(u64);

/// What the runtime reports about an agent that is not writing, such as an
/// agent reading or inspecting an artboard.
#[derive(Clone, Debug, PartialEq)]
pub struct AgentPresence {
    pub page_id: Option<PageId>,
    pub artboard_id: Option<ArtboardId>,
    /// Only when a real position exists.
    pub cursor: Option<CursorTarget>,
    pub activity: Activity,
    pub label: Option<String>,
}

/// Fans committed changes out to subscribers and keeps presence.
///
/// Cheap to clone; clones share one hub. Every method is synchronous and
/// never waits on a viewer. Call [`Hub::tick`] every frame (16 ms by
/// default), or start [`Hub::spawn_ticker`] inside a Tokio runtime: the tick
/// sends coalesced patches, throttled presence, expires presence and tells
/// stalled readers to resync.
#[derive(Clone)]
pub struct Hub {
    inner: Arc<Inner>,
}

struct Inner {
    config: HubConfig,
    clock: Arc<dyn Clock>,
    source: Arc<dyn SnapshotSource>,
    state: Mutex<State>,
    next_connection: AtomicU64,
    next_load: AtomicU64,
}

#[derive(Default)]
struct State {
    connections: HashMap<ConnectionId, ConnectionEntry>,
    subs: HashMap<SubscriptionId, SubEntry>,
    projects: HashMap<ProjectId, ProjectEntry>,
}

struct ConnectionEntry {
    outbox: Arc<Outbox>,
    subs: BTreeSet<SubscriptionId>,
}

#[derive(Default)]
struct ProjectEntry {
    generation: Generation,
    subs: BTreeSet<SubscriptionId>,
    presence: BTreeMap<ActorId, PresenceEntry>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Phase {
    /// A snapshot is being read; patches published meanwhile are held.
    Loading(u64),
    Live,
    /// Told to resync; nothing more is sent until it does.
    Behind,
}

struct SubEntry {
    connection: ConnectionId,
    request_id: String,
    subscription: Subscription,
    project_id: ProjectId,
    seq: u64,
    revision: Revision,
    phase: Phase,
    pending: Vec<PendingPatch>,
}

struct PresenceEntry {
    state: PresenceState,
    updated_ms: u64,
    last_broadcast_ms: Option<u64>,
    /// An update is waiting for the throttle window to pass.
    dirty: bool,
    /// The connections that hold a person's presence. Empty for agents,
    /// whose presence lives until it expires or the agent disconnects.
    connections: BTreeSet<ConnectionId>,
}

impl PresenceEntry {
    fn new(actor: &Actor, now_ms: u64) -> Self {
        Self {
            state: PresenceState {
                actor: actor.clone(),
                page_id: None,
                artboard_id: None,
                cursor: None,
                selection: Vec::new(),
                activity: Activity::Idle,
                label: None,
                following: None,
                updated_at: format_rfc3339_ms(now_ms),
            },
            updated_ms: now_ms,
            last_broadcast_ms: None,
            dirty: false,
            connections: BTreeSet::new(),
        }
    }
}

/// A snapshot of hub counters, for tests and diagnostics.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub struct HubStats {
    pub connections: usize,
    pub subscriptions: usize,
    pub pending_patches: usize,
    pub queued_messages: usize,
}

impl Hub {
    /// A hub with the default settings and the system clock.
    pub fn new(source: Arc<dyn SnapshotSource>) -> Self {
        Self::with_config(source, HubConfig::default(), Arc::new(SystemClock))
    }

    pub fn with_config(
        source: Arc<dyn SnapshotSource>,
        config: HubConfig,
        clock: Arc<dyn Clock>,
    ) -> Self {
        Self {
            inner: Arc::new(Inner {
                config,
                clock,
                source,
                state: Mutex::new(State::default()),
                next_connection: AtomicU64::new(1),
                next_load: AtomicU64::new(1),
            }),
        }
    }

    pub fn config(&self) -> &HubConfig {
        &self.inner.config
    }

    /// The limits to send in `welcome`.
    pub fn limits(&self) -> SyncLimits {
        self.inner.config.limits.clone()
    }

    /// Registers a connection for `actor`, the person (or system) behind one
    /// editor tab. Dropping the returned [`Connection`] disconnects it and
    /// removes the presence it held.
    pub fn connect(&self, actor: Actor) -> Connection {
        let id = ConnectionId(self.inner.next_connection.fetch_add(1, Ordering::Relaxed));
        let outbox = Arc::new(Outbox::default());
        self.inner.lock().connections.insert(
            id,
            ConnectionEntry {
                outbox: Arc::clone(&outbox),
                subs: BTreeSet::new(),
            },
        );
        Connection {
            inner: Arc::clone(&self.inner),
            id,
            actor,
            outbox,
        }
    }

    /// Fans a durable commit out.
    ///
    /// For an agent's commit, the agent's presence moves first: its cursor
    /// goes to the first created or changed node, its activity becomes
    /// `writing` and its label becomes the write's label, and that
    /// `presenceUpserted` is queued at once to every presence subscriber.
    /// The commit's patches follow at the next frame and carry the same
    /// cursor, so every viewer gets the presence before the patch.
    ///
    /// Commits of an older generation than the hub has seen are dropped.
    pub fn publish(&self, commit: Commit) {
        let inner = &self.inner;
        let now = inner.now();
        let max = inner.config.max_queued();
        let mut guard = inner.lock();
        let state = &mut *guard;

        let agent = commit
            .actor
            .as_ref()
            .filter(|actor| actor.kind == ActorKind::Agent);
        let cursor = commit.cursor();
        let patch_cursor = if agent.is_some() {
            cursor.clone()
        } else {
            commit.focus.clone().map(CursorTarget::Node)
        };

        let presence = {
            let project = state.projects.entry(commit.project_id.clone()).or_default();
            if commit.generation < project.generation {
                return;
            }
            project.generation = commit.generation;
            agent.map(|actor| {
                let entry = project
                    .presence
                    .entry(actor.id.clone())
                    .or_insert_with(|| PresenceEntry::new(actor, now));
                let artboard_id = cursor
                    .as_ref()
                    .map(cursor_artboard)
                    .or_else(|| commit.first_artboard())
                    .or_else(|| entry.state.artboard_id.clone());
                let page_id = artboard_id
                    .as_ref()
                    .and_then(|artboard_id| commit.page_of(artboard_id))
                    .or_else(|| {
                        if entry.state.artboard_id == artboard_id {
                            entry.state.page_id.clone()
                        } else {
                            None
                        }
                    })
                    .or_else(|| commit.page_id.clone());
                entry.state = PresenceState {
                    actor: actor.clone(),
                    page_id,
                    artboard_id,
                    cursor: cursor.clone(),
                    selection: Vec::new(),
                    activity: Activity::Writing,
                    label: commit.label.clone(),
                    following: None,
                    updated_at: format_rfc3339_ms(now),
                };
                entry.updated_ms = now;
                entry.last_broadcast_ms = Some(now);
                entry.dirty = false;
                upserted(&commit.project_id, entry.state.clone())
            })
        };
        if let Some(message) = presence {
            broadcast(state, &commit.project_id, &message, now, max);
        }

        let Some(project) = state.projects.get(&commit.project_id) else {
            return;
        };
        let actor_id = commit.actor.as_ref().map(|actor| actor.id.clone());
        for sub_id in &project.subs {
            let Some(sub) = state.subs.get_mut(sub_id) else {
                continue;
            };
            if sub.phase == Phase::Behind || routing::is_presence(&sub.subscription) {
                continue;
            }
            let changes: Vec<_> = commit
                .changes
                .iter()
                .filter(|change| routing::applies(&sub.subscription, change))
                .map(|change| change.change.clone())
                .collect();
            if changes.is_empty() {
                continue;
            }
            sub.pending.push(PendingPatch {
                generation: commit.generation,
                revision: routing::revision(&sub.subscription, &commit, sub.revision),
                operation_id: commit.operation_id.clone(),
                actor_id: actor_id.clone(),
                cursor: patch_cursor.clone(),
                changes,
            });
        }
    }

    /// Runs one frame: sends coalesced patches, sends throttled presence,
    /// expires presence past its TTL and marks stalled readers behind.
    pub fn tick(&self) {
        self.inner.tick();
    }

    /// Ticks every `frame_ms` until the hub is dropped. Needs a Tokio
    /// runtime with the time driver.
    pub fn spawn_ticker(&self) -> JoinHandle<()> {
        let weak = Arc::downgrade(&self.inner);
        let period = Duration::from_millis(self.inner.config.frame_ms.max(1));
        tokio::spawn(async move {
            let mut interval = tokio::time::interval(period);
            interval.set_missed_tick_behavior(MissedTickBehavior::Delay);
            loop {
                interval.tick().await;
                let Some(inner) = weak.upgrade() else {
                    break;
                };
                inner.tick();
            }
        })
    }

    /// Sets an agent's presence outside a write, such as `reading` or
    /// `inspecting`. Throttled per actor like a person's updates.
    pub fn set_agent_presence(&self, project_id: &ProjectId, actor: &Actor, update: AgentPresence) {
        let inner = &self.inner;
        let now = inner.now();
        let mut guard = inner.lock();
        let state = &mut *guard;
        let message = {
            let project = state.projects.entry(project_id.clone()).or_default();
            let entry = project
                .presence
                .entry(actor.id.clone())
                .or_insert_with(|| PresenceEntry::new(actor, now));
            entry.state.actor = actor.clone();
            entry.state.page_id = update.page_id;
            entry.state.artboard_id = update.artboard_id;
            entry.state.cursor = update.cursor;
            entry.state.activity = update.activity;
            entry.state.label = update.label;
            touch_and_throttle(entry, project_id, now, inner.config.presence_throttle_ms)
        };
        if let Some(message) = message {
            broadcast(state, project_id, &message, now, inner.config.max_queued());
        }
    }

    /// Removes one actor's presence from a project at once.
    pub fn remove_presence(&self, project_id: &ProjectId, actor_id: &ActorId) {
        let inner = &self.inner;
        let now = inner.now();
        let mut guard = inner.lock();
        let state = &mut *guard;
        let removed = state
            .projects
            .get_mut(project_id)
            .and_then(|project| project.presence.remove(actor_id))
            .is_some();
        if removed {
            let message = removed_message(project_id, actor_id);
            broadcast(state, project_id, &message, now, inner.config.max_queued());
        }
    }

    /// An agent's MCP session ended: its presence vanishes everywhere.
    pub fn agent_disconnected(&self, actor_id: &ActorId) {
        let inner = &self.inner;
        let now = inner.now();
        let mut guard = inner.lock();
        let state = &mut *guard;
        let projects: Vec<ProjectId> = state
            .projects
            .iter_mut()
            .filter_map(|(project_id, project)| {
                project
                    .presence
                    .remove(actor_id)
                    .map(|_| project_id.clone())
            })
            .collect();
        for project_id in projects {
            let message = removed_message(&project_id, actor_id);
            broadcast(state, &project_id, &message, now, inner.config.max_queued());
        }
    }

    /// A checkpoint was restored: every subscription of the project ends,
    /// queued patches of the old generation are dropped, and each affected
    /// connection gets one `generationChanged` so it resubscribes.
    pub fn generation_changed(
        &self,
        project_id: &ProjectId,
        generation: Generation,
        checkpoint_id: Option<CheckpointId>,
        actor_id: ActorId,
    ) {
        let inner = &self.inner;
        let now = inner.now();
        let mut guard = inner.lock();
        let state = &mut *guard;
        let project = state.projects.entry(project_id.clone()).or_default();
        project.generation = project.generation.max(generation);
        let subs: Vec<SubscriptionId> = project.subs.iter().cloned().collect();
        let mut connections = BTreeSet::new();
        for sub_id in &subs {
            if let Some(sub) = remove_sub(state, sub_id) {
                connections.insert(sub.connection);
            }
        }
        let message = ServerMessage::GenerationChanged(GenerationChanged {
            project_id: project_id.clone(),
            generation,
            checkpoint_id,
            actor_id,
        });
        for connection in connections {
            if let Some(entry) = state.connections.get(&connection) {
                entry.outbox.push(message.clone(), None, now);
            }
        }
    }

    /// Tells every live subscription of a project to resync, for example
    /// with `reopened` after the project file is reopened, or `unpatchable`
    /// when a change cannot be expressed as a patch.
    pub fn require_resync(&self, project_id: &ProjectId, reason: ResyncReason) {
        let inner = &self.inner;
        let now = inner.now();
        let mut guard = inner.lock();
        let state = &mut *guard;
        let Some(project) = state.projects.get(project_id) else {
            return;
        };
        for sub_id in &project.subs {
            let Some(sub) = state.subs.get_mut(sub_id) else {
                continue;
            };
            if sub.phase == Phase::Behind {
                continue;
            }
            if let Some(connection) = state.connections.get(&sub.connection) {
                mark_behind(connection, sub, sub_id, reason, now);
            }
        }
    }

    /// The live presence of a project, ordered by actor ID.
    pub fn presence(&self, project_id: &ProjectId) -> Vec<PresenceState> {
        self.inner
            .lock()
            .projects
            .get(project_id)
            .map(|project| {
                project
                    .presence
                    .values()
                    .map(|entry| entry.state.clone())
                    .collect()
            })
            .unwrap_or_default()
    }

    pub fn stats(&self) -> HubStats {
        let state = self.inner.lock();
        HubStats {
            connections: state.connections.len(),
            subscriptions: state.subs.len(),
            pending_patches: state.subs.values().map(|sub| sub.pending.len()).sum(),
            queued_messages: state
                .connections
                .values()
                .map(|connection| connection.outbox.len())
                .sum(),
        }
    }
}

impl Inner {
    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn now(&self) -> u64 {
        self.clock.now_ms()
    }

    fn tick(&self) {
        let now = self.now();
        let max = self.config.max_queued();
        let mut guard = self.lock();
        let state = &mut *guard;

        // Patches, coalesced per subscription, in sequence.
        for (sub_id, sub) in &mut state.subs {
            if sub.phase != Phase::Live || sub.pending.is_empty() {
                continue;
            }
            let Some(connection) = state.connections.get(&sub.connection) else {
                sub.pending.clear();
                continue;
            };
            for pending in routing::coalesce(std::mem::take(&mut sub.pending)) {
                sub.seq += 1;
                sub.revision = pending.revision;
                let patch = Patch {
                    subscription_id: sub_id.clone(),
                    seq: sub.seq,
                    generation: pending.generation,
                    revision: pending.revision,
                    operation_id: pending.operation_id,
                    actor_id: pending.actor_id,
                    cursor: pending.cursor,
                    changes: pending.changes,
                };
                deliver(
                    connection,
                    sub,
                    sub_id,
                    ServerMessage::Patch(Box::new(patch)),
                    now,
                    max,
                );
                if sub.phase != Phase::Live {
                    break;
                }
            }
        }

        // Presence: expiry and throttled updates.
        let ttl = self.config.presence_ttl_ms();
        let throttle = self.config.presence_throttle_ms;
        let mut outgoing: Vec<(ProjectId, ServerMessage)> = Vec::new();
        for (project_id, project) in &mut state.projects {
            project.presence.retain(|actor_id, entry| {
                if now.saturating_sub(entry.updated_ms) >= ttl {
                    outgoing.push((project_id.clone(), removed_message(project_id, actor_id)));
                    return false;
                }
                if entry.dirty && throttle_open(entry, now, throttle) {
                    entry.dirty = false;
                    entry.last_broadcast_ms = Some(now);
                    outgoing.push((
                        project_id.clone(),
                        upserted(project_id, entry.state.clone()),
                    ));
                }
                true
            });
        }
        for (project_id, message) in &outgoing {
            broadcast(state, project_id, message, now, max);
        }

        // Readers that stopped reading.
        for connection in state.connections.values() {
            let Some(oldest) = connection.outbox.oldest_counted_ms() else {
                continue;
            };
            if now.saturating_sub(oldest) < self.config.stall_ms {
                continue;
            }
            for sub_id in connection.outbox.counted_subscriptions() {
                if let Some(sub) = state.subs.get_mut(&sub_id)
                    && sub.phase == Phase::Live
                {
                    mark_behind(connection, sub, &sub_id, ResyncReason::Behind, now);
                }
            }
        }
    }

    /// Reads a snapshot without holding the hub lock, then sends
    /// `subscribed` and releases the patches held meanwhile.
    fn load(&self, sub_id: &SubscriptionId, token: u64, subscription: &Subscription) {
        let result = self.source.snapshot(subscription);
        let now = self.now();
        let mut guard = self.lock();
        let state = &mut *guard;
        let Some(sub) = state.subs.get_mut(sub_id) else {
            return;
        };
        if sub.phase != Phase::Loading(token) {
            return;
        }
        let Some(connection) = state.connections.get(&sub.connection) else {
            return;
        };
        match result {
            Err(error) => {
                connection.outbox.push(
                    ServerMessage::Error(Box::new(ErrorMessage {
                        request_id: Some(sub.request_id.clone()),
                        error,
                    })),
                    None,
                    now,
                );
                remove_sub(state, sub_id);
            }
            Ok(SourceSnapshot {
                generation,
                revision,
                snapshot,
            }) => {
                let project = state.projects.entry(sub.project_id.clone()).or_default();
                project.generation = project.generation.max(generation);
                let ordered = routing::revision_ordered(&sub.subscription);
                sub.pending.retain(|pending| {
                    pending.generation == generation && (!ordered || pending.revision >= revision)
                });
                sub.revision = revision;
                sub.phase = Phase::Live;
                connection.outbox.push(
                    ServerMessage::Subscribed(Box::new(Subscribed {
                        request_id: sub.request_id.clone(),
                        subscription_id: sub_id.clone(),
                        seq: sub.seq,
                        generation,
                        snapshot,
                    })),
                    None,
                    now,
                );
            }
        }
    }
}

/// One editor tab's link to the hub.
///
/// The WebSocket task reads [`Connection::recv`] and writes each message as
/// one text frame, and turns client messages into the calls below. Every
/// outbound message, replies included, goes through this one ordered queue.
pub struct Connection {
    inner: Arc<Inner>,
    id: ConnectionId,
    actor: Actor,
    outbox: Arc<Outbox>,
}

impl Connection {
    pub fn id(&self) -> ConnectionId {
        self.id
    }

    pub fn actor(&self) -> &Actor {
        &self.actor
    }

    /// Answers `subscribe`. Returns the new subscription's ID; `subscribed`
    /// with the snapshot (or `error`) is queued for the client.
    ///
    /// Reads the snapshot synchronously from the [`SnapshotSource`], so call
    /// it from a blocking-friendly context if the source does disk I/O.
    pub fn subscribe(
        &self,
        request_id: impl Into<String>,
        subscription: Subscription,
    ) -> SubscriptionId {
        let inner = &self.inner;
        let now = inner.now();
        let sub_id = SubscriptionId::generate();
        let load = {
            let mut guard = inner.lock();
            let state = &mut *guard;
            let project_id = routing::subscription_project(&subscription).clone();
            state
                .projects
                .entry(project_id.clone())
                .or_default()
                .subs
                .insert(sub_id.clone());
            if let Some(connection) = state.connections.get_mut(&self.id) {
                connection.subs.insert(sub_id.clone());
            }
            let presence = routing::is_presence(&subscription);
            let token = inner.next_load.fetch_add(1, Ordering::Relaxed);
            state.subs.insert(
                sub_id.clone(),
                SubEntry {
                    connection: self.id,
                    request_id: request_id.into(),
                    subscription: subscription.clone(),
                    project_id,
                    seq: 0,
                    revision: 0,
                    phase: if presence {
                        Phase::Live
                    } else {
                        Phase::Loading(token)
                    },
                    pending: Vec::new(),
                },
            );
            if presence {
                send_presence_snapshot(state, &sub_id, now);
                None
            } else {
                Some(token)
            }
        };
        if let Some(token) = load {
            inner.load(&sub_id, token, &subscription);
        }
        sub_id
    }

    /// Answers `unsubscribe`. Queued patches of the subscription are dropped.
    pub fn unsubscribe(&self, subscription_id: &SubscriptionId) {
        let mut guard = self.inner.lock();
        let state = &mut *guard;
        if state
            .subs
            .get(subscription_id)
            .is_some_and(|sub| sub.connection == self.id)
        {
            remove_sub(state, subscription_id);
        }
    }

    /// Answers `resync`: queued patches of the subscription are dropped and
    /// a fresh `subscribed` follows. The sequence continues from where it
    /// was; the next patch has the new `subscribed.seq + 1`.
    pub fn resync(&self, subscription_id: &SubscriptionId) {
        let inner = &self.inner;
        let now = inner.now();
        let load = {
            let mut guard = inner.lock();
            let state = &mut *guard;
            let Some(sub) = state
                .subs
                .get_mut(subscription_id)
                .filter(|sub| sub.connection == self.id)
            else {
                self.outbox.push(
                    ServerMessage::Error(Box::new(ErrorMessage {
                        request_id: None,
                        error: ProtocolError::new(
                            ErrorCode::NotFound,
                            format!("No subscription {subscription_id} on this connection."),
                        ),
                    })),
                    None,
                    now,
                );
                return;
            };
            self.outbox.purge(subscription_id);
            sub.pending.clear();
            if routing::is_presence(&sub.subscription) {
                sub.phase = Phase::Live;
                send_presence_snapshot(state, subscription_id, now);
                None
            } else {
                let token = inner.next_load.fetch_add(1, Ordering::Relaxed);
                sub.phase = Phase::Loading(token);
                Some((token, sub.subscription.clone()))
            }
        };
        if let Some((token, subscription)) = load {
            inner.load(subscription_id, token, &subscription);
        }
    }

    /// Answers `presence` from a person's client. Throttled per actor; the
    /// latest update is always sent once the window passes.
    pub fn set_presence(&self, project_id: &ProjectId, update: PresenceUpdate) {
        let inner = &self.inner;
        let now = inner.now();
        let mut guard = inner.lock();
        let state = &mut *guard;
        let message = {
            let project = state.projects.entry(project_id.clone()).or_default();
            let entry = project
                .presence
                .entry(self.actor.id.clone())
                .or_insert_with(|| PresenceEntry::new(&self.actor, now));
            entry.connections.insert(self.id);
            entry.state.actor = self.actor.clone();
            entry.state.page_id = update.page_id;
            entry.state.artboard_id = update.artboard_id;
            entry.state.cursor = update.cursor;
            entry.state.selection = update.selection;
            entry.state.following = update.following;
            touch_and_throttle(entry, project_id, now, inner.config.presence_throttle_ms)
        };
        if let Some(message) = message {
            broadcast(state, project_id, &message, now, inner.config.max_queued());
        }
    }

    /// Keeps this connection's presence from expiring, for example on every
    /// `ping`. Presence is otherwise kept alive only by updates.
    pub fn keep_alive(&self) {
        let now = self.inner.now();
        let mut state = self.inner.lock();
        for project in state.projects.values_mut() {
            for entry in project.presence.values_mut() {
                if entry.connections.contains(&self.id) {
                    entry.updated_ms = now;
                }
            }
        }
    }

    /// Queues a reply such as `welcome`, `writeAccepted`, `error` or `pong`
    /// behind everything already queued.
    pub fn send(&self, message: ServerMessage) {
        self.outbox.push(message, None, self.inner.now());
    }

    /// The next outbound message, if one is queued.
    pub fn try_recv(&self) -> Option<ServerMessage> {
        self.outbox.pop()
    }

    /// Waits for the next outbound message. Returns `None` once closed.
    pub async fn recv(&self) -> Option<ServerMessage> {
        loop {
            if let Some(message) = self.outbox.pop() {
                return Some(message);
            }
            if self.outbox.is_closed() {
                return None;
            }
            self.outbox.wait().await;
        }
    }

    /// Messages waiting to be read.
    pub fn queued(&self) -> usize {
        self.outbox.len()
    }
}

impl Drop for Connection {
    fn drop(&mut self) {
        let inner = &self.inner;
        let now = inner.now();
        let mut guard = inner.lock();
        let state = &mut *guard;
        let subs: Vec<SubscriptionId> = state
            .connections
            .get(&self.id)
            .map(|connection| connection.subs.iter().cloned().collect())
            .unwrap_or_default();
        for sub_id in &subs {
            remove_sub(state, sub_id);
        }
        state.connections.remove(&self.id);
        self.outbox.close();

        let mut removed: Vec<(ProjectId, ActorId)> = Vec::new();
        for (project_id, project) in &mut state.projects {
            project.presence.retain(|actor_id, entry| {
                let held = entry.connections.remove(&self.id);
                if held && entry.connections.is_empty() {
                    removed.push((project_id.clone(), actor_id.clone()));
                    return false;
                }
                true
            });
        }
        for (project_id, actor_id) in &removed {
            let message = removed_message(project_id, actor_id);
            broadcast(state, project_id, &message, now, inner.config.max_queued());
        }
    }
}

fn cursor_artboard(cursor: &CursorTarget) -> ArtboardId {
    match cursor {
        CursorTarget::Point(point) => point.artboard_id.clone(),
        CursorTarget::Node(node) => node.artboard_id.clone(),
    }
}

fn upserted(project_id: &ProjectId, state: PresenceState) -> ServerMessage {
    ServerMessage::PresenceUpserted(Box::new(PresenceUpserted {
        project_id: project_id.clone(),
        state,
    }))
}

fn removed_message(project_id: &ProjectId, actor_id: &ActorId) -> ServerMessage {
    ServerMessage::PresenceRemoved(PresenceRemoved {
        project_id: project_id.clone(),
        actor_id: actor_id.clone(),
    })
}

fn throttle_open(entry: &PresenceEntry, now: u64, throttle_ms: u64) -> bool {
    entry
        .last_broadcast_ms
        .is_none_or(|last| now.saturating_sub(last) >= throttle_ms)
}

/// Stamps an updated presence entry and returns the broadcast to send now,
/// or marks it to send once the throttle window passes.
fn touch_and_throttle(
    entry: &mut PresenceEntry,
    project_id: &ProjectId,
    now: u64,
    throttle_ms: u64,
) -> Option<ServerMessage> {
    entry.state.updated_at = format_rfc3339_ms(now);
    entry.updated_ms = now;
    if throttle_open(entry, now, throttle_ms) {
        entry.dirty = false;
        entry.last_broadcast_ms = Some(now);
        Some(upserted(project_id, entry.state.clone()))
    } else {
        entry.dirty = true;
        None
    }
}

/// Queues a presence message to every live presence subscriber of a project.
fn broadcast(
    state: &mut State,
    project_id: &ProjectId,
    message: &ServerMessage,
    now: u64,
    max: usize,
) {
    let Some(project) = state.projects.get(project_id) else {
        return;
    };
    for sub_id in &project.subs {
        let Some(sub) = state.subs.get_mut(sub_id) else {
            continue;
        };
        if sub.phase != Phase::Live || !routing::is_presence(&sub.subscription) {
            continue;
        }
        if let Some(connection) = state.connections.get(&sub.connection) {
            deliver(connection, sub, sub_id, message.clone(), now, max);
        }
    }
}

/// Queues a counted message; past the limit the subscription is marked
/// behind instead of growing the queue.
fn deliver(
    connection: &ConnectionEntry,
    sub: &mut SubEntry,
    sub_id: &SubscriptionId,
    message: ServerMessage,
    now: u64,
    max: usize,
) {
    let queued = connection.outbox.push(message, Some(sub_id), now);
    if queued > max {
        mark_behind(connection, sub, sub_id, ResyncReason::Behind, now);
    }
}

fn mark_behind(
    connection: &ConnectionEntry,
    sub: &mut SubEntry,
    sub_id: &SubscriptionId,
    reason: ResyncReason,
    now: u64,
) {
    sub.phase = Phase::Behind;
    sub.pending.clear();
    connection.outbox.purge(sub_id);
    connection.outbox.push(
        ServerMessage::ResyncRequired(ResyncRequired {
            subscription_id: sub_id.clone(),
            reason,
        }),
        None,
        now,
    );
}

fn send_presence_snapshot(state: &State, sub_id: &SubscriptionId, now: u64) {
    let Some(sub) = state.subs.get(sub_id) else {
        return;
    };
    let Some(connection) = state.connections.get(&sub.connection) else {
        return;
    };
    let (generation, presence) = state
        .projects
        .get(&sub.project_id)
        .map(|project| {
            (
                project.generation,
                project
                    .presence
                    .values()
                    .map(|entry| entry.state.clone())
                    .collect(),
            )
        })
        .unwrap_or_default();
    connection.outbox.push(
        ServerMessage::Subscribed(Box::new(Subscribed {
            request_id: sub.request_id.clone(),
            subscription_id: sub_id.clone(),
            seq: sub.seq,
            generation,
            snapshot: Snapshot::Presence(PresenceSnapshot { presence }),
        })),
        None,
        now,
    );
}

fn remove_sub(state: &mut State, sub_id: &SubscriptionId) -> Option<SubEntry> {
    let sub = state.subs.remove(sub_id)?;
    if let Some(project) = state.projects.get_mut(&sub.project_id) {
        project.subs.remove(sub_id);
    }
    if let Some(connection) = state.connections.get_mut(&sub.connection) {
        connection.subs.remove(sub_id);
        connection.outbox.purge(sub_id);
    }
    Some(sub)
}
