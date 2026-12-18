//! The live channel at `/ws`, speaking [`delight_protocol::sync`].
//!
//! One socket per editor tab. The runtime checks the viewer, waits for
//! `hello`, answers `welcome` with the person's actor and the limits, and
//! answers `ping` with `pong`. Every other message goes to the
//! [`SyncHub`](crate::boundary::SyncHub), which answers through the
//! connection's [`Outbox`]. A writer drains the outbox with a send timeout,
//! so a viewer that stops reading is dropped instead of holding anything up.

use crate::{
    AppState,
    access::Viewer,
    actors,
    boundary::{Connection, Outbox},
    error::{Error, ErrorCode},
    util::{now_rfc3339, random_hex},
};
use axum::{
    Extension,
    body::Bytes,
    extract::{
        State,
        ws::{Message, WebSocket, WebSocketUpgrade},
    },
    response::{IntoResponse, Response},
};
use delight_protocol::{
    MAX_OPS_PER_BATCH, ProtocolError,
    sync::{ClientMessage, ErrorMessage, Pong, ServerMessage, SyncLimits, Welcome},
};
use serde_json::Value;
use std::{
    sync::{
        Arc,
        atomic::{AtomicU64, AtomicUsize, Ordering},
    },
    time::{Duration, Instant},
};
use tokio::sync::{Semaphore, watch};

pub use delight_protocol::sync::PROTOCOL_VERSION;

const HELLO_WITHIN: Duration = Duration::from_secs(10);
const PING_EVERY: Duration = Duration::from_secs(20);
const IDLE_LIMIT: Duration = Duration::from_secs(60);
/// Replies and notices a connection may have waiting beyond its patches.
const EXTRA_MESSAGES: usize = 64;

/// Open sockets, for the limit and for shutdown.
pub struct Sockets {
    connections: AtomicUsize,
    next_id: AtomicU64,
    max: usize,
    shutdown: watch::Sender<bool>,
}

impl Sockets {
    pub fn new(max: usize) -> Self {
        Self {
            connections: AtomicUsize::new(0),
            next_id: AtomicU64::new(1),
            max: max.max(1),
            shutdown: watch::channel(false).0,
        }
    }

    pub fn count(&self) -> usize {
        self.connections.load(Ordering::Relaxed)
    }

    /// Asks every socket to close, so a graceful shutdown can finish.
    pub fn shutdown(&self) {
        self.shutdown.send_replace(true);
    }
}

struct Counted(Arc<AppState>);

impl Drop for Counted {
    fn drop(&mut self) {
        self.0.sockets.connections.fetch_sub(1, Ordering::Relaxed);
    }
}

pub async fn upgrade(
    State(state): State<Arc<AppState>>,
    Extension(viewer): Extension<Viewer>,
    ws: WebSocketUpgrade,
) -> Response {
    let sockets = &state.sockets;
    if sockets.connections.fetch_add(1, Ordering::Relaxed) >= sockets.max {
        sockets.connections.fetch_sub(1, Ordering::Relaxed);
        return Error::new(
            ErrorCode::RateLimited,
            "Too many editor tabs are connected.",
        )
        .retry_after(2000)
        .into_response();
    }
    let counted = Counted(state.clone());
    let limit = state.config.limits.max_ws_message_bytes;
    ws.max_message_size(limit)
        .max_frame_size(limit)
        .on_upgrade(move |socket| async move {
            let _counted = counted;
            run(socket, state, viewer).await;
        })
}

/// The limits sent in `welcome`.
pub fn sync_limits(state: &AppState) -> SyncLimits {
    let limits = &state.config.limits;
    let clamp = |n: u128| n.min(u32::MAX as u128) as u32;
    SyncLimits {
        max_message_bytes: clamp(limits.max_ws_message_bytes as u128),
        max_ops_per_batch: MAX_OPS_PER_BATCH as u32,
        max_queued_patches: clamp(limits.event_buffer as u128),
        presence_ttl_ms: clamp(limits.agent_presence_ttl.as_millis()),
    }
}

fn error(request_id: Option<String>, error: ProtocolError) -> ServerMessage {
    ServerMessage::Error(Box::new(ErrorMessage { request_id, error }))
}

fn invalid(request_id: Option<String>, message: &str) -> ServerMessage {
    error(
        request_id,
        ProtocolError::new(ErrorCode::InvalidRequest, message),
    )
}

/// The request a reply answers, for messages that carry one.
fn request_id(message: &ClientMessage) -> Option<String> {
    match message {
        ClientMessage::Subscribe(subscribe) => Some(subscribe.request_id.clone()),
        ClientMessage::Write(write) => Some(write.request_id.clone()),
        _ => None,
    }
}

/// Parses a client message, or explains what was wrong with it.
fn parse(text: &str) -> Result<ClientMessage, ServerMessage> {
    serde_json::from_str(text).map_err(|err| {
        let request_id = serde_json::from_str::<Value>(text)
            .ok()
            .and_then(|v| v.get("requestId")?.as_str().map(str::to_owned));
        let detail = err.to_string();
        let detail: String = detail.chars().take(200).collect();
        invalid(
            request_id,
            &format!("That message doesn't match the sync protocol: {detail}"),
        )
    })
}

async fn send(socket: &mut WebSocket, message: Message, limit: Duration) -> bool {
    matches!(
        tokio::time::timeout(limit, socket.send(message)).await,
        Ok(Ok(()))
    )
}

async fn send_json(socket: &mut WebSocket, message: &ServerMessage, limit: Duration) -> bool {
    match serde_json::to_string(message) {
        Ok(text) => send(socket, Message::Text(text.into()), limit).await,
        Err(_) => false,
    }
}

/// Waits for `hello`. Anything else, or nothing, ends the connection.
async fn hello(socket: &mut WebSocket, limit: Duration) -> Option<String> {
    let deadline = tokio::time::Instant::now() + HELLO_WITHIN;
    loop {
        let incoming = tokio::time::timeout_at(deadline, socket.recv())
            .await
            .ok()??;
        let text = match incoming.ok()? {
            Message::Text(text) => text,
            Message::Ping(_) | Message::Pong(_) => continue,
            _ => return None,
        };
        let reply = match parse(text.as_str()) {
            Ok(ClientMessage::Hello(hello)) if hello.protocol_version == PROTOCOL_VERSION => {
                let client_id: String = hello.client_id.chars().take(128).collect();
                return Some(client_id);
            }
            Ok(ClientMessage::Hello(hello)) => error(
                None,
                ProtocolError::new(
                    ErrorCode::InvalidRequest,
                    format!(
                        "This runtime speaks sync protocol {PROTOCOL_VERSION}, not {}.",
                        hello.protocol_version
                    ),
                )
                .with_next_action("Reload the editor."),
            ),
            Ok(_) => invalid(None, "Send `hello` first."),
            Err(reply) => reply,
        };
        let _ = send_json(socket, &reply, limit).await;
        let _ = send(socket, Message::Close(None), limit).await;
        return None;
    }
}

/// Tells a viewer whose sign-in ended why the connection closes.
async fn signed_out(socket: &mut WebSocket, limit: Duration) {
    let message = error(
        None,
        ProtocolError::new(
            ErrorCode::Unauthorized,
            "Your sign-in ended. Sign in again to keep working.",
        ),
    );
    send_json(socket, &message, limit).await;
    send(socket, Message::Close(None), limit).await;
}

/// Serves one editor tab. Its sign-in is checked before every message, on
/// every heartbeat and whenever someone signs out, so a tab loses access as
/// soon as its session ends.
async fn run(mut socket: WebSocket, state: Arc<AppState>, viewer: Viewer) {
    let limits = &state.config.limits;
    let send_limit = limits.ws_send_timeout;
    let Some(client_id) = hello(&mut socket, send_limit).await else {
        return;
    };
    let id = state.sockets.next_id.fetch_add(1, Ordering::Relaxed);
    let actor = actors::person(&viewer.id, &viewer.name, &viewer.color);
    let welcome = ServerMessage::Welcome(Box::new(Welcome {
        protocol_version: PROTOCOL_VERSION,
        session_id: format!("ws_{}", random_hex(12)),
        actor: actor.clone(),
        server_time: now_rfc3339(),
        limits: sync_limits(&state),
    }));
    if !send_json(&mut socket, &welcome, send_limit).await {
        return;
    }

    let max_patches = limits.event_buffer.max(1);
    let outbox = Outbox::new(max_patches, max_patches + EXTRA_MESSAGES);
    state.hub.connected(Connection {
        id,
        client_id,
        actor,
        outbox: outbox.clone(),
    });
    let calls = Arc::new(Semaphore::new(limits.max_calls_per_connection.max(1)));
    let mut shutdown = state.sockets.shutdown.subscribe();
    let mut signouts = state.access.signouts();
    let mut ping = tokio::time::interval_at(tokio::time::Instant::now() + PING_EVERY, PING_EVERY);
    let mut last_seen = Instant::now();

    loop {
        tokio::select! {
            biased;
            _ = shutdown.changed() => {
                let _ = send(&mut socket, Message::Close(None), send_limit).await;
                break;
            }
            Ok(()) = signouts.changed() => {
                if !state.access.still_signed_in(&viewer) {
                    signed_out(&mut socket, send_limit).await;
                    break;
                }
            }
            next = outbox.next() => {
                let Some(message) = next else { break };
                if !send_json(&mut socket, &message, send_limit).await {
                    break;
                }
            }
            incoming = socket.recv() => {
                let Some(Ok(incoming)) = incoming else { break };
                last_seen = Instant::now();
                let text = match incoming {
                    Message::Text(text) => text,
                    Message::Binary(_) => {
                        outbox.send(invalid(None, "Send JSON text messages."));
                        continue;
                    }
                    Message::Close(_) => break,
                    Message::Ping(_) | Message::Pong(_) => continue,
                };
                if !state.access.still_signed_in(&viewer) {
                    signed_out(&mut socket, send_limit).await;
                    break;
                }
                match parse(text.as_str()) {
                    Ok(ClientMessage::Ping(ping)) => {
                        outbox.send(ServerMessage::Pong(Pong { t: ping.t }));
                    }
                    Ok(ClientMessage::Hello(_)) => {
                        outbox.send(invalid(None, "This connection already said hello."));
                    }
                    Ok(message) => {
                        if let Err(denied) = delight_auth::check_sync(viewer.permissions, &message) {
                            outbox.send(error(request_id(&message), denied));
                            continue;
                        }
                        let Ok(permit) = calls.clone().acquire_owned().await else { break };
                        let task = state.hub.message(id, message);
                        tokio::spawn(async move {
                            task.await;
                            drop(permit);
                        });
                    }
                    Err(reply) => {
                        outbox.send(reply);
                    }
                }
            }
            _ = ping.tick() => {
                if !state.access.still_signed_in(&viewer) {
                    signed_out(&mut socket, send_limit).await;
                    break;
                }
                if last_seen.elapsed() > IDLE_LIMIT
                    || !send(&mut socket, Message::Ping(Bytes::new()), send_limit).await
                {
                    break;
                }
            }
        }
    }
    outbox.close();
    state.hub.disconnected(id);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn explains_bad_messages() {
        let Err(ServerMessage::Error(reply)) = parse(r#"{"type":"subscribe","requestId":"r1"}"#)
        else {
            panic!("expected an error");
        };
        assert_eq!(reply.request_id.as_deref(), Some("r1"));
        assert_eq!(reply.error.code, ErrorCode::InvalidRequest);
        assert!(matches!(
            parse(r#"{"type":"ping","t":5}"#),
            Ok(ClientMessage::Ping(p)) if p.t == 5
        ));
    }
}
