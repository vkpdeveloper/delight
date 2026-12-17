//! Content-addressed snapshots: blob keys, encoding and checkpoint
//! manifests.
//!
//! A checkpoint is a [`Manifest`]: a small map from each part of the project
//! to the key of an immutable blob holding that part. Parts are the project
//! settings, the page list, each artboard with its nodes, each collection,
//! variable and component definition, each asset's record and content, the
//! policy and the exceptions. A part that did not change between two
//! checkpoints has the same key in both and is stored once.

use crate::error::{HistoryError, Result};
use crate::hash::{is_sha256_hex, sha256_hex};
use crate::state::ProjectState;
use delight_protocol::{
    ArtboardId, Asset, AssetId, CollectionId, ComponentId, Revision, VariableId,
};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt;

/// The address of a stored blob: the lowercase hex SHA-256 of its bytes.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct BlobKey(pub String);

impl BlobKey {
    /// The key of some bytes.
    pub fn of(bytes: &[u8]) -> Self {
        Self(sha256_hex(bytes))
    }

    /// The key of an asset's content, which is its recorded SHA-256.
    pub fn for_asset(asset: &Asset) -> Result<Self> {
        let key = Self(asset.sha256.clone());
        if key.is_valid() {
            Ok(key)
        } else {
            Err(HistoryError::invalid(format!(
                "Asset `{}` has a malformed sha256; expected 64 lowercase hex characters.",
                asset.id
            ))
            .with_path(format!("library.assets.{}.sha256", asset.id)))
        }
    }

    pub fn is_valid(&self) -> bool {
        is_sha256_hex(&self.0)
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl fmt::Display for BlobKey {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(&self.0)
    }
}

/// Encoded bytes and their key.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Blob {
    pub key: BlobKey,
    pub bytes: Vec<u8>,
}

/// Encodes a value as JSON. Every map in the contracts is ordered, so equal
/// values always give equal bytes and therefore equal keys.
pub fn encode<T: Serialize>(value: &T) -> Result<Blob> {
    let bytes = serde_json::to_vec(value)
        .map_err(|error| HistoryError::internal(format!("Could not encode a snapshot: {error}")))?;
    Ok(Blob {
        key: BlobKey::of(&bytes),
        bytes,
    })
}

/// Decodes a blob after checking that its bytes still match its key.
pub fn decode<T: DeserializeOwned>(key: &BlobKey, bytes: &[u8]) -> Result<T> {
    if BlobKey::of(bytes) != *key {
        return Err(HistoryError::integrity(format!(
            "Snapshot content `{key}` does not match its address."
        )));
    }
    serde_json::from_slice(bytes).map_err(|error| {
        HistoryError::integrity(format!("Snapshot content `{key}` is unreadable: {error}"))
    })
}

/// Version of the manifest layout.
pub const MANIFEST_FORMAT: u32 = 1;

/// Where one asset's record and content are stored.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssetEntry {
    /// The [`Asset`] record.
    pub meta: BlobKey,
    /// The raw bytes; the key is the asset's own SHA-256.
    pub content: BlobKey,
}

/// The immutable contents of one checkpoint.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub format: u32,
    /// The [`delight_protocol::Project`] record.
    pub project: BlobKey,
    /// Every page, in order.
    pub pages: BlobKey,
    /// Each artboard with its nodes, as an
    /// [`crate::state::ArtboardSnapshot`].
    pub artboards: BTreeMap<ArtboardId, BlobKey>,
    pub library_revision: Revision,
    pub collections: BTreeMap<CollectionId, BlobKey>,
    pub variables: BTreeMap<VariableId, BlobKey>,
    pub components: BTreeMap<ComponentId, BlobKey>,
    pub assets: BTreeMap<AssetId, AssetEntry>,
    pub policy: BlobKey,
    pub exceptions: BlobKey,
}

impl Manifest {
    /// Every blob the manifest refers to, asset content included.
    pub fn blob_keys(&self) -> BTreeSet<BlobKey> {
        let mut keys = BTreeSet::new();
        keys.insert(self.project.clone());
        keys.insert(self.pages.clone());
        keys.insert(self.policy.clone());
        keys.insert(self.exceptions.clone());
        keys.extend(self.artboards.values().cloned());
        keys.extend(self.collections.values().cloned());
        keys.extend(self.variables.values().cloned());
        keys.extend(self.components.values().cloned());
        for entry in self.assets.values() {
            keys.insert(entry.meta.clone());
            keys.insert(entry.content.clone());
        }
        keys
    }

    pub(crate) fn check_format(&self) -> Result<()> {
        if self.format > MANIFEST_FORMAT {
            return Err(HistoryError::new(
                delight_protocol::ErrorCode::NewerFormat,
                format!(
                    "This checkpoint was saved by a newer Delight (manifest format {}).",
                    self.format
                ),
            ));
        }
        Ok(())
    }
}

/// A state split into blobs: the manifest and the blobs it names. Asset
/// content is not included; it is addressed by each asset's own SHA-256.
pub(crate) struct Encoded {
    pub manifest: Manifest,
    pub blobs: Vec<Blob>,
}

impl Encoded {
    /// The encoded bytes of a blob of this state, if it has one.
    pub fn bytes(&self, key: &BlobKey) -> Option<&[u8]> {
        self.blobs
            .iter()
            .find(|blob| &blob.key == key)
            .map(|blob| blob.bytes.as_slice())
    }
}

pub(crate) fn encode_state(state: &ProjectState) -> Result<Encoded> {
    let mut blobs = Vec::new();
    let project = push(&mut blobs, &state.project)?;
    let mut pages = state.pages.clone();
    pages.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));
    let pages = push(&mut blobs, &pages)?;
    let mut artboards = BTreeMap::new();
    for snapshot in &state.artboards {
        let key = if snapshot.nodes.is_sorted_by(|a, b| a.id <= b.id) {
            push(&mut blobs, snapshot)?
        } else {
            let mut sorted = snapshot.clone();
            sorted.nodes.sort_by(|a, b| a.id.cmp(&b.id));
            push(&mut blobs, &sorted)?
        };
        artboards.insert(snapshot.artboard.id.clone(), key);
    }
    let mut collections = BTreeMap::new();
    for collection in &state.library.collections {
        collections.insert(collection.id.clone(), push(&mut blobs, collection)?);
    }
    let mut variables = BTreeMap::new();
    for variable in &state.library.variables {
        variables.insert(variable.id.clone(), push(&mut blobs, variable)?);
    }
    let mut components = BTreeMap::new();
    for component in &state.library.components {
        components.insert(component.id.clone(), push(&mut blobs, component)?);
    }
    let mut assets = BTreeMap::new();
    for asset in &state.library.assets {
        let entry = AssetEntry {
            meta: push(&mut blobs, asset)?,
            content: BlobKey::for_asset(asset)?,
        };
        assets.insert(asset.id.clone(), entry);
    }
    let policy = push(&mut blobs, &state.policy)?;
    let mut exceptions = state.exceptions.clone();
    exceptions.sort_by(|a, b| a.id.cmp(&b.id));
    let exceptions = push(&mut blobs, &exceptions)?;
    Ok(Encoded {
        manifest: Manifest {
            format: MANIFEST_FORMAT,
            project,
            pages,
            artboards,
            library_revision: state.library.revision,
            collections,
            variables,
            components,
            assets,
            policy,
            exceptions,
        },
        blobs,
    })
}

fn push<T: Serialize>(blobs: &mut Vec<Blob>, value: &T) -> Result<BlobKey> {
    let blob = encode(value)?;
    let key = blob.key.clone();
    blobs.push(blob);
    Ok(key)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn equal_values_share_a_key() {
        let a = encode(&["one", "two"]).unwrap();
        let b = encode(&["one", "two"]).unwrap();
        let c = encode(&["two", "one"]).unwrap();
        assert_eq!(a.key, b.key);
        assert_ne!(a.key, c.key);
        assert!(a.key.is_valid());
    }

    #[test]
    fn decode_rejects_tampered_bytes() {
        let blob = encode(&[1, 2, 3]).unwrap();
        let decoded: Vec<i32> = decode(&blob.key, &blob.bytes).unwrap();
        assert_eq!(decoded, [1, 2, 3]);
        let error = decode::<Vec<i32>>(&blob.key, b"[1,2,4]").unwrap_err();
        assert_eq!(error.code(), delight_protocol::ErrorCode::IntegrityFailed);
    }
}
