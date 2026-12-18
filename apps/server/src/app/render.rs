//! Rendered checks (W2-04): the render queue behind `inspect` and the
//! visual check after a write, plus the routes an open editor uses to take
//! render work and the routes that serve screenshots and render records.
//!
//! The queue lives in `delight_render`. It draws in a connected viewer's
//! trusted preview first, then in headless Chromium when `DELIGHT_CHROMIUM`
//! names one, and otherwise reports `render_unavailable`, never a pass.

use super::App;
use crate::{
    AppState,
    boundary::{BoxFuture, ToolCall, ToolHandler},
    config::Config,
    error::Error,
};
use axum::{
    Extension, Json, Router,
    extract::{Path, Query},
    http::{StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use delight_mcp::Backend;
use delight_protocol::{
    ArtboardId, CheckStatus, ErrorCode, ProjectId, ProtocolError, WriteResult,
    mcp::{InspectCheck, InspectInput, InspectOutput},
};
use delight_render::{
    PageAnswer, Priority, RENDER_UNAVAILABLE, RenderConfig, RenderJob, RenderService,
};
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::BTreeSet,
    net::{IpAddr, Ipv4Addr, SocketAddr},
    sync::Arc,
    time::Duration,
};

/// How long a viewer's request for work waits before an empty answer.
const VIEWER_WAIT: Duration = Duration::from_secs(25);

/// The checks the visual check after a write runs. Screenshots wait for
/// someone to ask.
const WRITE_CHECKS: [InspectCheck; 4] = [
    InspectCheck::Layout,
    InspectCheck::Overflow,
    InspectCheck::Contrast,
    InspectCheck::Accessibility,
];

/// The render queue, one per server.
#[derive(Clone, Debug)]
pub struct Render {
    service: RenderService,
}

impl Render {
    /// Headless Chromium opens the editor's `/render` page on loopback;
    /// screenshot links use the address people and agents use.
    pub fn new(config: &Config) -> Self {
        let addr = if config.addr.ip().is_unspecified() {
            SocketAddr::new(IpAddr::V4(Ipv4Addr::LOCALHOST), config.addr.port())
        } else {
            config.addr
        };
        let mut render =
            RenderConfig::new(format!("http://{addr}")).with_env(|name| std::env::var(name).ok());
        render.public_base = config.base_url();
        Self {
            service: RenderService::new(render),
        }
    }

    /// Stops the headless browser, if it runs.
    pub async fn shutdown(&self) {
        self.service.shutdown().await;
    }
}

/// The tool handler with rendered checks: `inspect` draws through the
/// queue, and a write queues its visual check.
pub fn tools(app: &Arc<App>) -> Arc<dyn ToolHandler> {
    Arc::new(Rendered(app.clone()))
}

struct Rendered(Arc<App>);

impl ToolHandler for Rendered {
    fn call(&self, call: ToolCall) -> BoxFuture<Result<Value, ProtocolError>> {
        let app = self.0.clone();
        Box::pin(async move {
            let name = call.name.clone();
            let arguments = call.arguments.clone();
            let output = app.call(call).await?;
            match name.as_str() {
                "inspect" => inspect(&app, arguments, output).await,
                "write" => Ok(after_write(&app, output).await),
                _ => Ok(output),
            }
        })
    }

    fn session_closed(&self, session_id: &delight_protocol::AgentSessionId) {
        self.0.session_closed(session_id);
    }
}

fn internal(message: impl Into<String>) -> ProtocolError {
    ProtocolError::new(ErrorCode::Internal, message)
}

/// What one render needs from the runtime, read off the async workers.
async fn job_base(
    app: &Arc<App>,
    project: ProjectId,
    artboard: ArtboardId,
) -> Result<RenderJob, ProtocolError> {
    let runtime = app.runtime.clone();
    tokio::task::spawn_blocking(move || -> Result<RenderJob, ProtocolError> {
        let board = runtime.artboard(&project, &artboard)?;
        let nodes = runtime.nodes(&project, &artboard)?;
        let library = runtime.library(&project)?;
        let policy = runtime.policy(&project).ok();
        Ok(RenderJob {
            project_id: project,
            width: board.width,
            artboard: board,
            nodes,
            library,
            policy,
            modes: Default::default(),
            state: None,
            node_id: None,
            checks: Vec::new(),
        })
    })
    .await
    .map_err(|err| internal(format!("Reading the artboard stopped unexpectedly: {err}.")))?
}

/// Draws every combination the runtime's `inspect` filled in and checked,
/// in the same order.
async fn inspect(app: &Arc<App>, arguments: Value, output: Value) -> Result<Value, ProtocolError> {
    let input: InspectInput = serde_json::from_value(arguments)
        .map_err(|err| internal(format!("The inspect input didn't read back: {err}.")))?;
    let mut inspected: InspectOutput = serde_json::from_value(output)
        .map_err(|err| internal(format!("The inspect output didn't read back: {err}.")))?;
    let base = job_base(app, input.project_id.clone(), inspected.artboard_id.clone()).await?;
    inspected.revision = base.artboard.revision;
    let service = app.render.service.clone();
    let mut runs = tokio::task::JoinSet::new();
    for (index, render) in inspected.renders.iter().enumerate() {
        let job = RenderJob {
            width: render.width,
            modes: render.modes.clone(),
            state: render.state.clone(),
            node_id: input.node_id.clone(),
            checks: input.checks.clone(),
            ..base.clone()
        };
        let service = service.clone();
        runs.spawn(async move { (index, service.render(job, Priority::Foreground).await) });
    }
    while let Some(done) = runs.join_next().await {
        let (index, outcome) =
            done.map_err(|err| internal(format!("A render stopped unexpectedly: {err}.")))?;
        let render = &mut inspected.renders[index];
        *render = outcome.to_render_result(render.modes.clone());
    }
    serde_json::to_value(&inspected)
        .map_err(|err| internal(format!("The inspect output didn't serialize: {err}.")))
}

/// Queues the visual check for every artboard a committed write changed
/// and marks it pending. With nothing to render on, the runtime's
/// `render_unavailable` stands.
async fn after_write(app: &Arc<App>, output: Value) -> Value {
    let Ok(mut result) = serde_json::from_value::<WriteResult>(output.clone()) else {
        return output;
    };
    let service = &app.render.service;
    if result.dry_run.is_some()
        || result.replayed
        || result.artboards.is_empty()
        || !service.can_render(&result.project_id)
    {
        if let CheckStatus::Unavailable(not_run) = &mut result.checks.visual
            && not_run.reason.starts_with(RENDER_UNAVAILABLE)
        {
            not_run.reason = RENDER_UNAVAILABLE.into();
        }
        return serde_json::to_value(&result).unwrap_or(output);
    }
    let mut queued = false;
    for artboard in result.artboards.keys() {
        match job_base(app, result.project_id.clone(), artboard.clone()).await {
            Ok(base) => {
                service.render_in_background(RenderJob {
                    checks: WRITE_CHECKS.to_vec(),
                    ..base
                });
                queued = true;
            }
            Err(error) => tracing::warn!(%artboard, ?error, "couldn't queue a visual check"),
        }
    }
    if queued {
        result.checks.visual = CheckStatus::Pending;
    }
    serde_json::to_value(&result).unwrap_or(output)
}

/// The render routes, behind the viewer check.
pub fn routes(app: Arc<App>) -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/render/viewer/next", get(viewer_next))
        .route("/api/render/viewer/result/{job}", post(viewer_result))
        .route("/api/render/viewer/leave", post(viewer_leave))
        .route("/api/render/screenshots/{file}", get(screenshot))
        .route("/api/render/records", get(records))
        .route("/api/render/status", get(status))
        .layer(Extension(app))
}

#[derive(Deserialize)]
struct NextQuery {
    worker: String,
    project: String,
}

/// An open editor asks for render work on its project, waiting a while.
async fn viewer_next(
    Extension(app): Extension<Arc<App>>,
    Query(query): Query<NextQuery>,
) -> Response {
    let projects = BTreeSet::from([ProjectId(query.project)]);
    match app
        .render
        .service
        .next_viewer_job(&query.worker, projects, VIEWER_WAIT)
        .await
    {
        Some(payload) => Json(payload).into_response(),
        None => StatusCode::NO_CONTENT.into_response(),
    }
}

/// The editor's answer to one render.
async fn viewer_result(
    Extension(app): Extension<Arc<App>>,
    Path(job): Path<String>,
    Json(answer): Json<PageAnswer>,
) -> StatusCode {
    if app.render.service.complete_viewer_job(&job, answer) {
        StatusCode::NO_CONTENT
    } else {
        StatusCode::GONE
    }
}

#[derive(Deserialize)]
struct WorkerQuery {
    worker: String,
}

/// The editor stops taking render work, such as when its tab hides.
async fn viewer_leave(
    Extension(app): Extension<Arc<App>>,
    Query(query): Query<WorkerQuery>,
) -> StatusCode {
    app.render.service.viewer_left(&query.worker);
    StatusCode::NO_CONTENT
}

async fn screenshot(
    Extension(app): Extension<Arc<App>>,
    Path(file): Path<String>,
) -> Result<Response, Error> {
    let png = file
        .strip_suffix(".png")
        .and_then(|id| app.render.service.screenshot(id))
        .ok_or_else(|| {
            Error::new(
                ErrorCode::NotFound,
                "That screenshot is gone; run inspect again for a new one.",
            )
        })?;
    Ok((
        [
            (header::CONTENT_TYPE, "image/png"),
            (header::CACHE_CONTROL, "private, max-age=3600"),
        ],
        Vec::clone(&png),
    )
        .into_response())
}

#[derive(Deserialize)]
struct RecordsQuery {
    project: String,
    artboard: Option<String>,
}

/// The conditions recent renders were drawn under, for review.
async fn records(
    Extension(app): Extension<Arc<App>>,
    Query(query): Query<RecordsQuery>,
) -> Response {
    let project = ProjectId(query.project);
    let artboard = query.artboard.map(ArtboardId);
    Json(app.render.service.records(&project, artboard.as_ref())).into_response()
}

async fn status(Extension(app): Extension<Arc<App>>) -> Response {
    Json(app.render.service.status()).into_response()
}
