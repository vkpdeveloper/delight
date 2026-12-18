//! Reads the stored state for the integrity check straight from the
//! `.delight` files, with the server stopped: each acknowledged write's
//! receipt, every layer the ledger names (with its parent and place among
//! its siblings) and the checkpoints. It also records the history measures
//! (file size, checkpoints, reopen time).

use super::{
    dataset::Dataset,
    integrity::{StoredNode, StoredReceipt, StoredState, expected_nodes},
    ledger::Ack,
};
use crate::{Result, SimError};
use delight_protocol::{NodeId, OperationId};
use delight_store::{OpenOptions, Store};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    path::Path,
    time::Instant,
};

/// One project file after the run.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileStats {
    pub project: String,
    pub file_name: String,
    pub file_bytes: u64,
    pub wal_bytes: u64,
    /// Opening the file, its integrity check included, in milliseconds.
    pub open_ms: f64,
    pub nodes: u64,
    pub receipts: u64,
    pub checkpoints: usize,
    /// Bytes of the checkpoint snapshots the file holds.
    pub snapshot_bytes: u64,
}

/// A layer record as JSON, reduced to what the check compares.
pub fn stored_node(node: &Value) -> StoredNode {
    let props = node["props"]
        .as_object()
        .map(|props| {
            props
                .iter()
                .map(|(key, value)| (key.clone(), value.clone()))
                .collect()
        })
        .unwrap_or_default();
    StoredNode {
        artboard: node["artboardId"].as_str().unwrap_or_default().to_string(),
        props,
        last_edited_by: node["lastEditedBy"].as_str().map(str::to_string),
        last_edited_revision: node["lastEditedRevision"].as_u64().unwrap_or(0),
        parent: node["parentId"].as_str().map(str::to_string),
        order: node["order"].as_str().unwrap_or_default().to_string(),
    }
}

fn store_error(file: &str, err: impl std::fmt::Display) -> SimError {
    SimError(format!("Couldn't read {file}: {err}"))
}

/// Opens every project the ledger names under `projects_dir` and reads what
/// the check needs.
pub fn load(
    projects_dir: &Path,
    dataset: &Dataset,
    acks: &[Ack],
) -> Result<(StoredState, Vec<FileStats>)> {
    let expected = expected_nodes(acks);
    let mut operations: BTreeMap<&str, Vec<&str>> = BTreeMap::new();
    for ack in acks.iter().filter(|ack| !ack.is_checkpoint()) {
        operations
            .entry(ack.project.as_str())
            .or_default()
            .push(ack.operation_id.as_str());
    }
    let mut nodes_by_project: BTreeMap<&str, BTreeSet<&str>> = BTreeMap::new();
    for (id, want) in &expected {
        nodes_by_project
            .entry(want.project.as_str())
            .or_default()
            .insert(id.as_str());
    }

    let mut state = StoredState {
        source: format!("the .delight files in {}", projects_dir.display()),
        receipts: Some(HashMap::new()),
        nodes: HashMap::new(),
        checkpoints: Some(HashSet::new()),
    };
    let mut stats = Vec::new();
    for project in &dataset.projects {
        let path = projects_dir.join(&project.file_name);
        let file = project.file_name.as_str();
        let started = Instant::now();
        let store =
            Store::open(&path, &OpenOptions::default()).map_err(|err| store_error(file, err))?;
        let open_ms = started.elapsed().as_secs_f64() * 1000.0;

        if let Some(receipts) = state.receipts.as_mut() {
            for operation in operations.get(project.id.as_str()).into_iter().flatten() {
                let receipt = store
                    .receipt(&OperationId(operation.to_string()))
                    .map_err(|err| store_error(file, err))?;
                if let Some(receipt) = receipt {
                    let result = serde_json::to_value(&receipt.result)
                        .map_err(|err| store_error(file, err))?;
                    let artboards = result["artboards"]
                        .as_object()
                        .map(|map| {
                            map.iter()
                                .filter_map(|(k, v)| v.as_u64().map(|v| (k.clone(), v)))
                                .collect()
                        })
                        .unwrap_or_default();
                    receipts.insert(
                        operation.to_string(),
                        StoredReceipt {
                            actor_id: receipt.actor_id.0.clone(),
                            generation: result["generation"].as_u64().unwrap_or(0),
                            artboards,
                        },
                    );
                }
            }
        }

        for id in nodes_by_project
            .get(project.id.as_str())
            .into_iter()
            .flatten()
        {
            let node = store
                .node(&NodeId(id.to_string()))
                .map_err(|err| store_error(file, err))?;
            if let Some(node) = node {
                let value = serde_json::to_value(&node).map_err(|err| store_error(file, err))?;
                state.nodes.insert(id.to_string(), stored_node(&value));
            }
        }

        let checkpoints = store.checkpoints().map_err(|err| store_error(file, err))?;
        if let Some(stored) = state.checkpoints.as_mut() {
            stored.extend(checkpoints.iter().map(|c| c.id.0.clone()));
        }
        let file_stats = store.stats().map_err(|err| store_error(file, err))?;
        let snapshot_bytes = store
            .snapshot_counts()
            .map_err(|err| store_error(file, err))?
            .values()
            .map(|(_, bytes)| *bytes)
            .sum();
        stats.push(FileStats {
            project: project.id.clone(),
            file_name: project.file_name.clone(),
            file_bytes: file_stats.file_bytes,
            wal_bytes: file_stats.wal_bytes,
            open_ms,
            nodes: store.node_count().map_err(|err| store_error(file, err))?,
            receipts: store
                .receipt_count()
                .map_err(|err| store_error(file, err))?,
            checkpoints: checkpoints.len(),
            snapshot_bytes,
        });
    }
    Ok((state, stats))
}
