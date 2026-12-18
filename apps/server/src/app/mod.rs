//! The server's real backend (W2-01): the runtime crate behind the three
//! boundaries in [`crate::boundary`].
//!
//! - [`tools`] runs MCP tool calls on `delight_mcp::McpTools` over the
//!   runtime, one `AgentSession` per MCP session.
//! - [`live`] connects each editor tab to the sync hub and runs its writes.
//! - [`lifecycle`] reports and shuts the runtime down.
//! - [`history`] serves the editor's version history (W2-05).
//! - [`assets`] serves asset bytes to the editor and to exports.
//!
//! Each later area gets its own file here and one line below.

mod assets;
mod attribution;
mod history;
mod issues;
mod lifecycle;
mod live;
mod render;
mod tools;
mod undo;

use crate::{AppState, config::Config, metrics::Metrics};
use axum::Router;
use delight_mcp::{AgentSession, McpTools};
use delight_protocol::AgentSessionId;
use delight_runtime::Runtime;
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
};
use tokio::task::JoinHandle;

/// The runtime and what the server keeps per MCP session and editor tab.
#[derive(Clone)]
pub struct App {
    runtime: Runtime,
    tools: Arc<McpTools<undo::Undoable<Runtime>>>,
    sessions: Arc<Mutex<HashMap<AgentSessionId, Arc<Mutex<AgentSession>>>>>,
    viewers: Arc<Mutex<HashMap<crate::boundary::ConnectionId, live::Viewer>>>,
    ticker: Arc<Mutex<Option<JoinHandle<()>>>>,
    metrics: Arc<Metrics>,
    render: render::Render,
}

impl App {
    /// Opens the runtime over the configured projects folder. Starts the
    /// hub's frame ticker when called inside a Tokio runtime.
    pub fn new(config: &Config, metrics: Arc<Metrics>) -> std::io::Result<Arc<Self>> {
        let runtime = Runtime::new(crate::cli::resources::runtime_config(config))?;
        let _ = crate::cli::resources::spawn_upkeep(runtime.clone(), &config.limits);
        issues::attach(&runtime);
        let ticker = tokio::runtime::Handle::try_current()
            .ok()
            .map(|_| runtime.hub().spawn_ticker());
        Ok(Arc::new(Self {
            tools: Arc::new(McpTools::new(undo::Undoable::new(runtime.clone()))),
            runtime,
            sessions: Arc::default(),
            viewers: Arc::default(),
            ticker: Arc::new(Mutex::new(ticker)),
            metrics,
            render: render::Render::new(config),
        }))
    }

    pub fn runtime(&self) -> &Runtime {
        &self.runtime
    }
}

/// The server state on the real runtime.
pub fn state(config: Config) -> std::io::Result<Arc<AppState>> {
    let metrics = Arc::new(Metrics::new());
    let app = App::new(&config, metrics.clone())?;
    let state = AppState::with(
        config,
        render::tools(&app),
        app.clone(),
        app.clone(),
        metrics,
    )?;
    let _ = state.routes.set(routes(&app));
    Ok(state)
}

/// Editor HTTP routes on the runtime, behind the viewer check. Each area
/// adds one line here: `.merge(<name>::routes(app.clone()))`. Handlers get
/// the person from the `Viewer` extension and the runtime from the `App`.
fn routes(app: &Arc<App>) -> Router<Arc<AppState>> {
    Router::new()
        .merge(assets::routes(app.clone()))
        .merge(attribution::routes(app.clone()))
        .merge(history::routes(app.clone()))
        .merge(crate::cli::start::routes())
        .merge(render::routes(app.clone()))
}
