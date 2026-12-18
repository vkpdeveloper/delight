//! Runtime page details and a clean shutdown.

use super::App;
use crate::{
    boundary::{BoxFuture, Lifecycle},
    util::lock,
};
use serde_json::{Value, json};

impl Lifecycle for App {
    fn name(&self) -> &'static str {
        "delight store"
    }

    /// Every acknowledged write is already in the project file.
    fn durable(&self) -> bool {
        true
    }

    fn stats(&self) -> Value {
        let hub = self.runtime.hub().stats();
        json!({
            "backend": self.name(),
            "durable": true,
            "openProjects": self.runtime.open_projects(),
            "queuedWrites": self.runtime.queued_writes(),
            "viewers": lock(&self.viewers).len(),
            "agentSessions": lock(&self.sessions).len(),
            "hub": {
                "connections": hub.connections,
                "subscriptions": hub.subscriptions,
                "pendingPatches": hub.pending_patches,
                "queuedMessages": hub.queued_messages,
            },
        })
    }

    fn shutdown(&self) -> BoxFuture<()> {
        let app = self.clone();
        Box::pin(async move {
            lock(&app.viewers).clear();
            if let Some(ticker) = lock(&app.ticker).take() {
                ticker.abort();
            }
            app.render.shutdown().await;
            let runtime = app.runtime.clone();
            let _ = tokio::task::spawn_blocking(move || runtime.shutdown()).await;
        })
    }
}
