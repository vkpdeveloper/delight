//! The Delight runtime: one executable that serves the editor, an MCP endpoint
//! for coding agents and a live channel for the editor.
//!
//! - `/` serves the compiled editor, embedded at build time ([`editor`]).
//! - `/mcp` is the authenticated MCP endpoint over Streamable HTTP ([`mcp`]).
//! - `/ws` carries live patches and presence to the editor ([`live`]).
//! - `/api` holds the editor's HTTP API ([`api`]).
//!
//! Project contents live behind the [`engine::Engine`] trait. Each open project
//! has one worker and a short serialized queue ([`projects`]).

pub mod access;
pub mod agents;
pub mod api;
pub mod config;
pub mod editor;
pub mod engine;
pub mod error;
pub mod live;
pub mod mcp;
pub mod metrics;
pub mod projects;
pub mod util;

use axum::{
    Router,
    extract::DefaultBodyLimit,
    middleware,
    routing::{delete, get, post},
};
use std::{future::Future, sync::Arc, time::Duration};

const PRESENCE_SWEEP: Duration = Duration::from_secs(5);
const REAP_EVERY: Duration = Duration::from_secs(15);

pub struct AppState {
    pub config: Arc<config::Config>,
    pub access: Arc<access::Access>,
    pub agents: Arc<agents::AgentStore>,
    pub projects: Arc<projects::Registry>,
    pub mcp: Arc<mcp::Sessions>,
    pub live: Arc<live::Hub>,
    pub metrics: Arc<metrics::Metrics>,
}

impl AppState {
    /// Builds the server state. `config.addr` should be the address actually bound.
    pub fn new(
        config: config::Config,
        engine: Arc<dyn engine::Engine>,
    ) -> std::io::Result<Arc<Self>> {
        std::fs::create_dir_all(&config.projects_dir)?;
        let config = Arc::new(config);
        let limits = config.limits.clone();
        let metrics = Arc::new(metrics::Metrics::new());
        Ok(Arc::new(Self {
            access: Arc::new(access::Access::new(config.clone())),
            agents: Arc::new(agents::AgentStore::new(config.agents_path())),
            projects: Arc::new(projects::Registry::new(
                engine,
                config.projects_dir.clone(),
                limits.clone(),
                metrics.clone(),
            )),
            mcp: Arc::new(mcp::Sessions::new(
                limits.max_mcp_sessions,
                limits.mcp_session_idle,
            )),
            live: Arc::new(live::Hub::new(limits.max_viewers)),
            metrics,
            config,
        }))
    }
}

pub fn router(state: Arc<AppState>) -> Router {
    let signed_in = Router::new()
        .route("/api/runtime", get(api::runtime))
        .route(
            "/api/projects",
            get(api::list_projects).post(api::create_project),
        )
        .route("/api/agents", get(api::list_agents).post(api::pair_agent))
        .route("/api/agents/{id}", delete(api::revoke_agent))
        .route("/api/metrics", get(api::metrics))
        .route("/ws", get(live::upgrade))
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
        .fallback(editor::serve)
        .layer(DefaultBodyLimit::max(state.config.limits.max_request_bytes))
        .layer(middleware::from_fn_with_state(state.clone(), access::guard))
        .with_state(state)
}

/// Closes idle projects and expired sessions, and clears stale presence.
async fn housekeeping(state: Arc<AppState>) {
    let mut tick = tokio::time::interval(PRESENCE_SWEEP);
    tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    let mut last_reap = tokio::time::Instant::now();
    loop {
        tick.tick().await;
        for handle in state.projects.open_handles() {
            handle.sweep_presence();
        }
        if last_reap.elapsed() >= REAP_EVERY {
            last_reap = tokio::time::Instant::now();
            state.mcp.sweep();
            let closed = state.projects.reap();
            if closed > 0 {
                tracing::debug!(closed, "closed idle projects");
            }
        }
    }
}

/// Serves until `shutdown` resolves, then closes every project.
pub async fn serve(
    listener: tokio::net::TcpListener,
    state: Arc<AppState>,
    shutdown: impl Future<Output = ()> + Send + 'static,
) -> std::io::Result<()> {
    let housekeeping = tokio::spawn(housekeeping(state.clone()));
    let live = state.live.clone();
    let result = axum::serve(listener, router(state.clone()))
        .with_graceful_shutdown(async move {
            shutdown.await;
            live.shutdown();
        })
        .await;
    housekeeping.abort();
    state.projects.shutdown().await;
    result
}
