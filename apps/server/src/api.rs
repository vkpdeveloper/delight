//! The editor's HTTP API under `/api`.

use crate::{
    AppState,
    access::Viewer,
    agents::connect_examples,
    error::{Error, Result},
    metrics::resident_bytes,
};
use axum::{
    Extension, Json,
    extract::{Path, State},
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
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

/// Addresses, engine and limits. Holds no secrets.
pub async fn runtime(State(state): State<Arc<AppState>>) -> Json<Value> {
    let config = &state.config;
    let limits = &config.limits;
    Json(json!({
        "version": env!("CARGO_PKG_VERSION"),
        "editorUrl": config.editor_url(),
        "mcpUrl": config.mcp_url(),
        "projectsDir": state.projects.dir().display().to_string(),
        "remote": config.remote,
        "publicUrl": config.public_url,
        "engine": { "name": state.projects.engine_name(), "durable": state.projects.durable() },
        "protocols": { "mcp": crate::mcp::PROTOCOL_VERSIONS, "live": crate::live::PROTOCOL },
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

pub async fn list_projects(State(state): State<Arc<AppState>>) -> Result<Json<Value>> {
    let projects = state.projects.list().await?;
    Ok(Json(json!({ "projects": projects })))
}

#[derive(Deserialize)]
pub struct NewProject {
    name: Option<String>,
    file: Option<String>,
}

pub async fn create_project(
    State(state): State<Arc<AppState>>,
    Json(body): Json<NewProject>,
) -> Result<Response> {
    let name = body.name.as_deref().unwrap_or("Untitled");
    let handle = state.projects.create(name, body.file.as_deref()).await?;
    let info = handle.info();
    let url = format!("{}/p/{}", state.config.base_url(), info.id);
    Ok((
        StatusCode::CREATED,
        Json(json!({ "project": info, "file": handle.file, "editorUrl": url })),
    )
        .into_response())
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
}

/// Pairs an agent from the editor. The token is in this response only.
pub async fn pair_agent(
    State(state): State<Arc<AppState>>,
    Extension(viewer): Extension<Viewer>,
    Json(body): Json<NewAgent>,
) -> Result<Response> {
    let store = state.agents.clone();
    let paired = tokio::task::spawn_blocking(move || store.pair(&body.name, body.projects))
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
    Path(id): Path<String>,
) -> Result<Json<Value>> {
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
        "openProjects": state.projects.open_handles().len(),
        "projectMemoryBytes": state.projects.memory_bytes(),
        "viewers": state.live.count(),
        "mcpSessions": state.mcp.count(),
    }))
}
