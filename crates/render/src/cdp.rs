//! A small Chrome DevTools Protocol client: commands over one WebSocket,
//! with flat sessions for page targets. Events are ignored; the renderer
//! waits on the page itself instead.

use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use tokio::sync::{mpsc, oneshot};
use tokio::task::JoinHandle;
use tokio_tungstenite::tungstenite::Message;

type Pending = Arc<Mutex<HashMap<u64, oneshot::Sender<Result<Value, String>>>>>;

fn lock<T>(mutex: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    mutex
        .lock()
        .unwrap_or_else(|poisoned| poisoned.into_inner())
}

/// One DevTools connection to a browser.
pub struct Cdp {
    outbox: mpsc::UnboundedSender<Message>,
    pending: Pending,
    next_id: AtomicU64,
    tasks: Vec<JoinHandle<()>>,
}

impl Cdp {
    /// Connects to the browser's DevTools WebSocket.
    pub async fn connect(url: &str) -> Result<Self, String> {
        let (socket, _) = tokio_tungstenite::connect_async(url)
            .await
            .map_err(|err| format!("couldn't reach the browser's DevTools socket: {err}"))?;
        let (mut sink, mut stream) = socket.split();
        let (outbox, mut queued) = mpsc::unbounded_channel::<Message>();
        let pending: Pending = Arc::default();

        let writer = tokio::spawn(async move {
            while let Some(message) = queued.recv().await {
                if sink.send(message).await.is_err() {
                    break;
                }
            }
            let _ = sink.close().await;
        });

        let replies = pending.clone();
        let reader = tokio::spawn(async move {
            while let Some(Ok(message)) = stream.next().await {
                let text = match &message {
                    Message::Text(text) => text.as_str().to_owned(),
                    Message::Binary(bytes) => String::from_utf8_lossy(bytes).into_owned(),
                    Message::Close(_) => break,
                    _ => continue,
                };
                let Ok(value) = serde_json::from_str::<Value>(&text) else {
                    continue;
                };
                let Some(id) = value.get("id").and_then(Value::as_u64) else {
                    continue;
                };
                let Some(reply) = lock(&replies).remove(&id) else {
                    continue;
                };
                let outcome = match value.get("error") {
                    Some(error) => Err(error
                        .get("message")
                        .and_then(Value::as_str)
                        .unwrap_or("the browser refused the command")
                        .to_owned()),
                    None => Ok(value.get("result").cloned().unwrap_or(Value::Null)),
                };
                let _ = reply.send(outcome);
            }
            for (_, reply) in lock(&replies).drain() {
                let _ = reply.send(Err("the browser closed its DevTools socket".into()));
            }
        });

        Ok(Self {
            outbox,
            pending,
            next_id: AtomicU64::new(1),
            tasks: vec![writer, reader],
        })
    }

    /// Sends a command, on a page session when `session` is given, and
    /// waits for its result.
    pub async fn send(
        &self,
        session: Option<&str>,
        method: &str,
        params: Value,
    ) -> Result<Value, String> {
        let id = self.next_id.fetch_add(1, Ordering::Relaxed);
        let mut command = json!({ "id": id, "method": method, "params": params });
        if let Some(session) = session {
            command["sessionId"] = Value::String(session.to_owned());
        }
        let (reply, answer) = oneshot::channel();
        lock(&self.pending).insert(id, reply);
        if self
            .outbox
            .send(Message::Text(command.to_string().into()))
            .is_err()
        {
            lock(&self.pending).remove(&id);
            return Err("the browser's DevTools socket is closed".into());
        }
        match answer.await {
            Ok(result) => result.map_err(|err| format!("{method}: {err}")),
            Err(_) => Err(format!("{method}: the browser stopped answering")),
        }
    }
}

impl Drop for Cdp {
    fn drop(&mut self) {
        for task in &self.tasks {
            task.abort();
        }
    }
}
