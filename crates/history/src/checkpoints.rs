//! Creating, listing, reading and deleting checkpoints.

use crate::History;
use crate::attribution::validate_actor;
use crate::error::{HistoryError, Result};
use crate::manifest::{BlobKey, Manifest, decode, encode, encode_state};
use crate::state::{ArtboardSnapshot, ProjectState};
use crate::store::{CheckpointRecord, SnapshotStore};
use delight_protocol::{
    Actor, ArtboardId, Asset, AssetId, Checkpoint, CheckpointId, ComponentDefinition, Library,
    Page, Policy, PolicyException, Project, Variable, VariableCollection,
};
use serde::de::DeserializeOwned;
use std::collections::{BTreeMap, BTreeSet};

/// Longest checkpoint name, in characters.
pub const MAX_CHECKPOINT_NAME: usize = 80;
/// Longest checkpoint note, in characters.
pub const MAX_CHECKPOINT_NOTE: usize = 2000;

/// Gives the bytes of a live asset when a checkpoint needs to store them.
/// Only asked for content the snapshot store does not already hold.
pub trait AssetSource {
    /// The asset's bytes, or `None` when the live project no longer has them.
    fn asset_bytes(&self, asset: &Asset) -> Result<Option<Vec<u8>>>;
}

impl AssetSource for BTreeMap<AssetId, Vec<u8>> {
    fn asset_bytes(&self, asset: &Asset) -> Result<Option<Vec<u8>>> {
        Ok(self.get(&asset.id).cloned())
    }
}

/// An [`AssetSource`] with no bytes, for states whose asset content is
/// already in the snapshot store.
#[derive(Clone, Copy, Debug, Default)]
pub struct NoAssetBytes;

impl AssetSource for NoAssetBytes {
    fn asset_bytes(&self, _asset: &Asset) -> Result<Option<Vec<u8>>> {
        Ok(None)
    }
}

/// What to save.
#[derive(Clone, Debug, PartialEq)]
pub struct NewCheckpoint {
    /// Chosen by the caller, or generated when absent.
    pub id: Option<CheckpointId>,
    pub name: String,
    pub note: String,
    /// Who saves it, as they are now.
    pub author: Actor,
    /// RFC 3339 UTC.
    pub created_at: String,
    /// Saved by the runtime rather than asked for, for example before a
    /// restore.
    pub automatic: bool,
}

impl NewCheckpoint {
    /// A named checkpoint with no note.
    pub fn named(name: impl Into<String>, author: Actor, created_at: impl Into<String>) -> Self {
        Self {
            id: None,
            name: name.into(),
            note: String::new(),
            author,
            created_at: created_at.into(),
            automatic: false,
        }
    }

    pub fn with_note(mut self, note: impl Into<String>) -> Self {
        self.note = note.into();
        self
    }
}

impl<S: SnapshotStore> History<S> {
    /// Saves the state as a checkpoint. Content already stored by an earlier
    /// checkpoint is reused; asset bytes are asked of `assets` only when the
    /// store lacks them, and are checked against the asset's SHA-256.
    pub fn create_checkpoint(
        &mut self,
        state: &ProjectState,
        assets: &dyn AssetSource,
        request: NewCheckpoint,
    ) -> Result<Checkpoint> {
        validate_actor(&request.author)?;
        let name = request.name.trim();
        if name.is_empty() || name.chars().count() > MAX_CHECKPOINT_NAME {
            return Err(HistoryError::invalid(format!(
                "A checkpoint name is 1 to {MAX_CHECKPOINT_NAME} characters."
            ))
            .with_path("name"));
        }
        if request.note.chars().count() > MAX_CHECKPOINT_NOTE {
            return Err(HistoryError::invalid(format!(
                "A checkpoint note is at most {MAX_CHECKPOINT_NOTE} characters."
            ))
            .with_path("note"));
        }
        state.check()?;
        let id = match request.id {
            Some(id) => {
                if !id.is_valid() {
                    return Err(HistoryError::invalid(format!(
                        "`{id}` is not a valid checkpoint ID."
                    ))
                    .with_path("checkpointId"));
                }
                if self.store.get_checkpoint(&id)?.is_some() {
                    return Err(HistoryError::invalid(format!(
                        "Checkpoint `{id}` already exists."
                    ))
                    .with_path("checkpointId"));
                }
                id
            }
            None => CheckpointId::generate(),
        };

        let encoded = encode_state(state)?;
        // Asset bytes first, so a manifest never names content the store
        // does not hold.
        for asset in &state.library.assets {
            let key = BlobKey::for_asset(asset)?;
            if self.store.blob_len(&key)?.is_some() {
                continue;
            }
            let bytes = assets.asset_bytes(asset)?.ok_or_else(|| {
                HistoryError::not_found(format!(
                    "The content of asset `{}` ({}) is missing, so it cannot be saved in a \
                     checkpoint.",
                    asset.name, asset.id
                ))
                .with_path(format!("library.assets.{}", asset.id))
            })?;
            if BlobKey::of(&bytes) != key {
                return Err(HistoryError::integrity(format!(
                    "The content of asset `{}` ({}) does not match its sha256.",
                    asset.name, asset.id
                ))
                .with_path(format!("library.assets.{}.sha256", asset.id)));
            }
            self.store.put_blob(&key, &bytes)?;
        }
        for blob in &encoded.blobs {
            self.store.put_blob(&blob.key, &blob.bytes)?;
        }
        let manifest_blob = encode(&encoded.manifest)?;
        self.store
            .put_blob(&manifest_blob.key, &manifest_blob.bytes)?;

        let changed_artboards = match self.store.list_checkpoints()?.pop() {
            Some(previous) => {
                let previous = self.manifest(&previous)?;
                changed_artboards(&previous, &encoded.manifest)
            }
            None => encoded.manifest.artboards.keys().cloned().collect(),
        };
        let checkpoint = Checkpoint {
            id: id.clone(),
            name: name.to_owned(),
            note: request.note,
            author: request.author,
            created_at: request.created_at,
            generation: state.project.generation,
            document_revision: state.project.document_revision,
            library_revision: state.project.library_revision,
            changed_artboards,
            automatic: request.automatic,
            bytes: 0,
        };
        self.store.put_checkpoint(&CheckpointRecord {
            checkpoint,
            manifest: manifest_blob.key,
        })?;
        self.checkpoint(&id)
    }

    /// Every checkpoint, newest first, with `bytes` counting what each holds
    /// that no other checkpoint shares.
    pub fn list_checkpoints(&self) -> Result<Vec<Checkpoint>> {
        let records = self.store.list_checkpoints()?;
        let bytes = self.exclusive_bytes(&records)?;
        Ok(records
            .into_iter()
            .rev()
            .map(|record| {
                let mut checkpoint = record.checkpoint;
                checkpoint.bytes = bytes.get(&checkpoint.id).copied().unwrap_or(0);
                checkpoint
            })
            .collect())
    }

    /// One checkpoint, with its current exclusive `bytes`.
    pub fn checkpoint(&self, id: &CheckpointId) -> Result<Checkpoint> {
        let records = self.store.list_checkpoints()?;
        let bytes = self.exclusive_bytes(&records)?;
        let record = records
            .into_iter()
            .find(|record| &record.checkpoint.id == id)
            .ok_or_else(|| checkpoint_not_found(id))?;
        let mut checkpoint = record.checkpoint;
        checkpoint.bytes = bytes.get(id).copied().unwrap_or(0);
        Ok(checkpoint)
    }

    /// The checkpoint's whole state, for a read-only preview. The state is
    /// normalized.
    pub fn load_state(&self, id: &CheckpointId) -> Result<ProjectState> {
        let record = self.record(id)?;
        let manifest = self.manifest(&record)?;
        self.state_from(&manifest)
    }

    /// One artboard as it was in the checkpoint.
    pub fn load_artboard(
        &self,
        id: &CheckpointId,
        artboard_id: &ArtboardId,
    ) -> Result<ArtboardSnapshot> {
        let record = self.record(id)?;
        let manifest = self.manifest(&record)?;
        let key = manifest.artboards.get(artboard_id).ok_or_else(|| {
            HistoryError::not_found(format!(
                "Checkpoint `{id}` has no artboard `{artboard_id}`."
            ))
            .with_path("artboardId")
        })?;
        self.decode(key)
    }

    /// The library as it was in the checkpoint.
    pub fn load_library(&self, id: &CheckpointId) -> Result<Library> {
        let record = self.record(id)?;
        let manifest = self.manifest(&record)?;
        self.library_from(&manifest)
    }

    /// The bytes of an asset as a checkpoint or the live project recorded
    /// it, checked against its SHA-256.
    pub fn asset_content(&self, asset: &Asset) -> Result<Vec<u8>> {
        self.blob(&BlobKey::for_asset(asset)?)
    }

    /// The bytes of a stored blob, checked against their key.
    pub fn blob(&self, key: &BlobKey) -> Result<Vec<u8>> {
        let bytes = self.store.get_blob(key)?.ok_or_else(|| {
            HistoryError::integrity(format!("Snapshot content `{key}` is missing."))
        })?;
        if BlobKey::of(&bytes) != *key {
            return Err(HistoryError::integrity(format!(
                "Snapshot content `{key}` does not match its address."
            )));
        }
        Ok(bytes)
    }

    /// Deletes a checkpoint and the content no other checkpoint shares.
    /// Returns the bytes reclaimed.
    pub fn delete_checkpoint(&mut self, id: &CheckpointId) -> Result<u64> {
        let records = self.store.list_checkpoints()?;
        let target = records
            .iter()
            .find(|record| &record.checkpoint.id == id)
            .ok_or_else(|| checkpoint_not_found(id))?;
        let target_keys = self.keys_of(target)?;
        let mut kept = BTreeSet::new();
        for record in records.iter().filter(|record| &record.checkpoint.id != id) {
            kept.extend(self.keys_of(record)?);
        }
        // Remove the record first: a crash part-way leaves unreferenced
        // content, never a checkpoint that names missing content.
        self.store.delete_checkpoint(id)?;
        let mut reclaimed = 0;
        for key in target_keys {
            if kept.contains(&key) {
                continue;
            }
            if let Some(len) = self.store.blob_len(&key)? {
                reclaimed += len;
                self.store.delete_blob(&key)?;
            }
        }
        Ok(reclaimed)
    }

    pub(crate) fn record(&self, id: &CheckpointId) -> Result<CheckpointRecord> {
        self.store
            .get_checkpoint(id)?
            .ok_or_else(|| checkpoint_not_found(id))
    }

    pub(crate) fn manifest(&self, record: &CheckpointRecord) -> Result<Manifest> {
        let manifest: Manifest = self.decode(&record.manifest)?;
        manifest.check_format()?;
        Ok(manifest)
    }

    pub(crate) fn decode<T: DeserializeOwned>(&self, key: &BlobKey) -> Result<T> {
        let bytes = self.store.get_blob(key)?.ok_or_else(|| {
            HistoryError::integrity(format!("Snapshot content `{key}` is missing."))
        })?;
        decode(key, &bytes)
    }

    pub(crate) fn library_from(&self, manifest: &Manifest) -> Result<Library> {
        let collections = manifest
            .collections
            .values()
            .map(|key| self.decode::<VariableCollection>(key))
            .collect::<Result<Vec<_>>>()?;
        let variables = manifest
            .variables
            .values()
            .map(|key| self.decode::<Variable>(key))
            .collect::<Result<Vec<_>>>()?;
        let components = manifest
            .components
            .values()
            .map(|key| self.decode::<ComponentDefinition>(key))
            .collect::<Result<Vec<_>>>()?;
        let mut assets = Vec::with_capacity(manifest.assets.len());
        for entry in manifest.assets.values() {
            let asset: Asset = self.decode(&entry.meta)?;
            if self.store.blob_len(&entry.content)?.is_none() {
                return Err(HistoryError::integrity(format!(
                    "The content of asset `{}` ({}) is missing from the checkpoint.",
                    asset.name, asset.id
                )));
            }
            assets.push(asset);
        }
        Ok(Library {
            revision: manifest.library_revision,
            collections,
            variables,
            components,
            assets,
        })
    }

    pub(crate) fn state_from(&self, manifest: &Manifest) -> Result<ProjectState> {
        let project: Project = self.decode(&manifest.project)?;
        let pages: Vec<Page> = self.decode(&manifest.pages)?;
        let artboards = manifest
            .artboards
            .values()
            .map(|key| self.decode::<ArtboardSnapshot>(key))
            .collect::<Result<Vec<_>>>()?;
        let library = self.library_from(manifest)?;
        let policy: Policy = self.decode(&manifest.policy)?;
        let exceptions: Vec<PolicyException> = self.decode(&manifest.exceptions)?;
        Ok(ProjectState {
            project,
            pages,
            artboards,
            library,
            policy,
            exceptions,
        }
        .normalized())
    }

    fn keys_of(&self, record: &CheckpointRecord) -> Result<BTreeSet<BlobKey>> {
        let mut keys = self.manifest(record)?.blob_keys();
        keys.insert(record.manifest.clone());
        Ok(keys)
    }

    fn exclusive_bytes(&self, records: &[CheckpointRecord]) -> Result<BTreeMap<CheckpointId, u64>> {
        let mut sets = Vec::with_capacity(records.len());
        let mut counts: BTreeMap<BlobKey, usize> = BTreeMap::new();
        for record in records {
            let keys = self.keys_of(record)?;
            for key in &keys {
                *counts.entry(key.clone()).or_default() += 1;
            }
            sets.push(keys);
        }
        let mut bytes = BTreeMap::new();
        for (record, keys) in records.iter().zip(&sets) {
            let mut total = 0;
            for key in keys {
                if counts.get(key).copied() == Some(1) {
                    total += self.store.blob_len(key)?.unwrap_or(0);
                }
            }
            bytes.insert(record.checkpoint.id.clone(), total);
        }
        Ok(bytes)
    }
}

pub(crate) fn checkpoint_not_found(id: &CheckpointId) -> HistoryError {
    HistoryError::not_found(format!("No checkpoint `{id}`."))
        .with_path("checkpointId")
        .with_next_action("List checkpoints to see the ones that exist.")
}

/// Artboards added, changed or removed between two manifests, sorted.
fn changed_artboards(previous: &Manifest, next: &Manifest) -> Vec<ArtboardId> {
    let mut ids: Vec<ArtboardId> = previous
        .artboards
        .keys()
        .chain(next.artboards.keys())
        .filter(|id| previous.artboards.get(*id) != next.artboards.get(*id))
        .cloned()
        .collect();
    ids.sort();
    ids.dedup();
    ids
}
