//! Writes the project an evaluation run starts from, as the Delight system
//! actor, so no agent appears in its history.
//!
//! ```text
//! delight-eval-seed existing <dir>   # Atom with Profile and Settings, no Billing
//! delight-eval-seed empty <dir>      # Atom.delight from the bundled starter
//! ```
//!
//! Prints one JSON line naming the project, its page and the link to give
//! the agent.

use delight_mcp::Backend;
use delight_protocol::{
    ArtboardId, Expectations, OperationId, ProjectId, ProtocolError, WriteRequest,
};
use delight_runtime::seed::{atom, seed_atom};
use delight_runtime::{Role, Runtime, RuntimeConfig, system_actor};
use serde::Deserialize;
use serde_json::{Value, json};
use std::collections::BTreeMap;
use std::path::Path;
use std::process::ExitCode;

/// The writes that turn the stock Atom seed into the evaluation's file.
const EXISTING_STEPS: &str = include_str!("../existing.json");

/// One write: its ops, and which revisions it must name.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Step {
    label: String,
    #[serde(default)]
    artboards: Vec<String>,
    #[serde(default)]
    document: bool,
    #[serde(default)]
    library: bool,
    ops: Vec<Value>,
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let (Some(path), Some(dir)) = (args.first(), args.get(1)) else {
        eprintln!("usage: delight-eval-seed existing|empty <dir>");
        return ExitCode::from(2);
    };
    let outcome = match path.as_str() {
        "existing" => existing(Path::new(dir)),
        "empty" => empty(Path::new(dir)),
        other => {
            eprintln!("Unknown path `{other}`. Use `existing` or `empty`.");
            return ExitCode::from(2);
        }
    };
    match outcome {
        Ok(summary) => {
            println!("{summary}");
            ExitCode::SUCCESS
        }
        Err(error) => {
            eprintln!(
                "Could not seed the {path} path: {}",
                serde_json::to_string(&error).unwrap_or_else(|_| format!("{error:?}"))
            );
            ExitCode::FAILURE
        }
    }
}

/// The stock Atom project, with Billing removed and Profile and Settings
/// built from the starter's Card, Input, Label, Switch, Separator, Badge and
/// Button.
fn existing(dir: &Path) -> Result<Value, ProtocolError> {
    seed_atom(dir)?;
    let runtime = Runtime::new(RuntimeConfig::new(dir)).map_err(io)?;
    let project = ProjectId(atom::PROJECT.into());
    let steps: Vec<Step> = serde_json::from_str(EXISTING_STEPS).map_err(|error| {
        ProtocolError::new(
            delight_protocol::ErrorCode::Internal,
            format!("eval/seed/existing.json is not valid: {error}"),
        )
    })?;
    for step in steps {
        apply(&runtime, &project, step)?;
    }
    let file = runtime
        .list_projects()?
        .into_iter()
        .find(|summary| summary.project.id == project)
        .map(|summary| summary.file_name)
        .unwrap_or_else(|| atom::FILE.into());
    runtime.shutdown();
    Ok(json!({
        "path": "existing",
        "projectId": atom::PROJECT,
        "fileName": file,
        "pageId": atom::PAGE_SCREENS,
        "artboardId": atom::ARTBOARD_PROFILE,
        "link": format!(
            "/p/{}?page={}&artboard={}",
            atom::PROJECT,
            atom::PAGE_SCREENS,
            atom::ARTBOARD_PROFILE
        ),
    }))
}

/// A new `Atom.delight` from the bundled starter library and tokens, with
/// its one page named Foundation, as a person would make it from the start
/// screen.
fn empty(dir: &Path) -> Result<Value, ProtocolError> {
    let runtime = Runtime::new(RuntimeConfig::new(dir)).map_err(io)?;
    let created = runtime.create_project("Atom", true, None)?;
    let project = created.project.id.clone();
    let page = runtime
        .pages(&project)?
        .into_iter()
        .next()
        .ok_or_else(|| {
            ProtocolError::new(
                delight_protocol::ErrorCode::Internal,
                "The new project has no page.",
            )
        })?;
    apply(
        &runtime,
        &project,
        Step {
            label: "Naming the page".into(),
            artboards: Vec::new(),
            document: true,
            library: false,
            ops: vec![json!({
                "op": "renamePage",
                "pageId": page.id.0,
                "name": "Foundation",
            })],
        },
    )?;
    runtime.shutdown();
    Ok(json!({
        "path": "empty",
        "projectId": project.0,
        "fileName": created.file_name,
        "pageId": page.id.0,
        "link": format!("/p/{}?page={}", project.0, page.id.0),
    }))
}

/// Commits one step as the system actor against the project's current
/// revisions.
fn apply(runtime: &Runtime, project: &ProjectId, step: Step) -> Result<(), ProtocolError> {
    let current = runtime.project(project)?;
    let mut artboards = BTreeMap::new();
    for id in &step.artboards {
        let id = ArtboardId(id.clone());
        let revision = runtime.artboard(project, &id)?.revision;
        artboards.insert(id, revision);
    }
    let ops = step
        .ops
        .into_iter()
        .map(serde_json::from_value)
        .collect::<Result<Vec<_>, _>>()
        .map_err(|error| {
            ProtocolError::new(
                delight_protocol::ErrorCode::InvalidOp,
                format!("{}: {error}", step.label),
            )
        })?;
    let request = WriteRequest {
        project_id: project.clone(),
        operation_id: OperationId::generate(),
        expect: Expectations {
            generation: current.generation,
            artboards,
            library: step.library.then_some(current.library_revision),
            document: step.document.then_some(current.document_revision),
        },
        ops,
        dry_run: false,
        label: Some(step.label),
    };
    runtime.write_as(&request, &system_actor(), Role::Maintainer)?;
    Ok(())
}

fn io(error: std::io::Error) -> ProtocolError {
    ProtocolError::new(delight_protocol::ErrorCode::Io, error.to_string())
}
