//! Editor tabs on the sync hub. Each `/ws` connection gets a hub connection;
//! a task forwards the hub's messages into the socket's outbox in order.

use super::App;
use crate::{
    boundary::{BoxFuture, Connection, ConnectionId, Outbox, Queued, SyncHub},
    util::lock,
};
use delight_protocol::{
    Actor, ErrorCode, ProtocolError,
    sync::{ClientMessage, ErrorMessage, ServerMessage, WriteAccepted},
};
use delight_runtime::Role;
use std::{sync::Arc, time::Instant};
use tokio::task::JoinHandle;

pub(super) struct Viewer {
    hub: Arc<delight_sync::Connection>,
    actor: Actor,
    forward: Option<JoinHandle<()>>,
}

impl Drop for Viewer {
    fn drop(&mut self) {
        if let Some(forward) = self.forward.take() {
            forward.abort();
        }
    }
}

/// Moves the hub's messages into the socket's outbox until either closes.
async fn forward(hub: Arc<delight_sync::Connection>, outbox: Outbox) {
    while let Some(message) = hub.recv().await {
        match message {
            ServerMessage::Patch(patch) => {
                let subscription = patch.subscription_id.clone();
                match outbox.send_patch(*patch) {
                    Queued::Yes => {}
                    // The socket fell behind: start that view over.
                    Queued::Full => hub.resync(&subscription),
                    Queued::Closed => break,
                }
            }
            other => {
                if !outbox.send(other) {
                    break;
                }
            }
        }
    }
}

impl App {
    fn viewer(&self, id: ConnectionId) -> Option<(Arc<delight_sync::Connection>, Actor)> {
        lock(&self.viewers)
            .get(&id)
            .map(|viewer| (viewer.hub.clone(), viewer.actor.clone()))
    }
}

fn failed(err: tokio::task::JoinError) -> ProtocolError {
    ProtocolError::new(
        ErrorCode::Internal,
        format!("The request stopped unexpectedly: {err}."),
    )
}

impl SyncHub for App {
    fn connected(&self, connection: Connection) {
        let hub = Arc::new(self.runtime.hub().connect(connection.actor.clone()));
        let forward = tokio::runtime::Handle::try_current()
            .ok()
            .map(|handle| handle.spawn(forward(hub.clone(), connection.outbox.clone())));
        lock(&self.viewers).insert(
            connection.id,
            Viewer {
                hub,
                actor: connection.actor,
                forward,
            },
        );
    }

    fn message(&self, connection: ConnectionId, message: ClientMessage) -> BoxFuture<()> {
        let app = self.clone();
        Box::pin(async move {
            let Some((hub, actor)) = app.viewer(connection) else {
                return;
            };
            match message {
                // Subscribing reads a snapshot from disk.
                ClientMessage::Subscribe(subscribe) => {
                    let _ = tokio::task::spawn_blocking(move || {
                        hub.subscribe(subscribe.request_id, subscribe.subscription);
                    })
                    .await;
                }
                ClientMessage::Unsubscribe(unsubscribe) => {
                    hub.unsubscribe(&unsubscribe.subscription_id);
                }
                ClientMessage::Resync(resync) => {
                    let _ = tokio::task::spawn_blocking(move || {
                        hub.resync(&resync.subscription_id);
                    })
                    .await;
                }
                ClientMessage::Presence(presence) => {
                    hub.set_presence(&presence.project_id, presence.update);
                }
                ClientMessage::Write(write) => {
                    let started = Instant::now();
                    let runtime = app.runtime.clone();
                    let request = write.request;
                    let result = match tokio::task::spawn_blocking(move || {
                        runtime.write_as(&request, &actor, Role::Maintainer)
                    })
                    .await
                    {
                        Ok(result) => result,
                        Err(err) => Err(failed(err)),
                    };
                    app.metrics.record("write", started.elapsed());
                    hub.send(match result {
                        Ok(result) => ServerMessage::WriteAccepted(Box::new(WriteAccepted {
                            request_id: write.request_id,
                            result,
                        })),
                        Err(error) => ServerMessage::Error(Box::new(ErrorMessage {
                            request_id: Some(write.request_id),
                            error,
                        })),
                    });
                }
                // The transport answers these itself.
                ClientMessage::Hello(_) | ClientMessage::Ping(_) => {}
            }
        })
    }

    fn disconnected(&self, connection: ConnectionId) {
        lock(&self.viewers).remove(&connection);
    }
}
