//! Comparing two versions: the live state or a checkpoint.

use crate::History;
use crate::error::{HistoryError, Result};
use crate::manifest::{BlobKey, Encoded, Manifest, decode, encode_state};
use crate::state::{ArtboardSnapshot, ProjectState};
use crate::store::SnapshotStore;
use delight_protocol::{ArtboardChange, ArtboardChangeKind, ArtboardId, Comparison, VersionRef};
use std::collections::{BTreeMap, BTreeSet};

/// One side of a comparison.
pub(crate) struct Side {
    pub manifest: Manifest,
    /// For the live state, its encoded blobs; a checkpoint's are in the
    /// store.
    live: Option<Encoded>,
}

impl<S: SnapshotStore> History<S> {
    /// Compares two versions. Either side may be [`VersionRef::Current`],
    /// which is `current`. Lists artboards added, removed, changed or only
    /// moved, and the component definitions and variables that differ.
    pub fn compare(
        &self,
        from: &VersionRef,
        to: &VersionRef,
        current: &ProjectState,
    ) -> Result<Comparison> {
        let old = self.side(from, current)?;
        let new = self.side(to, current)?;
        let mut artboards = Vec::new();
        let ids: BTreeSet<&ArtboardId> = old
            .manifest
            .artboards
            .keys()
            .chain(new.manifest.artboards.keys())
            .collect();
        for id in ids {
            let change = match (
                old.manifest.artboards.get(id),
                new.manifest.artboards.get(id),
            ) {
                (Some(before), Some(after)) if before == after => continue,
                (Some(before), Some(after)) => {
                    let before = self.artboard_of(&old, before)?;
                    let after = self.artboard_of(&new, after)?;
                    let kind = if only_moved(&before, &after) {
                        ArtboardChangeKind::Moved
                    } else {
                        ArtboardChangeKind::Changed
                    };
                    change_of(&after, kind)
                }
                (Some(before), None) => change_of(
                    &self.artboard_of(&old, before)?,
                    ArtboardChangeKind::Removed,
                ),
                (None, Some(after)) => {
                    change_of(&self.artboard_of(&new, after)?, ArtboardChangeKind::Added)
                }
                (None, None) => continue,
            };
            artboards.push(change);
        }
        Ok(Comparison {
            from: from.clone(),
            to: to.clone(),
            artboards,
            components: changed_keys(&old.manifest.components, &new.manifest.components),
            variables: changed_keys(&old.manifest.variables, &new.manifest.variables),
        })
    }

    pub(crate) fn side(&self, version: &VersionRef, current: &ProjectState) -> Result<Side> {
        match version {
            VersionRef::Current => {
                let encoded = encode_state(current)?;
                Ok(Side {
                    manifest: encoded.manifest.clone(),
                    live: Some(encoded),
                })
            }
            VersionRef::Checkpoint(version) => {
                let record = self.record(&version.checkpoint_id)?;
                Ok(Side {
                    manifest: self.manifest(&record)?,
                    live: None,
                })
            }
        }
    }

    fn artboard_of(&self, side: &Side, key: &BlobKey) -> Result<ArtboardSnapshot> {
        match side.live.as_ref().and_then(|encoded| encoded.bytes(key)) {
            Some(bytes) => decode(key, bytes),
            None if side.live.is_some() => Err(HistoryError::internal(format!(
                "The live state has no content `{key}`."
            ))),
            None => self.decode(key),
        }
    }
}

fn change_of(snapshot: &ArtboardSnapshot, change: ArtboardChangeKind) -> ArtboardChange {
    ArtboardChange {
        artboard_id: snapshot.artboard.id.clone(),
        name: snapshot.artboard.name.clone(),
        page_id: snapshot.artboard.page_id.clone(),
        change,
    }
}

/// Whether only the artboard's place changed: its page, position or order.
fn only_moved(before: &ArtboardSnapshot, after: &ArtboardSnapshot) -> bool {
    let a = &before.artboard;
    let b = &after.artboard;
    let placed_elsewhere = a.page_id != b.page_id || a.x != b.x || a.y != b.y || a.order != b.order;
    if !placed_elsewhere || before.nodes != after.nodes {
        return false;
    }
    let mut same_place = b.clone();
    same_place.page_id = a.page_id.clone();
    same_place.x = a.x;
    same_place.y = a.y;
    same_place.order = a.order.clone();
    same_place.revision = a.revision;
    same_place.last_edited_by = a.last_edited_by.clone();
    same_place == *a
}

/// Keys whose blob differs between two maps (added, removed or changed),
/// sorted.
pub(crate) fn changed_keys<K: Ord + Clone>(
    before: &BTreeMap<K, BlobKey>,
    after: &BTreeMap<K, BlobKey>,
) -> Vec<K> {
    let keys: BTreeSet<&K> = before
        .keys()
        .chain(after.keys())
        .filter(|key| before.get(*key) != after.get(*key))
        .collect();
    keys.into_iter().cloned().collect()
}
