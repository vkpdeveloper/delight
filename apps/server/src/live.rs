//! The editor's live channel: a WebSocket at `/ws`.
//!
//! Protocol version 1. Every message is a JSON text frame with a `type`.
//!
//! The editor sends:
//! - `open { project }` to watch a project (by ID or file name);
//! - `subscribe { all?, outline?, library?, artboards? }` to choose which patches arrive;
//! - `call { id, tool, args }` to run one of the 15 tools as the signed-in person;
//! - `presence { state }` with its cursor, selection and viewport;
//! - `ping`.
//!
//! The server sends `hello`, `opened`, `subscribed`, `result { id, ok, value | error }`,
//! `patch`, `stale` (a scope you don't follow changed), `presence { key, state }`
//! (people and agents, `state: null` when they leave), `resync` (you fell behind:
//! read again), `pong` and `error`.
//!
//! Each connection has its own outbox. A slow or stalled editor only delays its
//! own messages: saves are acknowledged before patches are published, and the
//! broadcast channel drops what a slow reader misses instead of waiting.

use crate::{
    AppState,
    access::Viewer,
    engine::{Caller, CallerKind, Scope},
    error::{Error, ErrorCode},
    mcp,
    projects::{Event, Handle},
    util::{new_id, now_millis},
};
use axum::{
    Extension,
    body::Bytes,
    extract::{
        Query, State,
        ws::{Message, Utf8Bytes, WebSocket, WebSocketUpgrade},
    },
    response::{IntoResponse, Response},
};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::{
    collections::HashSet,
    sync::{
        Arc,
        atomic::{AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::sync::{Semaphore, broadcast, mpsc, watch};

pub const PROTOCOL: u32 = 1;
const PING_EVERY: Duration = Duration::from_secs(20);
const IDLE_LIMIT: Duration = Duration::from_secs(60);
const PRESENCE_GAP: Duration = Duration::from_millis(15);
const MAX_PRESENCE_BYTES: usize = 8 * 1024;
const MAX_ARTBOARD_SUBSCRIPTIONS: usize = 512;

pub struct Hub {
    connections: AtomicUsize,
    max: usize,
    shutdown: watch::Sender<bool>,
}

impl Hub {
    pub fn new(max: usize) -> Self {
        Self {
            connections: AtomicUsize::new(0),
            max: max.max(1),
            shutdown: watch::channel(false).0,
        }
    }

    pub fn count(&self) -> usize {
        self.connections.load(Ordering::Relaxed)
    }

    /// Asks every connection to close, so a graceful shutdown can finish.
    pub fn shutdown(&self) {
        self.shutdown.send_replace(true);
    }
}

struct Counted(Arc<AppState>);

impl Drop for Counted {
    fn drop(&mut self) {
        self.0.live.connections.fetch_sub(1, Ordering::Relaxed);
    }
}

#[derive(Deserialize)]
pub struct WsQuery {
    project: Option<String>,
}

pub async fn upgrade(
    State(state): State<Arc<AppState>>,
    Query(query): Query<WsQuery>,
    Extension(viewer): Extension<Viewer>,
    ws: WebSocketUpgrade,
) -> Response {
    let hub = &state.live;
    if hub.connections.fetch_add(1, Ordering::Relaxed) >= hub.max {
        hub.connections.fetch_sub(1, Ordering::Relaxed);
        return Error::new(ErrorCode::Busy, "Too many editors are connected.")
            .retry_after(2000)
            .into_response();
    }
    let counted = Counted(state.clone());
    let limit = state.config.limits.max_ws_message_bytes;
    ws.max_message_size(limit)
        .max_frame_size(limit)
        .on_upgrade(move |socket| async move {
            let _counted = counted;
            run(socket, state, viewer, query.project).await;
        })
}

#[derive(Debug, Clone)]
struct Subs {
    all: bool,
    outline: bool,
    library: bool,
    artboards: HashSet<String>,
}

impl Default for Subs {
    fn default() -> Self {
        Self {
            all: true,
            outline: true,
            library: true,
            artboards: HashSet::new(),
        }
    }
}

impl Subs {
    fn to_json(&self) -> Value {
        json!({
            "all": self.all,
            "outline": self.outline,
            "library": self.library,
            "artboards": self.artboards,
        })
    }

    fn select<'a>(&self, connection: &str, event: &'a Event) -> Option<&'a Utf8Bytes> {
        if event.skip.as_deref() == Some(connection) {
            return None;
        }
        let wanted = match &event.scope {
            None => true,
            Some(_) if self.all => true,
            Some(Scope::Artboard(id)) => self.artboards.contains(id),
            Some(Scope::Library) => self.library,
            Some(Scope::Project | Scope::Page(_)) => self.outline,
        };
        if wanted {
            Some(&event.text)
        } else if self.outline {
            event.notice.as_ref()
        } else {
            None
        }
    }
}

struct Conn {
    id: String,
    viewer: Viewer,
    handle: Option<Arc<Handle>>,
    subs: Subs,
    last_presence: Option<Instant>,
    calls: Arc<Semaphore>,
}

impl Conn {
    fn caller(&self) -> Caller {
        Caller {
            kind: CallerKind::Person,
            id: self.viewer.id.clone(),
            name: self.viewer.name.clone(),
            label: self.viewer.name.clone(),
            color: self.viewer.color.clone(),
            client: Some("editor".into()),
            client_label: Some("Editor".into()),
            client_name: None,
            model: None,
            reasoning: None,
            session: self.id.clone(),
        }
    }

    fn leave(&mut self) {
        if let Some(handle) = self.handle.take() {
            handle.remove_presence(&self.id);
        }
    }
}

fn text(value: Value) -> Utf8Bytes {
    value.to_string().into()
}

fn error_message(error: &Error, about: Option<&Value>) -> Utf8Bytes {
    text(json!({ "type": "error", "about": about, "error": error.to_json() }))
}

async fn send(socket: &mut WebSocket, message: Message, limit: Duration) -> bool {
    matches!(
        tokio::time::timeout(limit, socket.send(message)).await,
        Ok(Ok(()))
    )
}

async fn next_event(
    events: Option<&mut broadcast::Receiver<Arc<Event>>>,
) -> Result<Arc<Event>, broadcast::error::RecvError> {
    match events {
        Some(events) => events.recv().await,
        None => std::future::pending().await,
    }
}

async fn run(mut socket: WebSocket, state: Arc<AppState>, viewer: Viewer, project: Option<String>) {
    let mut conn = Conn {
        id: new_id("conn"),
        viewer,
        handle: None,
        subs: Subs::default(),
        last_presence: None,
        calls: Arc::new(Semaphore::new(
            state.config.limits.max_calls_per_connection.max(1),
        )),
    };
    let mut events: Option<broadcast::Receiver<Arc<Event>>> = None;
    let (outbox, mut queued) = mpsc::channel::<Utf8Bytes>(64);
    let mut shutdown = state.live.shutdown.subscribe();
    let mut ping = tokio::time::interval_at(tokio::time::Instant::now() + PING_EVERY, PING_EVERY);
    let mut last_seen = Instant::now();
    let limit = state.config.limits.ws_send_timeout;

    let hello = json!({
        "type": "hello",
        "protocol": PROTOCOL,
        "connection": conn.id,
        "viewer": conn.viewer,
        "server": {
            "version": env!("CARGO_PKG_VERSION"),
            "engine": state.projects.engine_name(),
            "durable": state.projects.durable(),
        },
    });
    if !send(&mut socket, Message::Text(text(hello)), limit).await {
        return;
    }
    if let Some(project) = project {
        let reply = open(&state, &mut conn, &mut events, &project, None).await;
        if !send(&mut socket, Message::Text(reply), limit).await {
            conn.leave();
            return;
        }
    }

    loop {
        tokio::select! {
            incoming = socket.recv() => {
                let Some(Ok(message)) = incoming else { break };
                last_seen = Instant::now();
                let reply = match message {
                    Message::Text(body) => {
                        handle_text(&state, &mut conn, &mut events, &outbox, body.as_str()).await
                    }
                    Message::Binary(_) => Some(error_message(
                        &Error::invalid("Send JSON text messages."),
                        None,
                    )),
                    Message::Close(_) => break,
                    Message::Ping(_) | Message::Pong(_) => None,
                };
                if let Some(reply) = reply
                    && !send(&mut socket, Message::Text(reply), limit).await
                {
                    break;
                }
            }
            Some(message) = queued.recv() => {
                if !send(&mut socket, Message::Text(message), limit).await {
                    break;
                }
            }
            event = next_event(events.as_mut()) => {
                let message = match event {
                    Ok(event) => conn.subs.select(&conn.id, &event).cloned(),
                    Err(broadcast::error::RecvError::Lagged(missed)) => {
                        let info = conn.handle.as_ref().map(|h| h.info());
                        Some(text(json!({ "type": "resync", "project": info, "missed": missed })))
                    }
                    Err(broadcast::error::RecvError::Closed) => {
                        events = None;
                        None
                    }
                };
                if let Some(message) = message
                    && !send(&mut socket, Message::Text(message), limit).await
                {
                    break;
                }
            }
            _ = ping.tick() => {
                if last_seen.elapsed() > IDLE_LIMIT
                    || !send(&mut socket, Message::Ping(Bytes::new()), limit).await
                {
                    break;
                }
            }
            _ = shutdown.changed() => {
                let _ = send(&mut socket, Message::Close(None), limit).await;
                break;
            }
        }
    }
    conn.leave();
}

async fn open(
    state: &Arc<AppState>,
    conn: &mut Conn,
    events: &mut Option<broadcast::Receiver<Arc<Event>>>,
    project: &str,
    about: Option<&Value>,
) -> Utf8Bytes {
    conn.leave();
    *events = None;
    match state.projects.resolve(project).await {
        Ok(handle) => {
            // Subscribe before reading the state, so nothing falls in between.
            *events = Some(handle.subscribe());
            let message = json!({
                "type": "opened",
                "project": handle.info(),
                "file": handle.file,
                "presence": handle.presence(),
                "subscription": conn.subs.to_json(),
            });
            conn.handle = Some(handle);
            text(message)
        }
        Err(err) => error_message(&err, about),
    }
}

async fn handle_text(
    state: &Arc<AppState>,
    conn: &mut Conn,
    events: &mut Option<broadcast::Receiver<Arc<Event>>>,
    outbox: &mpsc::Sender<Utf8Bytes>,
    body: &str,
) -> Option<Utf8Bytes> {
    let message: Value = match serde_json::from_str(body) {
        Ok(Value::Object(map)) => Value::Object(map),
        _ => {
            return Some(error_message(
                &Error::invalid("Messages must be JSON objects."),
                None,
            ));
        }
    };
    let kind = message
        .get("type")
        .and_then(Value::as_str)
        .unwrap_or_default();
    match kind {
        "ping" => Some(text(json!({ "type": "pong", "at": now_millis() }))),
        "open" => {
            let Some(project) = message.get("project").and_then(Value::as_str) else {
                return Some(error_message(
                    &Error::invalid("open needs `project`."),
                    Some(&message),
                ));
            };
            Some(open(state, conn, events, project, Some(&message)).await)
        }
        "subscribe" => {
            let flag = |name: &str, current: bool| {
                message
                    .get(name)
                    .and_then(Value::as_bool)
                    .unwrap_or(current)
            };
            conn.subs.all = flag("all", false);
            conn.subs.outline = flag("outline", true);
            conn.subs.library = flag("library", conn.subs.library);
            if let Some(list) = message.get("artboards").and_then(Value::as_array) {
                conn.subs.artboards = list
                    .iter()
                    .filter_map(Value::as_str)
                    .filter(|id| !id.is_empty() && id.len() <= 128)
                    .take(MAX_ARTBOARD_SUBSCRIPTIONS)
                    .map(str::to_string)
                    .collect();
            }
            Some(text(
                json!({ "type": "subscribed", "subscription": conn.subs.to_json() }),
            ))
        }
        "presence" => {
            let handle = conn.handle.clone()?;
            let now = Instant::now();
            if conn.last_presence.is_some_and(|at| now - at < PRESENCE_GAP) {
                return None;
            }
            conn.last_presence = Some(now);
            let mut value = match message.get("state") {
                Some(Value::Object(map)) => Value::Object(map.clone()),
                _ => Value::Object(Map::new()),
            };
            if value.to_string().len() > MAX_PRESENCE_BYTES {
                return Some(error_message(
                    &Error::new(
                        ErrorCode::PayloadTooLarge,
                        "Presence state is limited to 8 KB.",
                    ),
                    None,
                ));
            }
            value["kind"] = json!("person");
            value["viewer"] = json!(conn.viewer);
            value["at"] = json!(now_millis());
            handle.set_presence(&conn.id, value, None);
            None
        }
        "call" => {
            let id = message.get("id").cloned().unwrap_or(Value::Null);
            let Some(tool) = message
                .get("tool")
                .and_then(Value::as_str)
                .map(str::to_string)
            else {
                return Some(text(json!({
                    "type": "result", "id": id, "ok": false,
                    "error": Error::invalid("call needs `tool`.").to_json(),
                })));
            };
            let mut args = message.get("args").cloned().unwrap_or_else(|| json!({}));
            if let (Value::Object(map), Some(handle)) = (&mut args, &conn.handle) {
                map.entry("project").or_insert_with(|| json!(handle.id()));
            }
            let Ok(permit) = conn.calls.clone().try_acquire_owned() else {
                let busy = Error::new(
                    ErrorCode::Busy,
                    "Too many calls are running on this connection.",
                )
                .retry_after(100);
                return Some(text(
                    json!({ "type": "result", "id": id, "ok": false, "error": busy.to_json() }),
                ));
            };
            let state = state.clone();
            let caller = conn.caller();
            let outbox = outbox.clone();
            tokio::spawn(async move {
                let _permit = permit;
                let started = Instant::now();
                let result = mcp::execute(&state, &caller, &[], &tool, args).await;
                state.metrics.record("ws.call", started.elapsed());
                let reply = match result {
                    Ok(value) => json!({ "type": "result", "id": id, "ok": true, "value": value }),
                    Err(err) => {
                        json!({ "type": "result", "id": id, "ok": false, "error": err.to_json() })
                    }
                };
                let _ = outbox.send(text(reply)).await;
            });
            None
        }
        _ => Some(error_message(
            &Error::invalid("Unknown message type. Use open, subscribe, call, presence or ping."),
            Some(&message),
        )),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn event(scope: Option<Scope>) -> Event {
        Event {
            scope,
            skip: Some("me".into()),
            text: String::from("full").into(),
            notice: Some(String::from("notice").into()),
        }
    }

    #[test]
    fn delivers_by_subscription() {
        let mut subs = Subs::default();
        let a = event(Some(Scope::Artboard("a".into())));
        assert_eq!(subs.select("you", &a).map(|t| t.as_str()), Some("full"));
        assert!(subs.select("me", &a).is_none());
        subs.all = false;
        assert_eq!(subs.select("you", &a).map(|t| t.as_str()), Some("notice"));
        subs.artboards.insert("a".into());
        assert_eq!(subs.select("you", &a).map(|t| t.as_str()), Some("full"));
        subs.outline = false;
        let b = event(Some(Scope::Artboard("b".into())));
        assert!(subs.select("you", &b).is_none());
        assert_eq!(
            subs.select("you", &event(None)).map(|t| t.as_str()),
            Some("full")
        );
    }
}
