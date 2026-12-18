//! The editor's HTTP API under `/api`.

use crate::{
    AppState,
    access::Viewer,
    agents::connect_examples,
    error::{Error, ErrorCode, Result},
    metrics::resident_bytes,
};
use axum::{
    Extension, Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use delight_auth::Permissions;
use serde::Deserialize;
use serde_json::{Value, json};
use std::sync::Arc;

/// Whether the person is signed in. Public, so the editor can show a sign-in prompt.
pub async fn session(State(state): State<Arc<AppState>>, headers: HeaderMap) -> Json<Value> {
    let viewer = state.access.viewer(&headers);
    Json(json!({
        "signedIn": viewer.is_some(),
        "viewer": viewer,
        "signinRequired": state.access.signin_required(),
        "remote": state.config.remote,
    }))
}

/// Addresses, backend and limits. Holds no secrets.
pub async fn runtime(State(state): State<Arc<AppState>>) -> Json<Value> {
    let config = &state.config;
    let limits = &config.limits;
    Json(json!({
        "version": env!("CARGO_PKG_VERSION"),
        "editorUrl": config.editor_url(),
        "mcpUrl": config.mcp_url(),
        "projectsDir": config.projects_dir.display().to_string(),
        "remote": config.remote,
        "publicUrl": config.public_url,
        "backend": { "name": state.lifecycle.name(), "durable": state.lifecycle.durable() },
        "protocols": { "mcp": crate::mcp::PROTOCOL_VERSIONS, "live": crate::live::PROTOCOL_VERSION },
        "connect": connect_examples(&config.mcp_url()),
        "agents": { "paired": state.agents.active_count(), "connected": state.mcp.summary() },
        "limits": {
            "maxOpenProjects": limits.max_open_projects,
            "idleTimeoutSecs": limits.idle_timeout.as_secs(),
            "cacheBudgetBytes": limits.cache_budget_bytes,
            "maxRequestBytes": limits.max_request_bytes,
            "maxResultBytes": limits.max_result_bytes,
        },
    }))
}

pub async fn list_agents(State(state): State<Arc<AppState>>) -> Result<Json<Value>> {
    let store = state.agents.clone();
    let agents = tokio::task::spawn_blocking(move || store.list())
        .await
        .map_err(|_| Error::internal("Listing agents failed."))?;
    let agents: Vec<Value> = agents.iter().map(|a| a.summary()).collect();
    Ok(Json(
        json!({ "agents": agents, "connected": state.mcp.summary() }),
    ))
}

#[derive(Deserialize)]
pub struct NewAgent {
    name: String,
    #[serde(default)]
    projects: Vec<String>,
    /// What the token may do. Every permission when left out.
    #[serde(default)]
    permissions: Permissions,
}

/// Pairing and revoking agents hand out or take away access, so only someone
/// whose own sign-in holds every permission may do it.
fn manages_agents(viewer: &Viewer) -> Result<()> {
    if viewer.permissions.is_all() {
        return Ok(());
    }
    Err(Error::new(
        ErrorCode::PermissionDenied,
        "Your sign-in can't pair or revoke agents: that needs a sign-in with every permission.",
    )
    .next("Ask the person who runs Delight to pair the agent, or for a sign-in link with every permission."))
}

/// Pairs an agent from the editor. The token is in this response only.
pub async fn pair_agent(
    State(state): State<Arc<AppState>>,
    Extension(viewer): Extension<Viewer>,
    Json(body): Json<NewAgent>,
) -> Result<Response> {
    manages_agents(&viewer)?;
    let store = state.agents.clone();
    let paired = tokio::task::spawn_blocking(move || {
        store.pair_with(&body.name, body.projects, body.permissions)
    })
    .await
    .map_err(|_| Error::internal("Pairing failed."))??;
    tracing::info!(agent = %paired.agent.name, by = %viewer.name, "paired an agent");
    Ok((
        StatusCode::CREATED,
        Json(json!({
            "agent": paired.agent.summary(),
            "token": paired.token,
            "mcpUrl": state.config.mcp_url(),
            "connect": connect_examples(&state.config.mcp_url()),
            "note": "Copy the token now. Delight keeps only a hash of it.",
        })),
    )
        .into_response())
}

pub async fn revoke_agent(
    State(state): State<Arc<AppState>>,
    Extension(viewer): Extension<Viewer>,
    Path(id): Path<String>,
) -> Result<Json<Value>> {
    manages_agents(&viewer)?;
    let store = state.agents.clone();
    let agent = tokio::task::spawn_blocking(move || store.revoke(&id))
        .await
        .map_err(|_| Error::internal("Revoking failed."))??;
    Ok(Json(json!({ "agent": agent.summary() })))
}

/// Latency percentiles, memory and counts.
pub async fn metrics(State(state): State<Arc<AppState>>) -> Json<Value> {
    Json(json!({
        "uptimeSecs": state.metrics.uptime().as_secs(),
        "latency": state.metrics.snapshot(),
        "residentBytes": resident_bytes(),
        "viewers": state.sockets.count(),
        "mcpSessions": state.mcp.count(),
        "backend": state.lifecycle.stats(),
    }))
}
