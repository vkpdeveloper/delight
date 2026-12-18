//! The Delight runtime: one executable that serves the editor, an MCP endpoint
//! for coding agents and a live channel for the editor.
//!
//! - `/` serves the compiled editor, embedded at build time ([`editor`]).
//! - `/mcp` is the authenticated MCP endpoint over Streamable HTTP ([`mcp`]).
//! - `/ws` carries live patches and presence to the editor ([`live`]).
//! - `/api` holds the editor's HTTP API ([`api`]).
//!
//! The runtime speaks the shared contracts in `delight-protocol` and hands
//! the work to three traits in [`boundary`]: a [`boundary::ToolHandler`] for
//! MCP tool calls, a [`boundary::SyncHub`] for live messages and a
//! [`boundary::Lifecycle`] for housekeeping. Until the real crates are wired
//! in, [`standin::Standin`] implements all three in memory.

pub mod access;
pub mod actors;
pub mod agents;
pub mod api;
pub mod app;
pub mod boundary;
pub mod cli;
pub mod config;
pub mod editor;
pub mod error;
pub mod files;
pub mod live;
pub mod mcp;
pub mod metrics;
pub mod standin;
pub mod util;

use axum::{
    Router,
    extract::DefaultBodyLimit,
    middleware,
    routing::{delete, get, post},
};
use std::{future::Future, sync::Arc, time::Duration};

const TICK_EVERY: Duration = Duration::from_secs(5);
const SWEEP_EVERY: Duration = Duration::from_secs(15);

pub struct AppState {
    pub config: Arc<config::Config>,
    pub access: Arc<access::Access>,
    pub agents: Arc<agents::AgentStore>,
    pub mcp: Arc<mcp::Sessions>,
    pub sockets: Arc<live::Sockets>,
    pub tools: Arc<dyn boundary::ToolHandler>,
    pub hub: Arc<dyn boundary::SyncHub>,
    pub lifecycle: Arc<dyn boundary::Lifecycle>,
    pub metrics: Arc<metrics::Metrics>,
    /// Editor routes that reach the backend, set once by the backend
    /// (see [`app::state`]). They sit behind the viewer check.
    pub routes: std::sync::OnceLock<Router<Arc<AppState>>>,
}

impl AppState {
    /// Builds the server state on the in-memory stand-in.
    /// `config.addr` should be the address actually bound.
    pub fn new(config: config::Config) -> std::io::Result<Arc<Self>> {
        let metrics = Arc::new(metrics::Metrics::new());
        let standin = standin::Standin::new(&config, metrics.clone());
        Self::with(config, standin.clone(), standin.clone(), standin, metrics)
    }

    /// Builds the server state on the given boundaries.
    pub fn with(
        config: config::Config,
        tools: Arc<dyn boundary::ToolHandler>,
        hub: Arc<dyn boundary::SyncHub>,
        lifecycle: Arc<dyn boundary::Lifecycle>,
        metrics: Arc<metrics::Metrics>,
    ) -> std::io::Result<Arc<Self>> {
        std::fs::create_dir_all(&config.projects_dir)?;
        let config = Arc::new(config);
        let limits = config.limits.clone();
        Ok(Arc::new(Self {
            access: Arc::new(access::Access::new(config.clone())),
            agents: Arc::new(agents::AgentStore::new(config.agents_path())),
            mcp: Arc::new(mcp::Sessions::new(
                limits.max_mcp_sessions,
                limits.mcp_session_idle,
            )),
            sockets: Arc::new(live::Sockets::new(limits.max_viewers)),
            tools,
            hub,
            lifecycle,
            metrics,
            config,
            routes: std::sync::OnceLock::new(),
        }))
    }
}

pub fn router(state: Arc<AppState>) -> Router {
    let signed_in = Router::new()
        .route("/api/runtime", get(api::runtime))
        .route("/api/agents", get(api::list_agents).post(api::pair_agent))
        .route("/api/agents/{id}", delete(api::revoke_agent))
        .route("/api/metrics", get(api::metrics))
        .route("/ws", get(live::upgrade));
    let signed_in = match state.routes.get() {
        Some(extra) => signed_in.merge(extra.clone()),
        None => signed_in,
    }
    .route_layer(middleware::from_fn_with_state(
        state.clone(),
        access::require_viewer,
    ));

    Router::new()
        .route("/health", get(|| async { "ok" }))
        .route("/api/session", get(api::session))
        .route("/mcp", post(mcp::post).get(mcp::get).delete(mcp::delete))
        .route("/auth/signin", get(access::signin_page))
        .route("/auth/redeem", post(access::redeem))
        .route("/auth/signout", post(access::signout))
        .merge(signed_in)
        .fallback(access::editor)
        .layer(DefaultBodyLimit::max(state.config.limits.max_request_bytes))
        .layer(middleware::from_fn_with_state(state.clone(), access::guard))
        .with_state(state)
}

/// Ticks the backend and ends MCP sessions that went quiet.
async fn housekeeping(state: Arc<AppState>) {
    let mut tick = tokio::time::interval(TICK_EVERY);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut last_sweep = tokio::time::Instant::now();
    loop {
        tick.tick().await;
        state.lifecycle.tick();
        if last_sweep.elapsed() >= SWEEP_EVERY {
            last_sweep = tokio::time::Instant::now();
            for session in state.mcp.sweep() {
                state.tools.session_closed(&session);
            }
        }
    }
}

/// Serves until `shutdown` resolves, then lets the backend save and stop.
pub async fn serve(
    listener: tokio::net::TcpListener,
    state: Arc<AppState>,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> std::io::Result<()> {
    let housekeeping = tokio::spawn(housekeeping(state.clone()));
    let sockets = state.sockets.clone();
    let result = axum::serve(listener, router(state.clone()))
        .with_graceful_shutdown(async move {
            shutdown.await;
            sockets.shutdown();
        })
        .await;
    housekeeping.abort();
    state.lifecycle.shutdown().await;
    result
}
