//! Version history for the editor (W2-05): save, list, compare, plan and
//! perform a restore, recover one artboard, delete a checkpoint, and read a
//! checkpoint's content for the read-only historical view.
//!
//! - `POST /api/checkpoint` takes the same [`CheckpointInput`] an agent sends
//!   to the MCP `checkpoint` tool and answers the same [`CheckpointOutput`],
//!   acting as the signed-in person, so people and agents save, compare and
//!   restore through one set of rules. A restore still needs the
//!   `expectedGeneration` from `planRestore`, and a stale one fails with
//!   `stale_generation`.
//! - `GET /api/projects/{project_id}/checkpoints/{checkpoint_id}` answers
//!   [`CheckpointContent`]: the checkpoint and its pages, artboards with
//!   their nodes, and library, exactly as saved. Checkpoints never change,
//!   so this reads them from the project file on a short-lived connection of
//!   its own and never waits behind the project's writes.

use super::App;
use crate::{
    AppState,
    access::Viewer,
    actors,
    error::{Error, Result},
};
use axum::{
    Extension, Json, Router,
    extract::Path,
    routing::{get, post},
};
use delight_mcp::{Backend, CheckpointRequest, RecoverRequest};
use delight_protocol::{
    Actor, Checkpoint, CheckpointId, CheckpointVersion, DesignLink, ErrorCode, Library, Page,
    Project, ProjectId, ProtocolError, RecoverMode, VersionRef,
    mcp::{CheckpointAction, CheckpointInput, CheckpointOutput},
    sync::ArtboardSnapshot,
};
use serde::Serialize;
use serde_json::Value;
use std::sync::Arc;

/// Everything a checkpoint recorded that the editor draws.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointContent {
    pub checkpoint: Checkpoint,
    pub project: Project,
    pub pages: Vec<Page>,
    pub artboards: Vec<ArtboardSnapshot>,
    pub library: Library,
}

/// The history routes. Mounted behind sign-in, so every handler has a [`Viewer`].
pub(super) fn routes(app: Arc<App>) -> Router<Arc<AppState>> {
    let for_checkpoint = app.clone();
    let for_content = app;
    Router::new()
        .route(
            "/api/checkpoint",
            post(
                move |Extension(viewer): Extension<Viewer>, Json(body): Json<Value>| {
                    let app = for_checkpoint.clone();
                    async move { checkpoint(app, viewer, body).await }
                },
            ),
        )
        .route(
            "/api/projects/{project_id}/checkpoints/{checkpoint_id}",
            get(move |Path((project, checkpoint)): Path<(String, String)>| {
                let app = for_content.clone();
                async move { content(app, project, checkpoint).await }
            }),
        )
}

/// The person behind a request, as the live channel names them, so their
/// checkpoints and restores carry the same actor as their edits.
fn person(viewer: &Viewer) -> Actor {
    actors::person(&viewer.id, &viewer.name, &viewer.color)
}

fn missing(field: &str, next: &str) -> ProtocolError {
    ProtocolError::new(ErrorCode::InvalidRequest, format!("`{field}` is missing."))
        .with_next_action(next)
}

fn link_to(project: &ProjectId, checkpoint: &CheckpointId) -> String {
    DesignLink {
        checkpoint_id: Some(checkpoint.clone()),
        ..DesignLink::project(project.clone())
    }
    .to_path()
}

async fn blocking<T: Send + 'static>(
    f: impl FnOnce() -> std::result::Result<T, ProtocolError> + Send + 'static,
) -> Result<T> {
    tokio::task::spawn_blocking(f)
        .await
        .map_err(|err| Error::internal(format!("The request stopped unexpectedly: {err}.")))?
        .map_err(Error::from)
}

async fn checkpoint(app: Arc<App>, viewer: Viewer, body: Value) -> Result<Json<CheckpointOutput>> {
    let input: CheckpointInput = serde_json::from_value(body).map_err(|err| {
        Error::invalid(format!("That isn't a checkpoint request: {err}."))
            .next("Send the same input the `checkpoint` tool takes.")
    })?;
    let actor = person(&viewer);
    let output = blocking(move || run(&app, &input, &actor)).await?;
    Ok(Json(output))
}

/// One checkpoint action as `actor`, by the same rules as the MCP tool.
pub(crate) fn run(
    app: &App,
    input: &CheckpointInput,
    actor: &Actor,
) -> std::result::Result<CheckpointOutput, ProtocolError> {
    let backend = app.runtime();
    let project = &input.project_id;
    let mut output = CheckpointOutput {
        checkpoints: Vec::new(),
        comparison: None,
        restore_plan: None,
        result: None,
        link: None,
        reclaimed_bytes: None,
        next_cursor: None,
    };
    let checkpoint_id = || {
        input.checkpoint_id.clone().ok_or_else(|| {
            missing(
                "checkpointId",
                "Pick a version from the list; `list` shows them.",
            )
        })
    };
    match input.action {
        CheckpointAction::List => {
            let mut checkpoints = backend.checkpoints(project)?;
            checkpoints.reverse();
            output.checkpoints = checkpoints;
        }
        CheckpointAction::Create => {
            let name = input
                .name
                .as_deref()
                .map(str::trim)
                .filter(|name| !name.is_empty())
                .ok_or_else(|| missing("name", "Name the version, such as Billing approved."))?;
            if name.chars().count() > 80 {
                return Err(ProtocolError::new(
                    ErrorCode::InvalidRequest,
                    "A version name is at most 80 characters.",
                ));
            }
            let checkpoint = backend.create_checkpoint(
                &CheckpointRequest {
                    project_id: project,
                    name,
                    note: input.note.as_deref().unwrap_or("").trim(),
                    operation_id: input.operation_id.as_ref(),
                },
                actor,
            )?;
            output.link = Some(link_to(project, &checkpoint.id));
            output.checkpoints = vec![checkpoint];
        }
        CheckpointAction::Get => {
            let id = checkpoint_id()?;
            let checkpoint = backend
                .checkpoints(project)?
                .into_iter()
                .find(|checkpoint| checkpoint.id == id)
                .ok_or_else(|| {
                    ProtocolError::new(
                        ErrorCode::NotFound,
                        format!("There is no checkpoint `{id}`."),
                    )
                })?;
            output.link = Some(link_to(project, &checkpoint.id));
            output.checkpoints = vec![checkpoint];
        }
        CheckpointAction::Compare => {
            let from = match (&input.from, &input.checkpoint_id) {
                (Some(from), _) => from.clone(),
                (None, Some(id)) => VersionRef::Checkpoint(CheckpointVersion {
                    checkpoint_id: id.clone(),
                }),
                (None, None) => {
                    return Err(missing(
                        "from",
                        "Name the version to compare from, or a `checkpointId`.",
                    ));
                }
            };
            let to = input.to.clone().unwrap_or(VersionRef::Current);
            output.comparison = Some(backend.compare(project, &from, &to)?);
        }
        CheckpointAction::PlanRestore => {
            output.restore_plan = Some(backend.plan_restore(project, &checkpoint_id()?)?);
        }
        CheckpointAction::Restore => {
            let id = checkpoint_id()?;
            let expected = input.expected_generation.ok_or_else(|| {
                missing(
                    "expectedGeneration",
                    "Plan the restore first and pass its expectedGeneration.",
                )
            })?;
            let result = backend.restore(project, &id, expected, actor)?;
            output.link = Some(result.link.clone());
            output.result = Some(result);
        }
        CheckpointAction::Recover => {
            let id = checkpoint_id()?;
            let artboard_id = input
                .artboard_id
                .as_ref()
                .ok_or_else(|| missing("artboardId", "Pick the artboard to bring back."))?;
            let page_id = input
                .page_id
                .as_ref()
                .ok_or_else(|| missing("pageId", "Pick the page to put the copy on."))?;
            let operation_id = input
                .operation_id
                .as_ref()
                .ok_or_else(|| missing("operationId", "Make a unique operation ID."))?;
            let expect = input
                .expect
                .as_ref()
                .ok_or_else(|| missing("expect", "Pass the generation and document revision."))?;
            let result = backend.recover(
                &RecoverRequest {
                    project_id: project,
                    checkpoint_id: &id,
                    artboard_id,
                    page_id,
                    mode: input.recover_mode.unwrap_or(RecoverMode::UseCurrentLibrary),
                    operation_id,
                    expect,
                },
                actor,
            )?;
            output.link = Some(result.link.clone());
            output.result = Some(result);
        }
        CheckpointAction::Delete => {
            let id = checkpoint_id()?;
            output.reclaimed_bytes = Some(backend.delete_checkpoint(project, &id, actor)?);
        }
    }
    Ok(output)
}

async fn content(app: Arc<App>, project: String, checkpoint: String) -> Result<Json<Value>> {
    let project = ProjectId::parse(&project)
        .map_err(|_| Error::invalid(format!("`{project}` is not a project ID.")))?;
    let checkpoint = CheckpointId::parse(&checkpoint)
        .map_err(|_| Error::invalid(format!("`{checkpoint}` is not a checkpoint ID.")))?;
    let content = blocking(move || read_content(&app, &project, &checkpoint)).await?;
    serde_json::to_value(content)
        .map(Json)
        .map_err(|err| Error::internal(format!("Couldn't encode the checkpoint: {err}.")))
}

/// Reads a checkpoint from the project's file. Checkpoint content is
/// immutable, so a second read-only use of the file is safe beside the
/// project's own connection.
fn read_content(
    app: &App,
    project: &ProjectId,
    checkpoint: &CheckpointId,
) -> std::result::Result<CheckpointContent, ProtocolError> {
    let runtime = app.runtime();
    let file = runtime
        .list_projects()?
        .into_iter()
        .find(|summary| summary.project.id == *project)
        .map(|summary| summary.file_name)
        .ok_or_else(|| {
            ProtocolError::new(
                ErrorCode::NotFound,
                format!("There is no project `{project}`."),
            )
        })?;
    let options = delight_store::OpenOptions {
        check_integrity: false,
        cache_kib: 2 * 1024,
        ..delight_store::OpenOptions::default()
    };
    let store = delight_store::Store::open(runtime.projects_dir().join(file), &options)?;
    let saved = store.load_checkpoint(checkpoint)?;
    Ok(CheckpointContent {
        checkpoint: saved.checkpoint,
        project: saved.project,
        pages: saved.pages,
        artboards: saved.artboards,
        library: saved.library,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn links_name_the_checkpoint() {
        let project = ProjectId("prj_atom0001".into());
        let checkpoint = CheckpointId("cp_billing01".into());
        assert_eq!(
            link_to(&project, &checkpoint),
            "/p/prj_atom0001?checkpoint=cp_billing01"
        );
    }
}
