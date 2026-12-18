//! Where checkpoints and the activity log live.
//!
//! [`SnapshotStore`] is the storage this crate needs. The `.delight` file
//! (`delight-store`) implements it on SQLite; [`MemorySnapshotStore`] is the
//! in-memory stand-in used in tests. A store holds three things:
//!
//! - blobs, immutable and addressed by the SHA-256 of their bytes;
//! - checkpoint records, each a [`Checkpoint`] and the key of its manifest;
//! - the activity log, one [`ActivityRecord`] per committed write, in
//!   sequence order.
//!
//! The history service makes several store calls per operation. A store
//! backed by a database should run each service call in one transaction,
//! together with the runtime's own commit where there is one, so a crash
//! never leaves a checkpoint that names missing content.

use crate::error::{HistoryError, Result};
use crate::manifest::BlobKey;
use delight_protocol::{
    ActorId, ArtboardId, Checkpoint, CheckpointId, ClientKind, HistoryEntry, NodeId, OperationId,
    PropKey,
};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// A stored checkpoint: its public record and the key of its manifest.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointRecord {
    pub checkpoint: Checkpoint,
    pub manifest: BlobKey,
}

/// How a write touched a node.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TouchKind {
    Created,
    Updated,
    Deleted,
}

/// A node a write changed, and which of its properties.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TouchedNode {
    pub node_id: NodeId,
    pub artboard_id: ArtboardId,
    pub change: TouchKind,
    /// Property keys the write set or unset. For a created node, every key
    /// it was created with. Plain fields count too, as `name`, `visible`,
    /// `locked`, `parent` and `instance`.
    #[serde(default)]
    pub props: Vec<PropKey>,
}

/// One entry of the activity log: the attributed history entry and the
/// nodes it touched, so "who last changed this node or property" can be
/// answered.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ActivityRecord {
    pub entry: HistoryEntry,
    #[serde(default)]
    pub touched: Vec<TouchedNode>,
}

/// A filter over the activity log. Every field that is set must match.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ActivityQuery {
    pub actor_id: Option<ActorId>,
    /// Only writes by agents that connected with this client.
    pub client_kind: Option<ClientKind>,
    pub artboard_id: Option<ArtboardId>,
    pub operation_id: Option<OperationId>,
    pub node_id: Option<NodeId>,
    /// With `node_id`: only writes that changed this property of the node.
    pub property: Option<PropKey>,
    /// Only entries with a smaller sequence, for paging backwards.
    pub before_sequence: Option<u64>,
    /// Most records to return.
    pub limit: Option<usize>,
}

impl ActivityQuery {
    /// Whether a record passes the filter. Stores use this as the reference
    /// meaning of a query.
    pub fn matches(&self, record: &ActivityRecord) -> bool {
        let entry = &record.entry;
        if self
            .before_sequence
            .is_some_and(|before| entry.sequence >= before)
        {
            return false;
        }
        if self
            .actor_id
            .as_ref()
            .is_some_and(|id| &entry.actor.id != id)
        {
            return false;
        }
        if self.client_kind.is_some_and(|kind| {
            entry.actor.agent.as_ref().map(|agent| agent.client_kind) != Some(kind)
        }) {
            return false;
        }
        if self
            .operation_id
            .as_ref()
            .is_some_and(|id| &entry.operation_id != id)
        {
            return false;
        }
        if let Some(artboard_id) = &self.artboard_id {
            let touches = entry.artboards.contains_key(artboard_id)
                || entry.summary.artboard_ids.contains(artboard_id)
                || record
                    .touched
                    .iter()
                    .any(|touched| &touched.artboard_id == artboard_id);
            if !touches {
                return false;
            }
        }
        if let Some(node_id) = &self.node_id {
            let touches = record.touched.iter().any(|touched| {
                &touched.node_id == node_id
                    && self
                        .property
                        .as_ref()
                        .is_none_or(|key| touched.props.contains(key))
            });
            if !touches {
                return false;
            }
        }
        true
    }
}

/// Storage for checkpoints and the activity log.
pub trait SnapshotStore {
    /// Stores bytes under their key unless the key is already present.
    /// Returns whether new bytes were stored.
    fn put_blob(&mut self, key: &BlobKey, bytes: &[u8]) -> Result<bool>;

    fn get_blob(&self, key: &BlobKey) -> Result<Option<Vec<u8>>>;

    /// The length of a stored blob, without reading it.
    fn blob_len(&self, key: &BlobKey) -> Result<Option<u64>>;

    /// Removes a blob. Only called for blobs no remaining checkpoint names.
    fn delete_blob(&mut self, key: &BlobKey) -> Result<()>;

    /// Adds a checkpoint record, or replaces the one with the same ID.
    fn put_checkpoint(&mut self, record: &CheckpointRecord) -> Result<()>;

    fn get_checkpoint(&self, id: &CheckpointId) -> Result<Option<CheckpointRecord>>;

    /// Every checkpoint record, oldest first.
    fn list_checkpoints(&self) -> Result<Vec<CheckpointRecord>>;

    fn delete_checkpoint(&mut self, id: &CheckpointId) -> Result<()>;

    /// Appends to the activity log. Sequences only grow.
    fn append_activity(&mut self, record: &ActivityRecord) -> Result<()>;

    /// The sequence of the newest activity record, or 0 when there is none.
    fn last_sequence(&self) -> Result<u64>;

    /// Records matching the query, newest first, at most `query.limit`.
    fn activity(&self, query: &ActivityQuery) -> Result<Vec<ActivityRecord>>;
}

/// An in-memory [`SnapshotStore`]. It keeps only bytes, as a file would, so
/// a clone of it behaves like the same file opened again after a restart:
/// nothing typed survives except what was encoded.
#[derive(Clone, Debug, Default)]
pub struct MemorySnapshotStore {
    blobs: BTreeMap<BlobKey, Vec<u8>>,
    checkpoints: Vec<(CheckpointId, Vec<u8>)>,
    activity: Vec<Vec<u8>>,
}

impl MemorySnapshotStore {
    pub fn new() -> Self {
        Self::default()
    }

    /// The same bytes in a fresh store, as after closing and reopening the
    /// file.
    pub fn reopen(&self) -> Self {
        Self {
            blobs: self.blobs.clone(),
            checkpoints: self.checkpoints.clone(),
            activity: self.activity.clone(),
        }
    }

    /// How many blobs are stored.
    pub fn blob_count(&self) -> usize {
        self.blobs.len()
    }

    /// Total bytes of all stored blobs.
    pub fn blob_bytes(&self) -> u64 {
        self.blobs.values().map(|bytes| bytes.len() as u64).sum()
    }

    /// Every stored blob key.
    pub fn blob_keys(&self) -> Vec<BlobKey> {
        self.blobs.keys().cloned().collect()
    }
}

fn to_bytes<T: Serialize>(value: &T) -> Result<Vec<u8>> {
    serde_json::to_vec(value)
        .map_err(|error| HistoryError::internal(format!("Could not encode a record: {error}")))
}

fn from_bytes<T: serde::de::DeserializeOwned>(bytes: &[u8]) -> Result<T> {
    serde_json::from_slice(bytes)
        .map_err(|error| HistoryError::integrity(format!("A stored record is unreadable: {error}")))
}

impl SnapshotStore for MemorySnapshotStore {
    fn put_blob(&mut self, key: &BlobKey, bytes: &[u8]) -> Result<bool> {
        if self.blobs.contains_key(key) {
            return Ok(false);
        }
        self.blobs.insert(key.clone(), bytes.to_vec());
        Ok(true)
    }

    fn get_blob(&self, key: &BlobKey) -> Result<Option<Vec<u8>>> {
        Ok(self.blobs.get(key).cloned())
    }

    fn blob_len(&self, key: &BlobKey) -> Result<Option<u64>> {
        Ok(self.blobs.get(key).map(|bytes| bytes.len() as u64))
    }

    fn delete_blob(&mut self, key: &BlobKey) -> Result<()> {
        self.blobs.remove(key);
        Ok(())
    }

    fn put_checkpoint(&mut self, record: &CheckpointRecord) -> Result<()> {
        let bytes = to_bytes(record)?;
        let id = &record.checkpoint.id;
        match self.checkpoints.iter_mut().find(|(stored, _)| stored == id) {
            Some(slot) => slot.1 = bytes,
            None => self.checkpoints.push((id.clone(), bytes)),
        }
        Ok(())
    }

    fn get_checkpoint(&self, id: &CheckpointId) -> Result<Option<CheckpointRecord>> {
        self.checkpoints
            .iter()
            .find(|(stored, _)| stored == id)
            .map(|(_, bytes)| from_bytes(bytes))
            .transpose()
    }

    fn list_checkpoints(&self) -> Result<Vec<CheckpointRecord>> {
        self.checkpoints
            .iter()
            .map(|(_, bytes)| from_bytes(bytes))
            .collect()
    }

    fn delete_checkpoint(&mut self, id: &CheckpointId) -> Result<()> {
        self.checkpoints.retain(|(stored, _)| stored != id);
        Ok(())
    }

    fn append_activity(&mut self, record: &ActivityRecord) -> Result<()> {
        let last = self.last_sequence()?;
        if record.entry.sequence <= last {
            return Err(HistoryError::invalid(format!(
                "Activity sequence {} does not follow {last}.",
                record.entry.sequence
            )));
        }
        self.activity.push(to_bytes(record)?);
        Ok(())
    }

    fn last_sequence(&self) -> Result<u64> {
        match self.activity.last() {
            Some(bytes) => Ok(from_bytes::<ActivityRecord>(bytes)?.entry.sequence),
            None => Ok(0),
        }
    }

    fn activity(&self, query: &ActivityQuery) -> Result<Vec<ActivityRecord>> {
        let limit = query.limit.unwrap_or(usize::MAX);
        let mut records = Vec::new();
        for bytes in self.activity.iter().rev() {
            if records.len() >= limit {
                break;
            }
            let record: ActivityRecord = from_bytes(bytes)?;
            if query.matches(&record) {
                records.push(record);
            }
        }
        Ok(records)
    }
}
