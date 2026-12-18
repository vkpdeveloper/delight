//! Seeding: one project per profile slot, each filled with the profile's
//! layer count before the trace starts. Every project is seeded through
//! MCP like an agent would build it, in parallel, and the result is written
//! to `dataset.json`. Progress goes to `seed-progress.csv` after each
//! acknowledged seeding write, so a run whose server stops during seeding
//! can say how far it got.
//!
//! Each artboard holds one seed frame with groups of 50 layers: a group
//! frame, one linked Button instance and 48 text layers.

use super::{
    conn::{self, Answer, Server},
    dataset::{Dataset, SeededProject},
    profile::Profile,
};
use crate::{
    Result, SimError,
    mcp::{Identity, McpClient},
};
use serde_json::{Value, json};
use std::{
    fs::File,
    io::Write as _,
    path::Path,
    sync::{Arc, Mutex},
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

/// Where seeding reports each acknowledged seeding write: one line of
/// `unix_ms,project index,layers seeded in that project so far`.
#[derive(Clone)]
struct Progress(Arc<Mutex<Option<File>>>);

impl Progress {
    /// Best effort: without the file, seeding still runs and the summary
    /// says progress wasn't recorded.
    fn create(path: Option<&Path>) -> Self {
        let file = path.and_then(|path| match File::create(path) {
            Ok(file) => Some(file),
            Err(err) => {
                eprintln!(
                    "Not recording seeding progress: couldn't create {}: {err}.",
                    path.display()
                );
                None
            }
        });
        Self(Arc::new(Mutex::new(file)))
    }

    /// Writes one whole line at once. If a write fails, recording stops, so
    /// a partial line is never followed by another.
    fn record(&self, project: usize, layers: usize) {
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_millis());
        let line = format!("{now},{project},{layers}\n");
        let mut file = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if let Some(out) = file.as_mut()
            && out.write_all(line.as_bytes()).is_err()
        {
            *file = None;
        }
    }
}

/// Layers one seeding write adds: every op's `nodes`.
fn layers_in(ops: &Value) -> usize {
    ops.as_array()
        .into_iter()
        .flatten()
        .filter_map(|op| op["nodes"].as_array())
        .map(Vec::len)
        .sum()
}

const BATCH_NODES: usize = 1000;
const GROUP: usize = 50;
const CALL_LIMIT: Duration = Duration::from_secs(120);

/// IDs carry the run's tag, so a run against a server that already holds
/// earlier load projects never reuses one.
pub fn artboard_id(project: usize, artboard: usize, tag: &str) -> String {
    format!("ab_load{project:03}a{artboard:03}{tag}")
}

fn identity() -> Identity {
    Identity {
        client_name: "delight-load-seed".into(),
        client_version: env!("CARGO_PKG_VERSION").into(),
        model: "seed".into(),
        reasoning_effort: "low".into(),
        client_kind: None,
    }
}

/// Seeds every project of the profile, in parallel.
pub async fn seed(
    server: &Server,
    profile: &Profile,
    tag: &str,
    progress: Option<&Path>,
) -> Result<Dataset> {
    let started = Instant::now();
    let progress = Progress::create(progress);
    let mut tasks = Vec::new();
    for index in 0..profile.projects() {
        let server = server.clone();
        let profile = profile.clone();
        let tag = tag.to_string();
        let progress = progress.clone();
        tasks.push(tokio::spawn(async move {
            seed_project(&server, &profile, index, &tag, &progress).await
        }));
    }
    let mut projects = Vec::new();
    for task in tasks {
        let project = task
            .await
            .map_err(|err| SimError(format!("A seeding task stopped: {err}")))??;
        projects.push(project);
    }
    Ok(Dataset {
        projects,
        nodes_per_project: profile.nodes_per_project,
        seconds: started.elapsed().as_secs_f64(),
    })
}

async fn ok(client: &mut McpClient, tool: &str, args: Value) -> Result<Value> {
    match conn::call(client, tool, args, CALL_LIMIT).await {
        Answer::Ok(value) => Ok(value),
        Answer::Refused(error) => Err(SimError(format!(
            "Seeding: {tool} was refused ({})",
            conn::describe(&error)
        ))),
        Answer::TimedOut => Err(SimError(format!(
            "Seeding: {tool} got no answer in {CALL_LIMIT:?}."
        ))),
        Answer::Failed(message) => Err(SimError(format!("Seeding: {message}"))),
    }
}

/// Sends one seeding write, catching up after a stale answer.
async fn write(
    client: &mut McpClient,
    project: &str,
    artboard: &str,
    revisions: &mut (u64, u64),
    operation_id: &str,
    ops: Value,
) -> Result<()> {
    for _ in 0..20 {
        let args = json!({
            "projectId": project,
            "operationId": operation_id,
            "expect": {
                "generation": revisions.0,
                "artboards": { (artboard): revisions.1 },
            },
            "ops": ops,
            "label": "Seeding the load project",
        });
        match conn::call(client, "write", args, CALL_LIMIT).await {
            Answer::Ok(result) => {
                let result = conn::write_result(&result);
                if let Some(revision) = result["artboards"][artboard].as_u64() {
                    revisions.1 = revision;
                }
                if let Some(generation) = result["generation"].as_u64() {
                    revisions.0 = generation;
                }
                return Ok(());
            }
            Answer::Refused(error) if conn::is_race(&error) => {
                let current = &error["current"];
                if let Some(generation) = current["generation"].as_u64() {
                    revisions.0 = generation;
                }
                if let Some(revision) = current["artboards"][artboard].as_u64() {
                    revisions.1 = revision;
                }
            }
            Answer::Refused(error) => {
                if let Some(wait) = conn::retry_after(&error) {
                    tokio::time::sleep(wait).await;
                    continue;
                }
                return Err(SimError(format!(
                    "Seeding {artboard} was refused: {}",
                    conn::describe(&error)
                )));
            }
            Answer::TimedOut => continue,
            Answer::Failed(message) => return Err(SimError(format!("Seeding: {message}"))),
        }
    }
    Err(SimError(format!("Seeding {artboard} kept failing.")))
}

/// The layers of one artboard, parents first.
fn artboard_layers(
    project: usize,
    artboard: usize,
    tag: &str,
    count: usize,
    button: &str,
) -> Vec<Value> {
    let base = format!("ld{tag}p{project:03}a{artboard:03}");
    let root = format!("n_{base}root");
    let mut nodes = vec![json!({
        "id": root,
        "kind": "frame",
        "name": "Seeded content",
        "props": {
            "x": conn::px(0.0),
            "y": conn::px(0.0),
            "width": conn::px(1440.0),
            "height": conn::px(4000.0),
        },
    })];
    let mut group = 0usize;
    while nodes.len() + GROUP <= count {
        let frame = format!("n_{base}g{group:04}");
        nodes.push(json!({
            "id": frame,
            "parentId": root,
            "kind": "frame",
            "name": format!("Group {group}"),
            "props": { "width": conn::px(320.0), "height": conn::px(400.0) },
        }));
        nodes.push(json!({
            "id": format!("n_{base}g{group:04}b"),
            "parentId": frame,
            "kind": "instance",
            "name": "Button",
            "instance": {
                "componentId": button,
                "variants": { "variant": "default", "size": "default" },
                "props": { "label": format!("Action {group}") },
            },
        }));
        for line in 0..GROUP - 2 {
            nodes.push(json!({
                "id": format!("n_{base}g{group:04}t{line:02}"),
                "parentId": frame,
                "kind": "text",
                "name": format!("Line {line}"),
                "props": { "content": conn::text(&format!("Group {group} line {line}")) },
            }));
        }
        group += 1;
    }
    let mut line = 0usize;
    while nodes.len() < count {
        nodes.push(json!({
            "id": format!("n_{base}x{line:04}"),
            "parentId": root,
            "kind": "text",
            "name": format!("Note {line}"),
            "props": { "content": conn::text(&format!("Note {line}")) },
        }));
        line += 1;
    }
    nodes
}

/// Splits an artboard's layers into writes of at most `BATCH_NODES` layers.
/// A group always goes in one write with its children.
fn batches(artboard: &str, layers: Vec<Value>) -> Vec<Value> {
    let root = layers[0]["id"].as_str().unwrap_or_default().to_string();
    // Each unit is the root, a group with its children, or a loose note.
    let mut units: Vec<Vec<Value>> = Vec::new();
    for layer in layers {
        let parent = layer["parentId"].as_str().unwrap_or_default();
        if parent.is_empty() || parent == root {
            units.push(vec![layer]);
        } else if let Some(unit) = units.last_mut() {
            unit.push(layer);
        }
    }
    let mut writes = Vec::new();
    let mut current: Vec<Value> = Vec::new();
    for unit in units {
        if !current.is_empty() && current.len() + unit.len() > BATCH_NODES {
            writes.push(op_set(artboard, &root, std::mem::take(&mut current)));
        }
        current.extend(unit);
    }
    if !current.is_empty() {
        writes.push(op_set(artboard, &root, current));
    }
    writes
}

/// The ops of one seeding write: the seed root goes straight into the
/// artboard; everything else goes under it.
fn op_set(artboard: &str, root: &str, nodes: Vec<Value>) -> Value {
    let mut ops = Vec::new();
    let mut under_root = Vec::new();
    for mut node in nodes {
        let parent = node["parentId"].as_str().map(str::to_string);
        match parent.as_deref() {
            None => ops.push(json!({
                "op": "insertNodes",
                "parent": { "artboardId": artboard },
                "position": { "kind": "end" },
                "nodes": [node],
            })),
            Some(parent) if parent == root => {
                if let Some(map) = node.as_object_mut() {
                    map.remove("parentId");
                }
                under_root.push(node);
            }
            // A group's children name the group, new in the same op.
            Some(_) => under_root.push(node),
        }
    }
    if !under_root.is_empty() {
        ops.push(json!({
            "op": "insertNodes",
            "parent": { "artboardId": artboard, "nodeId": root },
            "position": { "kind": "end" },
            "nodes": under_root,
        }));
    }
    Value::Array(ops)
}

async fn seed_project(
    server: &Server,
    profile: &Profile,
    index: usize,
    tag: &str,
    progress: &Progress,
) -> Result<SeededProject> {
    let started = Instant::now();
    let mut client = server.client(identity()).await?;
    let created = ok(
        &mut client,
        "project",
        json!({
            "action": "create",
            "name": format!("Load {} {index} {tag}", profile.name),
            "starter": true,
        }),
    )
    .await?;
    let summary = &created["projects"][0];
    let project = summary["project"]["id"]
        .as_str()
        .ok_or_else(|| SimError(format!("Creating a project gave no ID: {created}")))?
        .to_string();
    let file_name = summary["fileName"].as_str().unwrap_or_default().to_string();
    let name = summary["project"]["name"]
        .as_str()
        .unwrap_or_default()
        .to_string();
    let context = client.declare(&project).await?;
    let generation = context["project"]["generation"].as_u64().unwrap_or(0);
    let mut document = context["project"]["documentRevision"].as_u64().unwrap_or(0);

    let page = format!("pg_load{index:03}{tag}");
    let artboards: Vec<String> = (0..profile.artboards_per_project)
        .map(|a| artboard_id(index, a, tag))
        .collect();
    let mut ops = vec![json!({
        "op": "createPage",
        "id": page,
        "name": "Load",
        "position": { "kind": "end" },
    })];
    for (a, artboard) in artboards.iter().enumerate() {
        ops.push(json!({
            "op": "createArtboard",
            "id": artboard,
            "pageId": page,
            "name": format!("Load {a}"),
            "x": (a % 10) as f64 * 1600.0,
            "y": (a / 10) as f64 * 4200.0,
            "width": 1440.0,
            "height": 4000.0,
        }));
    }
    let mut placed = None;
    for _ in 0..10 {
        let args = json!({
            "projectId": project,
            "operationId": format!("op_loadpages{index:03}{tag}"),
            "expect": { "generation": generation, "document": document },
            "ops": ops,
        });
        match conn::call(&mut client, "canvas", args, CALL_LIMIT).await {
            Answer::Ok(output) => {
                placed = Some(conn::write_result(&output).clone());
                break;
            }
            Answer::Refused(error) if conn::is_race(&error) => {
                document = error["current"]["documentRevision"]
                    .as_u64()
                    .unwrap_or(document);
            }
            Answer::Refused(error) => {
                return Err(SimError(format!(
                    "Seeding {project}: adding artboards was refused ({})",
                    conn::describe(&error)
                )));
            }
            Answer::TimedOut => continue,
            Answer::Failed(message) => return Err(SimError(message)),
        }
    }
    let placed =
        placed.ok_or_else(|| SimError("Seeding: adding artboards kept failing.".into()))?;
    let generation = placed["generation"].as_u64().unwrap_or(generation);

    let button = conn::button_component()?;
    let mut nodes = 0usize;
    let mut instances = 0usize;
    let mut seed_writes = 0usize;
    for (a, artboard) in artboards.iter().enumerate() {
        let layers = artboard_layers(
            index,
            a,
            tag,
            layers_on(profile.nodes_per_project, artboards.len(), a),
            &button,
        );
        let before = nodes;
        nodes += layers.len();
        instances += layers.iter().filter(|l| l["kind"] == "instance").count();
        let mut revisions = (
            generation,
            placed["artboards"][artboard.as_str()].as_u64().unwrap_or(0),
        );
        let mut done = before;
        for (b, ops) in batches(artboard, layers).into_iter().enumerate() {
            let added = layers_in(&ops);
            let operation_id = format!("op_loadseed{index:03}a{a:03}b{b:03}{tag}");
            write(
                &mut client,
                &project,
                artboard,
                &mut revisions,
                &operation_id,
                ops,
            )
            .await?;
            seed_writes += 1;
            done += added;
            progress.record(index, done);
        }
    }
    eprintln!(
        "Seeded {project} ({file_name}): {nodes} layers on {} artboards in {:.1} s",
        artboards.len(),
        started.elapsed().as_secs_f64()
    );
    Ok(SeededProject {
        id: project,
        file_name,
        name,
        page_id: page,
        artboards,
        nodes,
        instances,
        seed_writes,
        seconds: started.elapsed().as_secs_f64(),
    })
}

/// Layers on artboard `a` of `artboards`, spreading `total` so the project
/// holds exactly `total` (the first artboards take the remainder).
pub fn layers_on(total: usize, artboards: usize, a: usize) -> usize {
    let artboards = artboards.max(1);
    total / artboards + usize::from(a < total % artboards)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trace_seed_spreads_every_layer_across_the_artboards() {
        let spread: Vec<usize> = (0..2).map(|a| layers_on(101, 2, a)).collect();
        assert_eq!(spread, [51, 50]);
        let total: usize = (0..20).map(|a| layers_on(100_000, 20, a)).sum();
        assert_eq!(total, 100_000);
    }

    #[test]
    fn trace_seed_layers_fill_the_count_in_whole_groups() {
        let layers = artboard_layers(0, 1, "1a2b3c", 5000, "cmp_button");
        assert_eq!(layers.len(), 5000);
        assert_eq!(
            layers.iter().filter(|l| l["kind"] == "instance").count(),
            99
        );
        let ids: std::collections::HashSet<_> = layers
            .iter()
            .map(|l| l["id"].as_str().unwrap().to_string())
            .collect();
        assert_eq!(ids.len(), 5000);
        for id in &ids {
            delight_protocol::NodeId::parse(id).expect("valid node ID");
        }
        let writes = batches(&artboard_id(0, 1, "1a2b3c"), layers);
        let mut seen = 0;
        for ops in &writes {
            let mut in_write = 0;
            for op in ops.as_array().unwrap() {
                in_write += op["nodes"].as_array().unwrap().len();
            }
            assert!(in_write <= BATCH_NODES, "{in_write} layers in one write");
            seen += in_write;
        }
        assert_eq!(seen, 5000);
        assert_eq!(writes.iter().map(layers_in).sum::<usize>(), 5000);
        // The seed root goes first, straight into the artboard.
        assert!(writes[0][0]["parent"].get("nodeId").is_none());
        assert!(delight_protocol::ArtboardId::parse(&artboard_id(0, 1, "1a2b3c")).is_ok());
    }

    #[test]
    fn trace_seed_progress_writes_whole_lines() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("seed-progress.csv");
        let progress = Progress::create(Some(path.as_path()));
        progress.record(0, 1000);
        progress.record(1, 2000);
        let text = std::fs::read_to_string(&path).unwrap();
        let lines: Vec<&str> = text.split_inclusive('\n').collect();
        assert_eq!(lines.len(), 2);
        assert!(
            lines
                .iter()
                .all(|l| l.ends_with('\n') && l.split(',').count() == 3)
        );
        assert!(lines[1].ends_with(",1,2000\n"));

        // A path that can't be created only turns recording off.
        let progress = Progress::create(Some(dir.path()));
        progress.record(0, 1000);
    }
}
