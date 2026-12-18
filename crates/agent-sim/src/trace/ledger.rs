//! The ledger: every acknowledged write and checkpoint of a run, one JSON
//! object per line in `acks.jsonl`, with what the writer expects the store
//! to hold because of it. The integrity check compares it with the store.

use crate::{Result, SimError};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    fs::File,
    io::{BufRead, BufReader, BufWriter, Write},
    path::Path,
    sync::Mutex,
};

/// A layer a write created or changed, and the properties the writer knows
/// it now has. Keys the writer does not know (on a duplicated layer, say)
/// are left out and not checked.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeChange {
    pub id: String,
    pub artboard: String,
    /// Made by this write: its known properties replace any earlier ones.
    #[serde(default)]
    pub created: bool,
    #[serde(default)]
    pub props: BTreeMap<String, Value>,
}

/// One acknowledged write or checkpoint.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ack {
    pub project: String,
    pub operation_id: String,
    pub actor_id: String,
    /// The op kind (`textEdit`, `insert`, ...), `setup`, `checkpoint`, or
    /// [`ORDER_UNKNOWN`] for a note that isn't a write.
    pub kind: String,
    pub generation: u64,
    /// Artboard revisions the writer expected.
    #[serde(default)]
    pub expected: BTreeMap<String, u64>,
    /// Artboard revisions the acknowledgement reported.
    #[serde(default)]
    pub artboards: BTreeMap<String, u64>,
    /// Layers created or changed, with the properties now known.
    #[serde(default)]
    pub changes: Vec<NodeChange>,
    /// Layers this write changed without a known property change (moved).
    #[serde(default)]
    pub touched: Vec<NodeTouch>,
    /// Layers this write deleted, descendants included.
    #[serde(default)]
    pub removed: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checkpoint_id: Option<String>,
    /// The acknowledgement was the stored result of an earlier attempt.
    #[serde(default)]
    pub replayed: bool,
    /// The order the writer expects its frame's direct children in after
    /// this write.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub order: Option<ChildOrder>,
}

/// A frame's direct children in the order the writer expects them, first
/// to last.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ChildOrder {
    pub parent: String,
    pub artboard: String,
    /// `None` once the writer can no longer tell: a write it gave up on may
    /// have landed. The order isn't checked from then on.
    #[serde(default)]
    pub children: Option<Vec<String>>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeTouch {
    pub id: String,
    pub artboard: String,
}

/// The kind of a ledger note, not an acknowledgement: a write the writer
/// gave up on may have landed, so its frame's order is unknown from here.
pub const ORDER_UNKNOWN: &str = "orderUnknown";

impl Ack {
    pub fn is_checkpoint(&self) -> bool {
        self.kind == "checkpoint"
    }

    pub fn is_order_note(&self) -> bool {
        self.kind == ORDER_UNKNOWN
    }

    /// An acknowledged write: neither a checkpoint nor a note.
    pub fn is_write(&self) -> bool {
        !self.is_checkpoint() && !self.is_order_note()
    }
}

/// Appends acknowledgements to `acks.jsonl` as they arrive.
pub struct LedgerWriter {
    out: Mutex<BufWriter<File>>,
}

impl LedgerWriter {
    pub fn create(path: &Path) -> Result<Self> {
        let file = File::create(path)
            .map_err(|err| SimError(format!("Couldn't create {}: {err}.", path.display())))?;
        Ok(Self {
            out: Mutex::new(BufWriter::new(file)),
        })
    }

    pub fn append(&self, ack: &Ack) -> Result<()> {
        let line = serde_json::to_string(ack)
            .map_err(|err| SimError(format!("Couldn't encode an acknowledgement: {err}.")))?;
        let mut out = self.out.lock().unwrap_or_else(|e| e.into_inner());
        writeln!(out, "{line}")
            .map_err(|err| SimError(format!("Couldn't write the ledger: {err}.")))
    }

    pub fn flush(&self) -> Result<()> {
        let mut out = self.out.lock().unwrap_or_else(|e| e.into_inner());
        out.flush()
            .map_err(|err| SimError(format!("Couldn't write the ledger: {err}.")))
    }
}

/// Reads every acknowledgement back.
pub fn read(path: &Path) -> Result<Vec<Ack>> {
    let file = File::open(path)
        .map_err(|err| SimError(format!("Couldn't open {}: {err}.", path.display())))?;
    let mut acks = Vec::new();
    for (number, line) in BufReader::new(file).lines().enumerate() {
        let line =
            line.map_err(|err| SimError(format!("Couldn't read {}: {err}.", path.display())))?;
        if line.trim().is_empty() {
            continue;
        }
        let ack: Ack = serde_json::from_str(&line).map_err(|err| {
            SimError(format!(
                "{} line {} is not an acknowledgement: {err}.",
                path.display(),
                number + 1
            ))
        })?;
        acks.push(ack);
    }
    Ok(acks)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn trace_ledger_round_trips() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("acks.jsonl");
        let ack = Ack {
            project: "prj_a".into(),
            operation_id: "op_1".into(),
            actor_id: "act_1".into(),
            kind: "insert".into(),
            generation: 1,
            expected: BTreeMap::from([("ab_1".to_string(), 4)]),
            artboards: BTreeMap::from([("ab_1".to_string(), 5)]),
            changes: vec![NodeChange {
                id: "n_1".into(),
                artboard: "ab_1".into(),
                created: true,
                props: BTreeMap::from([(
                    "content".to_string(),
                    json!({ "kind": "string", "value": "a" }),
                )]),
            }],
            touched: Vec::new(),
            removed: Vec::new(),
            checkpoint_id: None,
            replayed: false,
            order: Some(ChildOrder {
                parent: "n_frame".into(),
                artboard: "ab_1".into(),
                children: Some(vec!["n_1".into()]),
            }),
        };
        let writer = LedgerWriter::create(&path).unwrap();
        writer.append(&ack).unwrap();
        writer.append(&ack).unwrap();
        writer.flush().unwrap();
        let back = read(&path).unwrap();
        assert_eq!(back, vec![ack.clone(), ack]);
    }
}
