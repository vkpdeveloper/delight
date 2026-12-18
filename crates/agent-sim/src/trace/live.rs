//! The integrity check against a running server, through MCP like any
//! agent: every client's frame is read back layer by layer, with each
//! layer's parent and place among its siblings, and the checkpoints are
//! listed. Receipts cannot be read this way, so this check
//! covers layers and checkpoints; the check on the stopped server's files
//! covers receipts too.

use super::{
    conn::{self, Answer, Server},
    integrity::{StoredState, expected_nodes},
    ledger::Ack,
    store::stored_node,
};
use crate::{
    Result, SimError,
    mcp::{Identity, McpClient},
};
use serde_json::json;
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    time::Duration,
};

const LIMIT: Duration = Duration::from_secs(60);

async fn ok(
    client: &mut McpClient,
    tool: &str,
    args: serde_json::Value,
) -> Result<serde_json::Value> {
    for _ in 0..5 {
        match conn::call(client, tool, args.clone(), LIMIT).await {
            Answer::Ok(value) => return Ok(value),
            Answer::Refused(error) => {
                if let Some(wait) = conn::retry_after(&error) {
                    tokio::time::sleep(wait).await;
                    continue;
                }
                return Err(SimError(format!(
                    "Verifying: {tool} was refused ({})",
                    conn::describe(&error)
                )));
            }
            Answer::TimedOut => continue,
            Answer::Failed(message) => return Err(SimError(format!("Verifying: {message}"))),
        }
    }
    Err(SimError(format!("Verifying: {tool} kept failing.")))
}

/// The frames the clients wrote under: a setup write's first created layer.
fn frames(acks: &[Ack]) -> BTreeMap<String, BTreeSet<String>> {
    let mut frames: BTreeMap<String, BTreeSet<String>> = BTreeMap::new();
    for ack in acks.iter().filter(|ack| ack.kind == "setup") {
        if let Some(change) = ack.changes.first() {
            frames
                .entry(ack.project.clone())
                .or_default()
                .insert(change.id.clone());
        }
    }
    frames
}

pub async fn load(server: &Server, acks: &[Ack]) -> Result<StoredState> {
    let mut client = server
        .client(Identity {
            client_name: "delight-load-verify".into(),
            client_version: env!("CARGO_PKG_VERSION").into(),
            model: "verify".into(),
            reasoning_effort: "low".into(),
            client_kind: None,
        })
        .await?;
    let expected = expected_nodes(acks);
    let mut state = StoredState {
        source: format!("the running server at {}, read through MCP", server.url),
        receipts: None,
        nodes: HashMap::new(),
        checkpoints: Some(HashSet::new()),
    };
    let projects: BTreeSet<String> = acks.iter().map(|ack| ack.project.clone()).collect();
    let frames = frames(acks);
    for project in &projects {
        client.declare(project).await?;
        for frame in frames.get(project).into_iter().flatten() {
            let mut cursor: Option<String> = None;
            loop {
                let mut args = json!({
                    "projectId": project,
                    "nodeId": frame,
                    "depth": 10,
                    "format": "nodes",
                });
                if let Some(cursor) = &cursor {
                    args["cursor"] = json!(cursor);
                }
                let output = match conn::call(&mut client, "read", args, LIMIT).await {
                    Answer::Ok(output) => output,
                    Answer::Refused(error) if error["code"] == "not_found" => break,
                    Answer::Refused(error) => {
                        return Err(SimError(format!(
                            "Verifying: reading {frame} was refused ({})",
                            conn::describe(&error)
                        )));
                    }
                    Answer::TimedOut => {
                        return Err(SimError(format!(
                            "Verifying: reading {frame} got no answer."
                        )));
                    }
                    Answer::Failed(message) => return Err(SimError(message)),
                };
                for node in output["nodes"].as_array().into_iter().flatten() {
                    if let Some(id) = node["id"].as_str()
                        && expected.contains_key(id)
                    {
                        state.nodes.insert(id.to_string(), stored_node(node));
                    }
                }
                cursor = output["nextCursor"].as_str().map(str::to_string);
                if cursor.is_none() {
                    break;
                }
            }
        }
        // Checkpoints come 50 to a page, newest first; read every page.
        let mut cursor: Option<String> = None;
        loop {
            let mut args = json!({ "action": "list", "projectId": project });
            if let Some(cursor) = &cursor {
                args["cursor"] = json!(cursor);
            }
            let listed = ok(&mut client, "checkpoint", args).await?;
            if let Some(stored) = state.checkpoints.as_mut() {
                stored.extend(
                    listed["checkpoints"]
                        .as_array()
                        .into_iter()
                        .flatten()
                        .filter_map(|c| c["id"].as_str().map(str::to_string)),
                );
            }
            cursor = listed["nextCursor"].as_str().map(str::to_string);
            if cursor.is_none() {
                break;
            }
        }
    }
    Ok(state)
}
