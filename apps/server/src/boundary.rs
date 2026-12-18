//! The seams between the runtime's transport and the parts behind it.
//!
//! - [`ToolHandler`] receives every MCP `tools/call` with the calling session's
//!   [`AgentSessionId`] and its [`ClientInfo`] from `initialize`. The MCP tools
//!   (W1-06) implement it: they keep each session's agent identity from
//!   `context`, enforce `mcp::check_agent_identity` and stamp writes.
//! - [`SyncHub`] receives every `/ws` connection that said `hello`, and its
//!   later [`ClientMessage`]s, and answers through the connection's
//!   [`Outbox`]. The sync hub (W1-07) implements it.
//! - [`Lifecycle`] is what the runtime needs to run the two: a name for the
//!   runtime page, a tick for housekeeping and a clean shutdown.
//!
//! The runtime owns authentication, MCP sessions, the socket itself,
//! `hello`/`welcome` and `ping`/`pong`. W2-01 wires the real parts in; until
//! then [`crate::standin::Standin`] implements all three in memory.

use crate::util::lock;
use delight_protocol::{
    Actor, AgentSessionId, ClientInfo, ProtocolError,
    sync::{ClientMessage, Patch, ServerMessage},
};
use serde_json::Value;
use std::{
    collections::VecDeque,
    future::Future,
    pin::Pin,
    sync::{Arc, Mutex},
};
use tokio::sync::Notify;

pub type BoxFuture<T> = Pin<Box<dyn Future<Output = T> + Send + 'static>>;

/// One MCP `tools/call`.
#[derive(Debug, Clone)]
pub struct ToolCall {
    /// The MCP session, also sent as the `Mcp-Session-Id` header.
    pub session_id: AgentSessionId,
    /// `clientInfo` as the client sent it in `initialize`. A missing version
    /// is an empty string.
    pub client: ClientInfo,
    /// Project files this agent's token is limited to. Empty means all.
    pub allowed_files: Vec<String>,
    /// One of `delight_protocol::mcp::TOOL_NAMES`.
    pub name: String,
    /// The call's arguments, always a JSON object.
    pub arguments: Value,
}

/// Runs MCP tools. The runtime has already checked the agent's token, the
/// session and that `name` is a known tool.
pub trait ToolHandler: Send + Sync + 'static {
    /// Returns the tool's output (`<Tool>Output` from `delight_protocol::mcp`)
    /// or a `ProtocolError`, which the agent sees as a tool error with the
    /// error in its text content.
    fn call(&self, call: ToolCall) -> BoxFuture<Result<Value, ProtocolError>>;

    /// The MCP session ended or expired. Release its identity and presence.
    fn session_closed(&self, _session_id: &AgentSessionId) {}
}

/// Runs alongside the transport.
pub trait Lifecycle: Send + Sync + 'static {
    /// Shown on the runtime page, such as `memory`.
    fn name(&self) -> &'static str;

    /// Whether project contents survive a restart.
    fn durable(&self) -> bool;

    /// Called every few seconds: expire presence, close idle projects.
    fn tick(&self) {}

    /// Counts for `/api/metrics`, such as open projects.
    fn stats(&self) -> Value {
        Value::Object(Default::default())
    }

    /// Saves and closes everything. The server has stopped taking requests.
    fn shutdown(&self) -> BoxFuture<()>;
}

/// Identifies one `/ws` connection for its life.
pub type ConnectionId = u64;

/// A `/ws` connection that has said `hello`.
#[derive(Clone)]
pub struct Connection {
    pub id: ConnectionId,
    /// The `clientId` from `hello`, stable per editor tab.
    pub client_id: String,
    /// The person behind the editor, as sent in `welcome`.
    pub actor: Actor,
    pub outbox: Outbox,
}

/// Handles the live sync protocol for connected editors.
pub trait SyncHub: Send + Sync + 'static {
    fn connected(&self, connection: Connection);

    /// Any message after `hello` except `ping`. Messages from one connection
    /// start in arrival order and up to `max_calls_per_connection` run at
    /// once, so a slow write doesn't hold up presence.
    fn message(&self, connection: ConnectionId, message: ClientMessage) -> BoxFuture<()>;

    /// The socket closed. Drop its subscriptions and presence.
    fn disconnected(&self, connection: ConnectionId);
}

/// Whether a patch was queued.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Queued {
    Yes,
    /// The connection already holds its limit of patches. Mark the
    /// subscription behind and send `resyncRequired`.
    Full,
    Closed,
}

/// Messages waiting for one socket. Patches are capped, so a viewer that
/// stops reading costs a bounded amount of memory and never blocks the
/// sender; replies and notices are few and always queued, up to a hard cap
/// past which the connection is closed.
#[derive(Clone)]
pub struct Outbox {
    inner: Arc<OutboxInner>,
}

struct OutboxInner {
    queue: Mutex<OutboxQueue>,
    notify: Notify,
    max_patches: usize,
    max_messages: usize,
}

#[derive(Default)]
struct OutboxQueue {
    items: VecDeque<ServerMessage>,
    patches: usize,
    closed: bool,
}

impl Outbox {
    pub fn new(max_patches: usize, max_messages: usize) -> Self {
        Self {
            inner: Arc::new(OutboxInner {
                queue: Mutex::new(OutboxQueue::default()),
                notify: Notify::new(),
                max_patches: max_patches.max(1),
                max_messages: max_messages.max(max_patches.max(1) + 16),
            }),
        }
    }

    /// Queues a reply or notice. Returns false if the connection is closed,
    /// or closes it when too many messages are waiting.
    pub fn send(&self, message: ServerMessage) -> bool {
        let mut queue = lock(&self.inner.queue);
        if queue.closed {
            return false;
        }
        if queue.items.len() >= self.inner.max_messages {
            queue.closed = true;
            queue.items.clear();
            queue.patches = 0;
            drop(queue);
            self.inner.notify.notify_one();
            return false;
        }
        queue.items.push_back(message);
        drop(queue);
        self.inner.notify.notify_one();
        true
    }

    /// Queues a patch unless the connection already holds its limit.
    pub fn send_patch(&self, patch: Patch) -> Queued {
        let mut queue = lock(&self.inner.queue);
        if queue.closed {
            return Queued::Closed;
        }
        if queue.patches >= self.inner.max_patches || queue.items.len() >= self.inner.max_messages {
            return Queued::Full;
        }
        queue.items.push_back(ServerMessage::Patch(Box::new(patch)));
        queue.patches += 1;
        drop(queue);
        self.inner.notify.notify_one();
        Queued::Yes
    }

    /// Messages waiting to be written.
    pub fn len(&self) -> usize {
        lock(&self.inner.queue).items.len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    pub fn close(&self) {
        let mut queue = lock(&self.inner.queue);
        queue.closed = true;
        queue.items.clear();
        queue.patches = 0;
        drop(queue);
        self.inner.notify.notify_one();
    }

    pub fn is_closed(&self) -> bool {
        lock(&self.inner.queue).closed
    }

    /// The next message to write, or `None` once closed. One reader only.
    pub async fn next(&self) -> Option<ServerMessage> {
        loop {
            {
                let mut queue = lock(&self.inner.queue);
                if queue.closed {
                    return None;
                }
                if let Some(message) = queue.items.pop_front() {
                    if matches!(message, ServerMessage::Patch(_)) {
                        queue.patches = queue.patches.saturating_sub(1);
                    }
                    return Some(message);
                }
            }
            // `notify_one` stores a permit when nobody waits, so a message
            // queued between the check and here still wakes us.
            self.inner.notify.notified().await;
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use delight_protocol::{SubscriptionId, sync::Pong};

    fn patch(seq: u64) -> Patch {
        Patch {
            subscription_id: SubscriptionId::generate(),
            seq,
            generation: 0,
            revision: seq,
            operation_id: None,
            actor_id: None,
            cursor: None,
            changes: Vec::new(),
        }
    }

    #[tokio::test]
    async fn caps_patches_but_keeps_replies() {
        let outbox = Outbox::new(2, 8);
        assert_eq!(outbox.send_patch(patch(1)), Queued::Yes);
        assert_eq!(outbox.send_patch(patch(2)), Queued::Yes);
        assert_eq!(outbox.send_patch(patch(3)), Queued::Full);
        assert!(outbox.send(ServerMessage::Pong(Pong { t: 7 })));
        assert!(matches!(outbox.next().await, Some(ServerMessage::Patch(_))));
        assert_eq!(outbox.send_patch(patch(4)), Queued::Yes);
        assert_eq!(outbox.len(), 3);
        outbox.close();
        assert!(outbox.next().await.is_none());
        assert_eq!(outbox.send_patch(patch(5)), Queued::Closed);
    }

    #[tokio::test]
    async fn closes_when_replies_pile_up() {
        let outbox = Outbox::new(1, 17);
        for t in 0..17 {
            assert!(outbox.send(ServerMessage::Pong(Pong { t })));
        }
        assert!(!outbox.send(ServerMessage::Pong(Pong { t: 99 })));
        assert!(outbox.is_closed());
    }
}
