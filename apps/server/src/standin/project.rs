//! One open project in the stand-in: a worker thread that owns the document,
//! its subscriptions and presence, and runs jobs one at a time from a short
//! bounded queue. Fan-out only queues messages on each viewer's outbox, so a
//! slow viewer never holds up a save.

use super::doc::{Changes, Doc};
use crate::boundary::{ConnectionId, Outbox, Queued};
use crate::util::{now_rfc3339, write_private};
use delight_protocol::{
    Actor, ActorId, ActorKind, AgentSessionId, ArtboardId, DesignLink, Enforcement, ErrorCode,
    Library, NodeId, OperationId, PageId, Policy, ProjectId, ProtocolError, SubscriptionId,
    WriteRequest, WriteResult,
    mcp::SharedSelection,
    sync::{
        Activity, ArtboardChanged, Change, CursorTarget, IssuesSnapshot, LibrarySnapshot,
        NodeChanged, PageChanged, Patch, PresenceRemoved, PresenceSnapshot, PresenceState,
        PresenceUpdate, PresenceUpserted, ProjectChanged, Removed, ResyncReason, ResyncRequired,
        ServerMessage, Snapshot, Subscribed, Subscription,
    },
};
use std::collections::{HashMap, HashSet};
use std::panic::{AssertUnwindSafe, catch_unwind};
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, AtomicUsize, Ordering};
use std::sync::mpsc::{Receiver, SyncSender, TrySendError, sync_channel};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tokio::sync::oneshot;

/// How long a dirty project waits before it is written to disk.
const SAVE_AFTER: Duration = Duration::from_secs(2);
/// Reading presence from one agent is sent at most this often.
const READING_EVERY: Duration = Duration::from_secs(1);
/// How long a caller is asked to wait when the queue is full.
const RETRY_AFTER_MS: u64 = 250;

pub type Job = Box<dyn FnOnce(&mut Worker) + Send>;

enum Msg {
    Run(Job),
    Close(oneshot::Sender<()>),
}

/// What a project worker needs from the runtime's settings.
#[derive(Clone)]
pub struct Settings {
    pub base: String,
    pub queue_depth: usize,
    pub per_caller: usize,
    pub presence_ttl: Duration,
}

/// The handle the registry keeps for an open project.
pub struct Handle {
    pub id: ProjectId,
    pub file_name: String,
    tx: SyncSender<Msg>,
    per_caller: usize,
    callers: Mutex<HashMap<String, usize>>,
    in_flight: AtomicUsize,
    subscribers: Arc<AtomicUsize>,
    /// The size of the project's last saved form, standing in for the memory
    /// it holds.
    bytes: Arc<AtomicUsize>,
    opened: Instant,
    last_used_ms: AtomicU64,
}

struct InFlight<'a> {
    handle: &'a Handle,
    caller: String,
}

impl Drop for InFlight<'_> {
    fn drop(&mut self) {
        self.handle.in_flight.fetch_sub(1, Ordering::AcqRel);
        let mut callers = crate::util::lock(&self.handle.callers);
        if let Some(count) = callers.get_mut(&self.caller) {
            *count -= 1;
            if *count == 0 {
                callers.remove(&self.caller);
            }
        }
    }
}

impl Handle {
    /// Starts the worker thread for `doc`, saved at `path`, whose saved form
    /// is `bytes` long.
    pub fn open(
        doc: Doc,
        path: PathBuf,
        file_name: String,
        bytes: usize,
        settings: Settings,
    ) -> std::io::Result<Arc<Self>> {
        let (tx, rx) = sync_channel(settings.queue_depth.max(1));
        let subscribers = Arc::new(AtomicUsize::new(0));
        let bytes = Arc::new(AtomicUsize::new(bytes));
        let id = doc.project.id.clone();
        let worker = Worker {
            doc,
            path,
            dirty: false,
            changed_at: Instant::now(),
            base: settings.base.clone(),
            presence_ttl: settings.presence_ttl,
            subs: HashMap::new(),
            presence: HashMap::new(),
            subscribers: subscribers.clone(),
            bytes: bytes.clone(),
        };
        std::thread::Builder::new()
            .name(format!(
                "delight-{}",
                &id.as_str()[..id.as_str().len().min(12)]
            ))
            .spawn(move || work(worker, rx))?;
        Ok(Arc::new(Self {
            id,
            file_name,
            tx,
            per_caller: settings.per_caller.max(1),
            callers: Mutex::new(HashMap::new()),
            in_flight: AtomicUsize::new(0),
            subscribers,
            bytes,
            opened: Instant::now(),
            last_used_ms: AtomicU64::new(0),
        }))
    }

    /// Roughly how much memory the project holds: the size of its last saved
    /// form.
    pub fn bytes(&self) -> usize {
        self.bytes.load(Ordering::Relaxed)
    }

    fn touch(&self) {
        let ms = self.opened.elapsed().as_millis() as u64;
        self.last_used_ms.store(ms, Ordering::Relaxed);
    }

    /// How long since anyone used the project.
    pub fn idle_for(&self) -> Duration {
        let last = Duration::from_millis(self.last_used_ms.load(Ordering::Relaxed));
        self.opened.elapsed().saturating_sub(last)
    }

    /// Whether anything still needs the project open.
    pub fn busy(&self) -> bool {
        self.in_flight.load(Ordering::Acquire) > 0 || self.subscribers.load(Ordering::Acquire) > 0
    }

    pub fn subscribers(&self) -> usize {
        self.subscribers.load(Ordering::Acquire)
    }

    /// Runs `f` on the project's worker after the jobs already queued.
    /// `caller` limits how many jobs one agent session or viewer may queue.
    pub async fn run<T: Send + 'static>(
        &self,
        caller: &str,
        f: impl FnOnce(&mut Worker) -> T + Send + 'static,
    ) -> Result<T, ProtocolError> {
        self.touch();
        {
            let mut callers = crate::util::lock(&self.callers);
            let count = callers.entry(caller.to_string()).or_default();
            if *count >= self.per_caller {
                return Err(ProtocolError::new(
                    ErrorCode::RateLimited,
                    "Too many requests from you are waiting on this project.",
                )
                .with_retry_after_ms(RETRY_AFTER_MS)
                .with_next_action("Wait for your earlier calls to finish, then retry."));
            }
            *count += 1;
        }
        self.in_flight.fetch_add(1, Ordering::AcqRel);
        let _guard = InFlight {
            handle: self,
            caller: caller.to_string(),
        };
        let (reply, answer) = oneshot::channel();
        let job: Job = Box::new(move |worker| {
            let _ = reply.send(f(worker));
        });
        match self.tx.try_send(Msg::Run(job)) {
            Ok(()) => {}
            Err(TrySendError::Full(_)) => {
                return Err(ProtocolError::new(
                    ErrorCode::QueueFull,
                    "This project is busy with other writes.",
                )
                .with_retry_after_ms(RETRY_AFTER_MS)
                .with_next_action("Retry the same request with the same operation ID shortly."));
            }
            Err(TrySendError::Disconnected(_)) => return Err(closed()),
        }
        let result = answer.await.map_err(|_| {
            ProtocolError::new(
                ErrorCode::Internal,
                "The project worker stopped unexpectedly.",
            )
        });
        self.touch();
        result
    }

    /// Queues housekeeping without waiting; skipped when the queue is full.
    pub fn tick(&self) {
        let _ = self.tx.try_send(Msg::Run(Box::new(Worker::tick)));
    }

    /// Saves and stops the worker.
    pub async fn close(&self) {
        let (done, wait) = oneshot::channel();
        // A full queue still drains: use a blocking send off the runtime.
        let tx = self.tx.clone();
        let sent = tokio::task::spawn_blocking(move || tx.send(Msg::Close(done)).is_ok()).await;
        if matches!(sent, Ok(true)) {
            let _ = wait.await;
        }
    }
}

fn closed() -> ProtocolError {
    ProtocolError::new(ErrorCode::ProjectNotOpen, "The project was closed.")
        .with_next_action("Open the project again with `project`.")
}

fn work(mut worker: Worker, rx: Receiver<Msg>) {
    while let Ok(msg) = rx.recv() {
        match msg {
            Msg::Run(job) => {
                if catch_unwind(AssertUnwindSafe(|| job(&mut worker))).is_err() {
                    tracing::error!(project = %worker.doc.project.id, "a project job panicked");
                }
            }
            Msg::Close(done) => {
                worker.close();
                let _ = done.send(());
                return;
            }
        }
    }
    worker.close();
}

struct Sub {
    connection: ConnectionId,
    outbox: Outbox,
    subscription: Subscription,
    seq: u64,
    behind: bool,
}

/// Who a presence entry belongs to, so it goes away with them.
#[derive(Clone, PartialEq, Eq)]
pub enum Owner {
    Connection(ConnectionId),
    Session(AgentSessionId),
}

struct Present {
    state: PresenceState,
    owner: Owner,
    /// Agents fade out after the presence TTL; people stay until they leave.
    expires: Option<Instant>,
    sent: Instant,
}

/// What an agent is doing and where, for its presence.
pub struct Doing {
    pub activity: Activity,
    pub page_id: Option<PageId>,
    pub artboard_id: Option<ArtboardId>,
    pub cursor: Option<CursorTarget>,
    pub label: Option<String>,
}

impl Doing {
    pub fn reading(page_id: Option<PageId>, artboard_id: Option<ArtboardId>) -> Self {
        Self {
            activity: Activity::Reading,
            page_id,
            artboard_id,
            cursor: None,
            label: None,
        }
    }
}

/// The worker's state. Only the worker thread touches it.
pub struct Worker {
    pub doc: Doc,
    path: PathBuf,
    dirty: bool,
    changed_at: Instant,
    pub base: String,
    presence_ttl: Duration,
    subs: HashMap<SubscriptionId, Sub>,
    presence: HashMap<ActorId, Present>,
    subscribers: Arc<AtomicUsize>,
    bytes: Arc<AtomicUsize>,
}

impl Worker {
    fn tick(&mut self) {
        let now = Instant::now();
        let expired: Vec<ActorId> = self
            .presence
            .iter()
            .filter(|(_, p)| p.expires.is_some_and(|at| at <= now))
            .map(|(id, _)| id.clone())
            .collect();
        for actor in expired {
            self.remove_presence(&actor);
        }
        if self.dirty && self.changed_at.elapsed() >= SAVE_AFTER {
            self.save();
        }
    }

    /// Writes the project file if anything changed.
    pub fn save(&mut self) {
        if !self.dirty {
            return;
        }
        match serde_json::to_vec(&self.doc.saved()) {
            Ok(bytes) => match write_private(&self.path, &bytes) {
                Ok(()) => {
                    self.dirty = false;
                    self.bytes.store(bytes.len(), Ordering::Relaxed);
                }
                Err(err) => tracing::error!(path = %self.path.display(), %err, "saving failed"),
            },
            Err(err) => tracing::error!(%err, "serializing the project failed"),
        }
    }

    fn close(&mut self) {
        self.save();
        for (id, sub) in self.subs.drain() {
            sub.outbox
                .send(ServerMessage::ResyncRequired(ResyncRequired {
                    subscription_id: id,
                    reason: ResyncReason::Reopened,
                }));
        }
        self.subscribers.store(0, Ordering::Release);
    }

    pub fn subscription_count(&self, connection: ConnectionId) -> usize {
        self.subs
            .values()
            .filter(|s| s.connection == connection)
            .count()
    }

    fn snapshot(&self, subscription: &Subscription) -> Result<Snapshot, ProtocolError> {
        Ok(match subscription {
            Subscription::Outline(_) => Snapshot::Outline(self.doc.outline_snapshot()),
            Subscription::Artboard(scope) => {
                let snapshot = self
                    .doc
                    .artboard_snapshot(&scope.artboard_id)
                    .ok_or_else(|| {
                        ProtocolError::new(
                            ErrorCode::NotFound,
                            format!("No artboard `{}` in this project.", scope.artboard_id),
                        )
                    })?;
                Snapshot::Artboard(snapshot)
            }
            Subscription::Library(_) => Snapshot::Library(LibrarySnapshot {
                library: Library {
                    revision: self.doc.project.library_revision,
                    collections: Vec::new(),
                    variables: Vec::new(),
                    components: Vec::new(),
                    assets: Vec::new(),
                },
                policy: Policy {
                    enforcement: Enforcement::Guided,
                    rules: Vec::new(),
                },
                exceptions: Vec::new(),
            }),
            Subscription::Presence(_) => Snapshot::Presence(PresenceSnapshot {
                presence: self.presence_list(),
            }),
            Subscription::Issues(_) => Snapshot::Issues(IssuesSnapshot { issues: Vec::new() }),
        })
    }

    pub fn subscribe(
        &mut self,
        connection: ConnectionId,
        outbox: Outbox,
        request_id: String,
        subscription: Subscription,
    ) -> Result<SubscriptionId, ProtocolError> {
        let snapshot = self.snapshot(&subscription)?;
        let id = SubscriptionId::generate();
        outbox.send(ServerMessage::Subscribed(Box::new(Subscribed {
            request_id,
            subscription_id: id.clone(),
            seq: 0,
            generation: self.doc.project.generation,
            snapshot,
        })));
        self.subs.insert(
            id.clone(),
            Sub {
                connection,
                outbox,
                subscription,
                seq: 0,
                behind: false,
            },
        );
        self.subscribers.store(self.subs.len(), Ordering::Release);
        Ok(id)
    }

    pub fn unsubscribe(&mut self, id: &SubscriptionId) {
        self.subs.remove(id);
        self.subscribers.store(self.subs.len(), Ordering::Release);
    }

    /// Answers a resync with a fresh snapshot at the current sequence.
    pub fn resync(&mut self, id: &SubscriptionId) -> Result<(), ProtocolError> {
        let Some(sub) = self.subs.get(id) else {
            return Err(ProtocolError::new(
                ErrorCode::NotFound,
                format!("No subscription `{id}`."),
            )
            .with_next_action("Subscribe again."));
        };
        let snapshot = self.snapshot(&sub.subscription)?;
        let sub = self.subs.get_mut(id).expect("checked above");
        sub.behind = false;
        sub.outbox
            .send(ServerMessage::Subscribed(Box::new(Subscribed {
                request_id: id.to_string(),
                subscription_id: id.clone(),
                seq: sub.seq,
                generation: self.doc.project.generation,
                snapshot,
            })));
        Ok(())
    }

    /// Drops what a closed viewer left behind.
    pub fn drop_connection(&mut self, connection: ConnectionId) {
        self.subs.retain(|_, s| s.connection != connection);
        self.subscribers.store(self.subs.len(), Ordering::Release);
        self.drop_owner(&Owner::Connection(connection));
    }

    /// Drops an ended agent session's presence.
    pub fn drop_session(&mut self, session: &AgentSessionId) {
        self.drop_owner(&Owner::Session(session.clone()));
    }

    fn drop_owner(&mut self, owner: &Owner) {
        let gone: Vec<ActorId> = self
            .presence
            .iter()
            .filter(|(_, p)| &p.owner == owner)
            .map(|(id, _)| id.clone())
            .collect();
        for actor in gone {
            self.remove_presence(&actor);
        }
    }

    pub fn presence_list(&self) -> Vec<PresenceState> {
        let mut list: Vec<PresenceState> =
            self.presence.values().map(|p| p.state.clone()).collect();
        list.sort_by(|a, b| a.actor.display_name.cmp(&b.actor.display_name));
        list
    }

    /// Selections people and agents share, with links to them.
    pub fn selections(&self) -> Vec<SharedSelection> {
        let mut selections: Vec<SharedSelection> = self
            .presence
            .values()
            .filter(|p| !p.state.selection.is_empty() || p.state.artboard_id.is_some())
            .map(|p| SharedSelection {
                actor: p.state.actor.clone(),
                page_id: p.state.page_id.clone(),
                artboard_id: p.state.artboard_id.clone(),
                node_ids: p.state.selection.clone(),
                link: self.doc.link(
                    &self.base,
                    p.state.page_id.clone(),
                    p.state.artboard_id.clone(),
                    p.state.selection.clone(),
                ),
            })
            .collect();
        // People first: their selection is usually what an agent was asked
        // to work on.
        selections.sort_by_key(|s| {
            (
                s.actor.kind != ActorKind::Person,
                s.actor.display_name.clone(),
            )
        });
        selections
    }

    fn presence_outboxes(&self) -> Vec<Outbox> {
        let mut seen = HashSet::new();
        self.subs
            .values()
            .filter(|s| matches!(s.subscription, Subscription::Presence(_)))
            .filter(|s| seen.insert(s.connection))
            .map(|s| s.outbox.clone())
            .collect()
    }

    fn remove_presence(&mut self, actor: &ActorId) {
        if self.presence.remove(actor).is_some() {
            for outbox in self.presence_outboxes() {
                outbox.send(ServerMessage::PresenceRemoved(PresenceRemoved {
                    project_id: self.doc.project.id.clone(),
                    actor_id: actor.clone(),
                }));
            }
        }
    }

    fn put_presence(&mut self, state: PresenceState, owner: Owner, expires: Option<Instant>) {
        let message = ServerMessage::PresenceUpserted(Box::new(PresenceUpserted {
            project_id: self.doc.project.id.clone(),
            state: state.clone(),
        }));
        self.presence.insert(
            state.actor.id.clone(),
            Present {
                state,
                owner,
                expires,
                sent: Instant::now(),
            },
        );
        for outbox in self.presence_outboxes() {
            outbox.send(message.clone());
        }
    }

    /// A viewer moved, selected or followed someone.
    pub fn person_presence(
        &mut self,
        connection: ConnectionId,
        actor: Actor,
        update: PresenceUpdate,
    ) {
        let page_id = update.page_id.or_else(|| {
            update
                .artboard_id
                .as_ref()
                .and_then(|a| self.doc.artboard_page(a))
        });
        let state = PresenceState {
            actor,
            page_id,
            artboard_id: update.artboard_id,
            cursor: update.cursor,
            selection: update.selection.into_iter().take(1000).collect(),
            activity: Activity::Idle,
            label: None,
            following: update.following,
            updated_at: now_rfc3339(),
        };
        self.put_presence(state, Owner::Connection(connection), None);
    }

    /// Shows an agent reading or working somewhere. Reading is sent at most
    /// once a second per agent.
    pub fn agent_presence(&mut self, session: &AgentSessionId, actor: &Actor, doing: Doing) {
        let Doing {
            activity,
            page_id,
            artboard_id,
            cursor,
            label,
        } = doing;
        if let Some(current) = self.presence.get(&actor.id)
            && activity == Activity::Reading
            && current.state.activity == Activity::Reading
            && current.sent.elapsed() < READING_EVERY
        {
            return;
        }
        let page_id =
            page_id.or_else(|| artboard_id.as_ref().and_then(|a| self.doc.artboard_page(a)));
        let selection = match &cursor {
            Some(CursorTarget::Node(node)) => vec![node.node_id.clone()],
            _ => Vec::new(),
        };
        let state = PresenceState {
            actor: actor.clone(),
            page_id,
            artboard_id,
            cursor,
            selection,
            activity,
            label,
            following: None,
            updated_at: now_rfc3339(),
        };
        let expires = Some(Instant::now() + self.presence_ttl);
        self.put_presence(state, Owner::Session(session.clone()), expires);
    }

    /// Commits a batch for `actor`, shows an agent's cursor where it wrote,
    /// then sends patches to every subscription the change touches.
    pub fn write(
        &mut self,
        request: &WriteRequest,
        actor: &Actor,
        session: Option<&AgentSessionId>,
    ) -> Result<WriteResult, ProtocolError> {
        let committed = self.doc.apply(request, actor, &self.base)?;
        if committed.result.replayed || committed.result.dry_run.is_some() {
            return Ok(committed.result);
        }
        if !committed.changes.is_empty() {
            self.dirty = true;
            self.changed_at = Instant::now();
        }
        if let Some(session) = session {
            let artboard = match &committed.cursor {
                Some(CursorTarget::Node(node)) => Some(node.artboard_id.clone()),
                Some(CursorTarget::Point(point)) => Some(point.artboard_id.clone()),
                None => committed.result.artboards.keys().next().cloned(),
            };
            let doing = Doing {
                activity: Activity::Writing,
                page_id: committed.page_id.clone(),
                artboard_id: artboard,
                cursor: committed.cursor.clone(),
                label: request.label.clone(),
            };
            self.agent_presence(session, actor, doing);
        }
        self.fan_out(
            &committed.changes,
            &committed.result.operation_id,
            &actor.id,
            committed.cursor.as_ref(),
        );
        Ok(committed.result)
    }

    fn changes_for(
        &self,
        subscription: &Subscription,
        changes: &Changes,
    ) -> (Vec<Change>, u64, bool) {
        let mut out = Vec::new();
        match subscription {
            Subscription::Outline(_) => {
                if changes.project {
                    out.push(Change::ProjectUpdated(ProjectChanged {
                        project: self.doc.project.clone(),
                    }));
                }
                for (id, page) in &changes.pages {
                    out.push(match page {
                        Some(page) => Change::PageUpserted(PageChanged { page: page.clone() }),
                        None => Change::PageRemoved(Removed { id: id.to_string() }),
                    });
                }
                for (id, artboard) in &changes.artboards {
                    out.push(match artboard {
                        Some(artboard) => Change::ArtboardUpserted(ArtboardChanged {
                            artboard: artboard.clone(),
                        }),
                        None => Change::ArtboardRemoved(Removed { id: id.to_string() }),
                    });
                }
                (out, self.doc.project.document_revision, false)
            }
            Subscription::Artboard(scope) => {
                let mut ended = false;
                let mut revision = 0;
                if let Some((_, artboard)) = changes
                    .artboards
                    .iter()
                    .find(|(id, _)| *id == scope.artboard_id)
                {
                    match artboard {
                        Some(artboard) => {
                            revision = artboard.revision;
                            out.push(Change::ArtboardUpserted(ArtboardChanged {
                                artboard: artboard.clone(),
                            }));
                        }
                        None => {
                            ended = true;
                            out.push(Change::ArtboardRemoved(Removed {
                                id: scope.artboard_id.to_string(),
                            }));
                        }
                    }
                }
                if !ended {
                    for change in &changes.nodes {
                        match &change.after {
                            Some(node) if node.artboard_id == scope.artboard_id => {
                                out.push(Change::NodeUpserted(NodeChanged { node: node.clone() }));
                            }
                            _ if change.before.as_ref() == Some(&scope.artboard_id) => {
                                out.push(Change::NodeRemoved(Removed {
                                    id: change.id.to_string(),
                                }));
                            }
                            _ => {}
                        }
                    }
                }
                (out, revision, ended)
            }
            _ => (out, 0, false),
        }
    }

    fn fan_out(
        &mut self,
        changes: &Changes,
        operation_id: &OperationId,
        actor_id: &ActorId,
        cursor: Option<&CursorTarget>,
    ) {
        if changes.is_empty() {
            return;
        }
        let mut ended_ids = Vec::new();
        let ids: Vec<SubscriptionId> = self.subs.keys().cloned().collect();
        for id in ids {
            let (list, revision, ended) = {
                let sub = &self.subs[&id];
                self.changes_for(&sub.subscription, changes)
            };
            if list.is_empty() {
                continue;
            }
            let sub = self.subs.get_mut(&id).expect("listed above");
            if ended {
                ended_ids.push(id.clone());
            }
            if sub.behind {
                continue;
            }
            sub.seq += 1;
            let patch = Patch {
                subscription_id: id.clone(),
                seq: sub.seq,
                generation: self.doc.project.generation,
                revision,
                operation_id: Some(operation_id.clone()),
                actor_id: Some(actor_id.clone()),
                cursor: cursor.cloned(),
                changes: list,
            };
            match sub.outbox.send_patch(patch) {
                Queued::Yes => {}
                Queued::Full => {
                    sub.behind = true;
                    sub.outbox
                        .send(ServerMessage::ResyncRequired(ResyncRequired {
                            subscription_id: id.clone(),
                            reason: ResyncReason::Behind,
                        }));
                }
                Queued::Closed => ended_ids.push(id.clone()),
            }
        }
        for id in ended_ids {
            self.subs.remove(&id);
        }
        self.subscribers.store(self.subs.len(), Ordering::Release);
    }

    /// The first node of a design link that still exists, else the nearest
    /// place that does, for `selection`.
    pub fn resolve(&self, link: &DesignLink) -> (bool, Option<DesignLink>, Option<String>) {
        let artboard_ok = link
            .artboard_id
            .as_ref()
            .is_none_or(|a| self.doc.has_artboard(a));
        let nodes_ok = link.node_ids.iter().all(|n| self.doc.has_node(n));
        if artboard_ok && nodes_ok {
            return (true, None, None);
        }
        let mut fallback = DesignLink::project(self.doc.project.id.clone());
        let kept: Vec<NodeId> = link
            .node_ids
            .iter()
            .filter(|n| self.doc.has_node(n))
            .cloned()
            .collect();
        fallback.artboard_id = link
            .artboard_id
            .clone()
            .filter(|a| self.doc.has_artboard(a))
            .or_else(|| kept.first().and_then(|n| self.doc.node_artboard(n)));
        fallback.page_id = fallback
            .artboard_id
            .as_ref()
            .and_then(|a| self.doc.artboard_page(a))
            .or_else(|| link.page_id.clone());
        fallback.node_ids = kept;
        let explanation = if artboard_ok {
            "Some of the linked layers were deleted; the link now points at what is left."
        } else {
            "The linked artboard was deleted; the link now points at the page it was on."
        };
        (false, Some(fallback), Some(explanation.to_string()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use delight_protocol::{
        CreateArtboard, Expectations, InsertNodes, NewNode, NodeKind, Op, Parent, Position,
        sync::{ArtboardScope, ProjectScope},
    };
    use std::collections::BTreeMap;

    fn worker(dir: &std::path::Path) -> Worker {
        Worker {
            doc: Doc::new("Atom"),
            path: dir.join("atom.delight.json"),
            dirty: false,
            changed_at: Instant::now(),
            base: "http://127.0.0.1:7410".into(),
            presence_ttl: Duration::from_secs(45),
            subs: HashMap::new(),
            presence: HashMap::new(),
            subscribers: Arc::new(AtomicUsize::new(0)),
            bytes: Arc::new(AtomicUsize::new(0)),
        }
    }

    fn agent() -> (AgentSessionId, Actor) {
        let session = AgentSessionId::generate();
        let actor = crate::actors::Actors::new()
            .declare(
                &session,
                &delight_protocol::ClientInfo {
                    name: "codex-mcp-client".into(),
                    version: "1.0.0".into(),
                },
                &ProjectId::generate(),
                &delight_protocol::AgentDeclaration {
                    model: "a-model".into(),
                    reasoning_effort: "low".into(),
                    display_name: None,
                    client_kind: None,
                },
            )
            .unwrap();
        (session, actor)
    }

    async fn drain(outbox: &Outbox) -> Vec<ServerMessage> {
        let mut out = Vec::new();
        while !outbox.is_empty() {
            out.push(outbox.next().await.unwrap());
        }
        out
    }

    #[tokio::test]
    async fn agent_writes_show_presence_before_the_patch() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = worker(dir.path());
        let project = w.doc.project.id.clone();
        let page = w.doc.outline_snapshot().pages[0].id.clone();
        let (session, actor) = agent();
        let outbox = Outbox::new(16, 64);
        w.subscribe(
            1,
            outbox.clone(),
            "r1".into(),
            Subscription::Presence(ProjectScope {
                project_id: project.clone(),
            }),
        )
        .unwrap();
        w.subscribe(
            1,
            outbox.clone(),
            "r2".into(),
            Subscription::Outline(ProjectScope {
                project_id: project.clone(),
            }),
        )
        .unwrap();
        let create = WriteRequest {
            project_id: project.clone(),
            operation_id: OperationId::generate(),
            expect: Expectations {
                generation: 0,
                document: Some(1),
                ..Default::default()
            },
            ops: vec![Op::CreateArtboard(CreateArtboard {
                id: None,
                page_id: page,
                name: "Home".into(),
                x: 0.0,
                y: 0.0,
                width: 1440.0,
                height: 900.0,
                modes: BTreeMap::new(),
            })],
            dry_run: false,
            label: None,
        };
        let result = w.write(&create, &actor, Some(&session)).unwrap();
        let artboard = ArtboardId(result.created[0].id.clone());
        w.subscribe(
            1,
            outbox.clone(),
            "r3".into(),
            Subscription::Artboard(ArtboardScope {
                project_id: project.clone(),
                artboard_id: artboard.clone(),
            }),
        )
        .unwrap();
        drain(&outbox).await;

        let insert = WriteRequest {
            project_id: project,
            operation_id: OperationId::generate(),
            expect: Expectations {
                generation: 0,
                artboards: [(artboard.clone(), 1)].into_iter().collect(),
                ..Default::default()
            },
            ops: vec![Op::InsertNodes(InsertNodes {
                parent: Parent {
                    artboard_id: artboard,
                    node_id: None,
                },
                position: Position::End,
                nodes: vec![NewNode {
                    id: None,
                    parent_id: None,
                    kind: NodeKind::Frame,
                    name: "Hero".into(),
                    props: BTreeMap::new(),
                    instance: None,
                    slot: None,
                    interactions: Vec::new(),
                }],
            })],
            dry_run: false,
            label: Some("Adding the hero".into()),
        };
        w.write(&insert, &actor, Some(&session)).unwrap();
        let messages = drain(&outbox).await;
        let ServerMessage::PresenceUpserted(presence) = &messages[0] else {
            panic!("presence first, got {:?}", messages[0]);
        };
        assert_eq!(presence.state.activity, Activity::Writing);
        assert_eq!(presence.state.label.as_deref(), Some("Adding the hero"));
        assert!(presence.state.actor.agent.is_some());
        let patches: Vec<&Patch> = messages
            .iter()
            .filter_map(|m| match m {
                ServerMessage::Patch(p) => Some(p.as_ref()),
                _ => None,
            })
            .collect();
        // The outline sees the artboard's new revision; the artboard sees it
        // and the new node. Both carry the agent's cursor.
        assert_eq!(patches.len(), 2);
        for patch in &patches {
            assert_eq!(patch.cursor, presence.state.cursor);
            assert_eq!(patch.actor_id.as_ref(), Some(&actor.id));
        }
        assert!(w.dirty);
        w.save();
        assert!(dir.path().join("atom.delight.json").exists());
    }

    #[tokio::test]
    async fn slow_viewers_fall_behind_instead_of_blocking() {
        let dir = tempfile::tempdir().unwrap();
        let mut w = worker(dir.path());
        let project = w.doc.project.id.clone();
        let outbox = Outbox::new(1, 64);
        let id = w
            .subscribe(
                7,
                outbox.clone(),
                "r".into(),
                Subscription::Outline(ProjectScope {
                    project_id: project.clone(),
                }),
            )
            .unwrap();
        let person = crate::actors::person("local", "Ada", "#5452D1");
        for n in 0..3 {
            let rename = WriteRequest {
                project_id: project.clone(),
                operation_id: OperationId::generate(),
                expect: Expectations {
                    generation: 0,
                    document: Some(w.doc.project.document_revision),
                    ..Default::default()
                },
                ops: vec![Op::RenameProject(delight_protocol::RenameProject {
                    name: format!("Atom {n}"),
                })],
                dry_run: false,
                label: None,
            };
            w.write(&rename, &person, None).unwrap();
        }
        let messages = drain(&outbox).await;
        assert!(messages.iter().any(
            |m| matches!(m, ServerMessage::ResyncRequired(r) if r.reason == ResyncReason::Behind)
        ));
        w.resync(&id).unwrap();
        let messages = drain(&outbox).await;
        assert!(
            matches!(messages.last(), Some(ServerMessage::Subscribed(s)) if s.subscription_id == id)
        );
        w.drop_connection(7);
        assert_eq!(w.subscribers.load(Ordering::Acquire), 0);
    }
}
