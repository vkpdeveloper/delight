//! Live updates: one viewer per written artboard, subscribed over `/ws` like
//! an editor tab. It times each write from the moment the client sent it to
//! the moment its patch arrives (end to end, through the server and the
//! socket). Painting is not part of this measure: commit-to-paint needs the
//! editor's own frame timing and is reported as not measured here.

use super::{conn::Server, writer::SentLog};
use crate::{Result, SimError};
use futures_util::{SinkExt, StreamExt};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    sync::{Arc, OnceLock},
    time::{Duration, Instant},
};
use tokio::sync::watch;
use tokio_tungstenite::{
    connect_async_with_config,
    tungstenite::{
        Message, client::IntoClientRequest, http::HeaderValue, protocol::WebSocketConfig,
    },
};

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ViewerReport {
    pub project: String,
    pub artboard: String,
    pub patches: u64,
    pub resyncs: u64,
    /// Send-to-patch times of measured writes, in milliseconds.
    #[serde(skip)]
    pub end_to_end_ms: Vec<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

pub type Socket =
    tokio_tungstenite::WebSocketStream<tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>>;

async fn open(server: &Server) -> Result<Socket> {
    let mut request = format!("ws://{}/ws", server.addr)
        .into_client_request()
        .map_err(|err| SimError(format!("Bad socket address: {err}")))?;
    if let Some(cookie) = &server.cookie
        && let Ok(value) = HeaderValue::from_str(cookie)
    {
        request.headers_mut().insert("Cookie", value);
    }
    let config = WebSocketConfig::default()
        .max_frame_size(Some(256 << 20))
        .max_message_size(Some(256 << 20));
    let (socket, _) = connect_async_with_config(request, Some(config), false)
        .await
        .map_err(|err| SimError(format!("Couldn't open the live socket: {err}")))?;
    Ok(socket)
}

async fn send(socket: &mut Socket, value: Value) -> Result<()> {
    socket
        .send(Message::Text(value.to_string().into()))
        .await
        .map_err(|err| SimError(format!("Couldn't send on the live socket: {err}")))
}

async fn next(socket: &mut Socket, limit: Duration) -> Result<Option<Value>> {
    loop {
        let message = match tokio::time::timeout(limit, socket.next()).await {
            Err(_) => return Ok(None),
            Ok(None) => return Err(SimError("The server closed the live socket.".into())),
            Ok(Some(Err(err))) => return Err(SimError(format!("Live socket failed: {err}"))),
            Ok(Some(Ok(message))) => message,
        };
        if let Message::Text(text) = message
            && let Ok(value) = serde_json::from_str::<Value>(text.as_str())
        {
            return Ok(Some(value));
        }
    }
}

/// Connects and subscribes. Returns once the snapshot has arrived.
pub async fn connect(server: &Server, project: &str, artboard: &str) -> Result<Socket> {
    let mut socket = open(server).await?;
    send(
        &mut socket,
        json!({ "type": "hello", "protocolVersion": 1, "clientId": format!("load-{artboard}") }),
    )
    .await?;
    send(
        &mut socket,
        json!({
            "type": "subscribe",
            "requestId": "board",
            "subscription": { "kind": "artboard", "projectId": project, "artboardId": artboard },
        }),
    )
    .await?;
    let deadline = Instant::now() + Duration::from_secs(60);
    while Instant::now() < deadline {
        match next(&mut socket, Duration::from_secs(5)).await? {
            Some(message) if message["type"] == "subscribed" => return Ok(socket),
            Some(message) if message["type"] == "error" => {
                return Err(SimError(format!(
                    "Subscribing to {artboard} failed: {message}"
                )));
            }
            _ => {}
        }
    }
    Err(SimError(format!(
        "Subscribing to {artboard} got no snapshot."
    )))
}

/// Watches until `stop` turns true. It starts reading as soon as the
/// socket is subscribed, so the server never sees it idle while the
/// clients start; `measure_from` is set once the trace's start is known.
pub async fn watch(
    mut socket: Socket,
    project: String,
    artboard: String,
    sent: SentLog,
    measure_from: Arc<OnceLock<Instant>>,
    mut stop: watch::Receiver<bool>,
) -> ViewerReport {
    let mut report = ViewerReport {
        project,
        artboard,
        ..ViewerReport::default()
    };
    loop {
        let message = tokio::select! {
            _ = stop.changed() => break,
            message = socket.next() => message,
        };
        let text = match message {
            Some(Ok(Message::Text(text))) => text,
            Some(Ok(_)) => continue,
            Some(Err(err)) => {
                report.error = Some(format!("Live socket failed: {err}"));
                break;
            }
            None => {
                report.error = Some("The server closed the live socket.".into());
                break;
            }
        };
        let arrived = Instant::now();
        let Ok(value) = serde_json::from_str::<Value>(text.as_str()) else {
            continue;
        };
        match value["type"].as_str() {
            Some("patch") => {
                report.patches += 1;
                let Some(operation) = value["operationId"].as_str() else {
                    continue;
                };
                let started = sent.lock().ok().and_then(|mut log| log.remove(operation));
                if let Some(started) = started
                    && let Some(from) = measure_from.get()
                    && started >= *from
                {
                    report
                        .end_to_end_ms
                        .push((arrived - started).as_secs_f64() * 1000.0);
                }
            }
            Some("resyncRequired") => {
                report.resyncs += 1;
                if let Some(subscription) = value["subscriptionId"].as_str() {
                    let resync = json!({ "type": "resync", "subscriptionId": subscription });
                    if send(&mut socket, resync).await.is_err() {
                        report.error = Some("Couldn't ask for a resync.".into());
                        break;
                    }
                }
            }
            _ => {}
        }
    }
    let _ = socket.close(None).await;
    report
}
