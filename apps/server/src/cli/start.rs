//! The start screen's API under `/api/start`.
//!
//! The start screen lists the person's recent files and every project file in
//! the projects folder, and lets them create, open, rename, duplicate, export
//! a copy of and close a project. Opening, creating, renaming, exporting and
//! closing go through the same `project` tool agents use, so the runtime stays
//! the one place that opens files; this module adds what the start screen
//! needs around it:
//!
//! - each file's status, read without touching the file ([`super::probe`]),
//!   so a file from a newer version shows its compatibility message and is
//!   refused before anything writes to it;
//! - recent files per person ([`super::recents`]), with Locate for a file
//!   that moved;
//! - duplicating a project into a new file ([`super::duplicate`]);
//! - downloading an exported copy;
//! - each project's cover artboard and its images, read without opening the
//!   project ([`super::cover`]), so the projects home can draw a preview.
//!
//! Every route needs a signed-in person, and checks what their sign-in may
//! do the way the `project` tool checks an agent: creating, renaming and
//! duplicating need `write`, exporting a copy needs `export`, and the rest
//! need `read`. Closing needs `write` too, because it stops the project for
//! everyone using it, not just for the person who pressed Close.

use super::{
    cover, duplicate,
    probe::{self, FileInfo, FileStatus},
    recents::{Recent, Recents},
};
use crate::{
    AppState,
    access::Viewer,
    boundary::ToolCall,
    error::{Error, ErrorCode, Result},
};
use axum::{
    Extension, Json, Router,
    body::Body,
    extract::{Path, State},
    http::{HeaderMap, HeaderValue, StatusCode, header},
    response::{IntoResponse, Response},
    routing::{get, post},
};
use delight_auth::{Holder, Permission};
use delight_protocol::{
    AgentSessionId, ClientInfo, ProjectId,
    mcp::{ProjectOutput, ProjectSummary},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::sync::Arc;

/// The longest project name, in characters, as the project tool allows.
const MAX_NAME_CHARS: usize = 120;

/// The MCP session the start screen's project calls run in.
const START_SESSION: &str = "ses_startscreen";

/// The start screen's routes. Merged into the signed-in part of the router.
pub fn routes() -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/start", get(overview))
        .route("/api/start/projects", post(create))
        .route("/api/start/open", post(open))
        .route("/api/start/rename", post(rename))
        .route("/api/start/duplicate", post(duplicate_project))
        .route("/api/start/export", post(export_copy))
        .route("/api/start/exports/{file}", get(download))
        .route("/api/start/close", post(close))
        .route("/api/start/locate", post(locate))
        .route("/api/start/forget", post(forget))
        .route("/api/start/cover/{file}", get(cover_data))
        .route("/api/start/content/{file}/{sha256}", get(content))
}

fn recents(state: &AppState) -> Recents {
    Recents::new(state.config.data_dir.join("recent-projects.json"))
}

async fn blocking<T: Send + 'static>(job: impl FnOnce() -> T + Send + 'static) -> Result<T> {
    tokio::task::spawn_blocking(job)
        .await
        .map_err(|err| Error::internal(format!("The request stopped unexpectedly: {err}.")))
}

/// Runs the `project` tool for the person at the start screen.
async fn project_tool(state: &AppState, arguments: Value) -> Result<ProjectSummary> {
    delight_auth::input::check_tool_input("project", &arguments).map_err(Error)?;
    let call = ToolCall {
        session_id: AgentSessionId(START_SESSION.into()),
        client: ClientInfo {
            name: "delight-start".into(),
            version: env!("CARGO_PKG_VERSION").into(),
        },
        allowed_files: Vec::new(),
        name: "project".into(),
        arguments,
    };
    let value = state.tools.call(call).await.map_err(Error)?;
    let output: ProjectOutput = serde_json::from_value(value)
        .map_err(|err| Error::internal(format!("The project tool answered oddly: {err}.")))?;
    output
        .projects
        .into_iter()
        .next()
        .ok_or_else(|| Error::internal("The project tool returned no project."))
}

/// Refuses unless the person's sign-in holds `needed`. A local viewer holds
/// every permission; a sign-in link may hold fewer.
fn allow(viewer: &Viewer, needed: Permission, what: &str) -> Result<()> {
    delight_auth::check(viewer.permissions, needed, what, Holder::Person).map_err(Error)
}

/// Remembers a project the person opened. A failure here never fails the
/// request: the project is open either way.
async fn remember(state: &AppState, viewer: &Viewer, project: &ProjectSummary) {
    let recents = recents(state);
    let viewer = viewer.id.clone();
    let file = project.file_name.clone();
    let id = project.project.id.clone();
    let name = project.project.name.clone();
    match blocking(move || recents.touch(&viewer, &file, &id, &name)).await {
        Ok(Ok(())) => {}
        Ok(Err(err)) => tracing::warn!(%err, "couldn't save the recent files list"),
        Err(err) => tracing::warn!(%err, "couldn't save the recent files list"),
    }
}

/// Refuses a file this build must not open, before anything writes to it.
fn check_openable(info: &FileInfo) -> Result<()> {
    let message = || info.message.clone().unwrap_or_default();
    match info.status {
        FileStatus::Ready | FileStatus::Unreadable => Ok(()),
        FileStatus::NewerFormat => Err(Error::new(ErrorCode::NewerFormat, message())
            .next("Open it with a newer version of Delight. The file was not changed.")),
        FileStatus::Missing => Err(Error::new(
            ErrorCode::NotFound,
            format!("`{}` is not in the projects folder.", info.file_name),
        )
        .next("Locate the file, or move it back into the projects folder.")),
        FileStatus::Unsupported => Err(Error::new(ErrorCode::UnsupportedFormat, message())),
    }
}

/// Checks a file name sent by the start screen. The name is used exactly as
/// sent, never trimmed, so it names the same file the folder scan listed.
fn file_name_arg(name: &str) -> Result<String> {
    if probe::is_project_file(name) {
        Ok(name.to_owned())
    } else {
        Err(Error::invalid(format!(
            "\"{}\" isn't a project file name. Use a plain name ending in .{}.",
            name.chars().take(80).collect::<String>(),
            probe::EXTENSION
        )))
    }
}

// ---- overview ----

/// A recent file and how it is now.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RecentInfo {
    #[serde(flatten)]
    pub recent: Recent,
    pub status: FileStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    pub open: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileEntry {
    #[serde(flatten)]
    pub file: FileInfo,
    pub open: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Overview {
    pub version: &'static str,
    pub projects_dir: String,
    pub editor_url: String,
    pub mcp_url: String,
    pub remote: bool,
    pub recents: Vec<RecentInfo>,
    pub files: Vec<FileEntry>,
}

/// Projects the runtime has open now, from its stats.
fn open_projects(state: &AppState) -> Vec<String> {
    state.lifecycle.stats()["openProjects"]
        .as_array()
        .map(|ids| {
            ids.iter()
                .filter_map(|id| id.as_str().map(str::to_owned))
                .collect()
        })
        .unwrap_or_default()
}

/// What the start screen shows, for one person.
pub fn overview_for(state: &AppState, viewer: &str) -> Result<Overview> {
    let dir = &state.config.projects_dir;
    let open = open_projects(state);
    let is_open =
        |id: Option<&ProjectId>| id.is_some_and(|id| open.iter().any(|o| o == id.as_str()));
    let files: Vec<FileInfo> =
        probe::scan(dir).map_err(|err| Error::io(err, "the projects folder"))?;
    let recents = recents(state)
        .list(viewer)
        .into_iter()
        .map(|recent| {
            let info = files
                .iter()
                .find(|f| f.file_name == recent.file_name)
                .cloned()
                .unwrap_or_else(|| probe::probe(dir, &recent.file_name));
            let moved = info.status == FileStatus::Ready
                && info
                    .project_id
                    .as_ref()
                    .is_some_and(|id| id != &recent.project_id);
            let (status, message) = if moved {
                (
                    FileStatus::Missing,
                    Some(
                        "This file now holds another project. Locate where this one went."
                            .to_owned(),
                    ),
                )
            } else {
                (info.status, info.message)
            };
            RecentInfo {
                open: status == FileStatus::Ready && is_open(Some(&recent.project_id)),
                recent,
                status,
                message,
            }
        })
        .collect();
    let files = files
        .into_iter()
        .map(|file| FileEntry {
            open: is_open(file.project_id.as_ref()),
            file,
        })
        .collect();
    Ok(Overview {
        version: env!("CARGO_PKG_VERSION"),
        projects_dir: dir.display().to_string(),
        editor_url: state.config.editor_url(),
        mcp_url: state.config.mcp_url(),
        remote: state.config.remote,
        recents,
        files,
    })
}

async fn overview(
    State(state): State<Arc<AppState>>,
    Extension(viewer): Extension<Viewer>,
) -> Result<Json<Overview>> {
    allow(&viewer, Permission::Read, "start overview")?;
    let out = blocking(move || overview_for(&state, &viewer.id)).await??;
    Ok(Json(out))
}

// ---- actions ----

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateBody {
    name: String,
    #[serde(default = "yes")]
    starter: bool,
}

fn yes() -> bool {
    true
}

async fn create(
    State(state): State<Arc<AppState>>,
    Extension(viewer): Extension<Viewer>,
    Json(body): Json<CreateBody>,
) -> Result<Json<Value>> {
    allow(&viewer, Permission::Write, "project create")?;
    let project = project_tool(
        &state,
        json!({"action": "create", "name": body.name, "starter": body.starter}),
    )
    .await?;
    remember(&state, &viewer, &project).await;
    Ok(Json(json!({ "project": project })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct OpenBody {
    file_name: String,
}

/// Opens a file by name, after checking this build can open it.
pub async fn open_file(state: &AppState, file_name: &str) -> Result<ProjectSummary> {
    let file_name = file_name_arg(file_name)?;
    let dir = state.config.projects_dir.clone();
    let probed = file_name.clone();
    let info = blocking(move || probe::probe(&dir, &probed)).await?;
    check_openable(&info)?;
    project_tool(state, json!({"action": "open", "fileName": file_name})).await
}

async fn open(
    State(state): State<Arc<AppState>>,
    Extension(viewer): Extension<Viewer>,
    Json(body): Json<OpenBody>,
) -> Result<Json<Value>> {
    allow(&viewer, Permission::Read, "project open")?;
    let project = open_file(&state, &body.file_name).await?;
    remember(&state, &viewer, &project).await;
    Ok(Json(json!({ "project": project })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ProjectBody {
    project_id: ProjectId,
    /// Where the project lives, to open it first if it was closed.
    #[serde(default)]
    file_name: Option<String>,
    #[serde(default)]
    name: Option<String>,
}

/// Runs a project action, opening the file first if the project was closed.
async fn on_project(
    state: &AppState,
    body: &ProjectBody,
    arguments: Value,
) -> Result<ProjectSummary> {
    match project_tool(state, arguments.clone()).await {
        Err(err) if err.code() == ErrorCode::ProjectNotOpen => {
            let Some(file) = body.file_name.as_deref() else {
                return Err(err);
            };
            open_file(state, file).await?;
            project_tool(state, arguments).await
        }
        other => other,
    }
}

async fn rename(
    State(state): State<Arc<AppState>>,
    Extension(viewer): Extension<Viewer>,
    Json(body): Json<ProjectBody>,
) -> Result<Json<Value>> {
    allow(&viewer, Permission::Write, "project rename")?;
    let name = body.name.clone().unwrap_or_default();
    let project = on_project(
        &state,
        &body,
        json!({"action": "rename", "projectId": body.project_id, "name": name}),
    )
    .await?;
    let recents = recents(&state);
    let (id, name) = (project.project.id.clone(), project.project.name.clone());
    if let Ok(Err(err)) = blocking(move || recents.renamed(&id, &name)).await {
        tracing::warn!(%err, "couldn't update the recent files list");
    }
    Ok(Json(json!({ "project": project })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct DuplicateBody {
    file_name: String,
    #[serde(default)]
    name: Option<String>,
}

async fn duplicate_project(
    State(state): State<Arc<AppState>>,
    Extension(viewer): Extension<Viewer>,
    Json(body): Json<DuplicateBody>,
) -> Result<Json<Value>> {
    allow(&viewer, Permission::Write, "project duplicate")?;
    let file_name = file_name_arg(&body.file_name)?;
    let dir = state.config.projects_dir.clone();
    let requested = body.name.clone();
    let copy = blocking(move || {
        let source = probe::probe(&dir, &file_name);
        let name = requested
            .map(|n| n.trim().to_owned())
            .filter(|n| !n.is_empty())
            .unwrap_or_else(|| {
                let base = source.name.as_deref().unwrap_or(probe::stem(&file_name));
                // Leave room for " copy" within the 120-character name limit.
                let base: String = base.trim().chars().take(MAX_NAME_CHARS - 5).collect();
                format!("{base} copy")
            });
        duplicate::duplicate(&dir, &file_name, &name)
    })
    .await??;
    let project = open_file(&state, &copy.file_name).await?;
    remember(&state, &viewer, &project).await;
    Ok(Json(json!({ "project": project })))
}

async fn export_copy(
    State(state): State<Arc<AppState>>,
    Extension(viewer): Extension<Viewer>,
    Json(body): Json<ProjectBody>,
) -> Result<Json<Value>> {
    allow(&viewer, Permission::Export, "project exportCopy")?;
    let mut arguments = json!({"action": "exportCopy", "projectId": body.project_id});
    if let Some(name) = body
        .name
        .as_deref()
        .map(str::trim)
        .filter(|n| !n.is_empty())
    {
        arguments["name"] = json!(name);
    }
    let project = on_project(&state, &body, arguments).await?;
    let file = project
        .file_name
        .rsplit('/')
        .next()
        .unwrap_or(&project.file_name)
        .to_owned();
    Ok(Json(json!({
        "project": project,
        "download": format!("/api/start/exports/{file}"),
    })))
}

/// Downloads an exported copy from the `exports` folder.
async fn download(
    State(state): State<Arc<AppState>>,
    Extension(viewer): Extension<Viewer>,
    Path(file): Path<String>,
) -> Result<Response> {
    allow(&viewer, Permission::Export, "export download")?;
    let file = file_name_arg(&file)?;
    let path = state.config.projects_dir.join("exports").join(&file);
    let handle = tokio::fs::File::open(&path)
        .await
        .map_err(|err| Error::io(err, "the exported copy"))?;
    let length = handle
        .metadata()
        .await
        .map_err(|err| Error::io(err, "the exported copy"))?
        .len();
    let body = Body::from_stream(tokio_util::io::ReaderStream::new(handle));
    let mut response = body.into_response();
    let headers = response.headers_mut();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    headers.insert(header::CONTENT_LENGTH, HeaderValue::from(length));
    if let Ok(value) = HeaderValue::from_str(&format!("attachment; filename=\"{file}\"")) {
        headers.insert(header::CONTENT_DISPOSITION, value);
    }
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    Ok(response)
}

async fn close(
    State(state): State<Arc<AppState>>,
    Extension(viewer): Extension<Viewer>,
    Json(body): Json<ProjectBody>,
) -> Result<Json<Value>> {
    // Closing stops the shared writer for everyone, so it needs Write.
    allow(&viewer, Permission::Write, "project close")?;
    let project = project_tool(
        &state,
        json!({"action": "close", "projectId": body.project_id}),
    )
    .await?;
    Ok(Json(json!({ "project": project })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct LocateBody {
    /// The recent file that went missing.
    file_name: String,
    /// The file in the projects folder that holds the project now.
    to: String,
}

/// Points a missing recent file at the file that holds the same project now.
/// Only files in the projects folder can be chosen.
pub fn locate_for(state: &AppState, viewer: &str, from: &str, to: &str) -> Result<Recent> {
    let from = file_name_arg(from)?;
    let to = file_name_arg(to)?;
    let recents = recents(state);
    let recent = recents
        .list(viewer)
        .into_iter()
        .find(|r| r.file_name == from)
        .ok_or_else(|| {
            Error::new(
                ErrorCode::NotFound,
                format!("`{from}` isn't in your recent files."),
            )
        })?;
    let info = probe::probe(&state.config.projects_dir, &to);
    check_openable(&info)?;
    if info.project_id.as_ref() != Some(&recent.project_id) {
        return Err(Error::new(
            ErrorCode::Conflict,
            format!("`{to}` holds another project, not “{}”.", recent.name),
        )
        .next("Choose the file that holds this project, or open that file on its own."));
    }
    recents
        .relocate(viewer, &recent.project_id, &from, &to)
        .map_err(|err| Error::io(err, "the recent files list"))?
        .ok_or_else(|| {
            Error::new(
                ErrorCode::NotFound,
                format!("`{from}` isn't in your recent files."),
            )
        })
}

async fn locate(
    State(state): State<Arc<AppState>>,
    Extension(viewer): Extension<Viewer>,
    Json(body): Json<LocateBody>,
) -> Result<Json<Value>> {
    allow(&viewer, Permission::Read, "recent locate")?;
    let recent =
        blocking(move || locate_for(&state, &viewer.id, &body.file_name, &body.to)).await??;
    Ok(Json(json!({ "recent": recent })))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ForgetBody {
    file_name: String,
}

async fn forget(
    State(state): State<Arc<AppState>>,
    Extension(viewer): Extension<Viewer>,
    Json(body): Json<ForgetBody>,
) -> Result<Json<Value>> {
    allow(&viewer, Permission::Read, "recent forget")?;
    let recents = recents(&state);
    let removed = blocking(move || recents.forget(&viewer.id, &body.file_name))
        .await?
        .map_err(|err| Error::io(err, "the recent files list"))?;
    Ok(Json(json!({ "removed": removed })))
}

// ---- previews ----

/// Whether a conditional request already holds this entity tag.
fn holds(headers: &HeaderMap, etag: &str) -> bool {
    headers
        .get(header::IF_NONE_MATCH)
        .and_then(|value| value.to_str().ok())
        .is_some_and(|value| value.split(',').any(|tag| tag.trim() == etag))
}

/// A project's cover artboard, its nodes and the library, for the preview on
/// the projects home. Answers `304 Not Modified` while the project's revision
/// is the one the editor already holds, so an unchanged project is never
/// read twice.
async fn cover_data(
    State(state): State<Arc<AppState>>,
    Extension(viewer): Extension<Viewer>,
    headers: HeaderMap,
    Path(file): Path<String>,
) -> Result<Response> {
    allow(&viewer, Permission::Read, "project cover")?;
    let file = file_name_arg(&file)?;
    let dir = state.config.projects_dir.clone();
    let revision = {
        let (dir, file) = (dir.clone(), file.clone());
        blocking(move || cover::revision_of(&dir, &file)).await??
    };
    let etag = format!("\"{revision}\"");
    let mut response = if holds(&headers, &etag) {
        StatusCode::NOT_MODIFIED.into_response()
    } else {
        let data = blocking(move || cover::cover_for(&dir, &file)).await??;
        // The revision may have moved between the two reads; tag what was
        // actually read.
        let read = format!("\"{}\"", data.revision);
        let mut response = Json(data).into_response();
        if let Ok(value) = HeaderValue::from_str(&read) {
            response.headers_mut().insert(header::ETAG, value);
        }
        response
    };
    let headers = response.headers_mut();
    if !headers.contains_key(header::ETAG)
        && let Ok(value) = HeaderValue::from_str(&etag)
    {
        headers.insert(header::ETAG, value);
    }
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, no-cache"),
    );
    Ok(response)
}

/// The bytes of an image or font on a project, by content hash. Content is
/// addressed by its hash, so it never changes and is cached for good.
async fn content(
    State(state): State<Arc<AppState>>,
    Extension(viewer): Extension<Viewer>,
    Path((file, sha256)): Path<(String, String)>,
) -> Result<Response> {
    allow(&viewer, Permission::Read, "project content")?;
    let file = file_name_arg(&file)?;
    let dir = state.config.projects_dir.clone();
    let found = blocking(move || cover::content_for(&dir, &file, &sha256)).await??;
    let mut response = found.bytes.into_response();
    let headers = response.headers_mut();
    if let Ok(mime) = HeaderValue::from_str(&found.mime) {
        headers.insert(header::CONTENT_TYPE, mime);
    }
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=31536000, immutable"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    // An image opened on its own, such as an SVG, never runs script or loads
    // anything from this origin.
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'; style-src 'unsafe-inline'; sandbox"),
    );
    Ok(response)
}

#[cfg(test)]
mod permission_tests {
    use super::*;
    use delight_auth::Permissions;

    fn viewer(permissions: Permissions) -> Viewer {
        Viewer {
            id: "usr_test".into(),
            name: "Test".into(),
            color: "#000000".into(),
            signed_in: true,
            permissions,
            session: None,
        }
    }

    #[test]
    fn read_only_sign_in_can_look_but_not_change() {
        let reader = viewer(Permissions::read_only());
        assert!(allow(&reader, Permission::Read, "project open").is_ok());
        let denied = allow(&reader, Permission::Write, "project rename").unwrap_err();
        assert_eq!(denied.code(), ErrorCode::PermissionDenied);
        assert!(allow(&reader, Permission::Export, "project exportCopy").is_err());
        let everyone = viewer(Permissions::all());
        assert!(allow(&everyone, Permission::Write, "project rename").is_ok());
        assert!(allow(&everyone, Permission::Export, "project exportCopy").is_ok());
    }
}
