//! Checkpoints: manifests of immutable, content-addressed snapshots.
//!
//! A checkpoint stores one snapshot per artboard (the artboard with its
//! nodes), one per library record, and one each for the page list, the
//! policy and the rule exceptions, plus a manifest that lists them by hash.
//! Snapshots are keyed by the SHA-256 of their bytes, so content that did
//! not change since an earlier checkpoint is reused, not copied. Asset and
//! font content is kept alive by reference to `blobs`, never duplicated.

use crate::commit::{check_id, upsert_actor};
use crate::error::{Result, StoreError};
use crate::hash::sha256_hex;
use crate::{Store, from_sql_int, to_sql_int};
use delight_protocol::sync::ArtboardSnapshot;
use delight_protocol::{
    Actor, ArtboardId, Checkpoint, CheckpointId, ErrorCode, FORMAT_VERSION, Library, Page, Policy,
    PolicyException, Project, ProjectId,
};
use rusqlite::{Connection, OptionalExtension, TransactionBehavior, params};
use serde::de::DeserializeOwned;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

/// What to record for a new checkpoint. Revisions, changed artboards and
/// bytes are filled in by the store.
#[derive(Clone, Debug, PartialEq)]
pub struct NewCheckpoint {
    pub id: CheckpointId,
    pub name: String,
    pub note: String,
    pub author: Actor,
    pub created_at: String,
    /// Made by the runtime, for example before a restore.
    pub automatic: bool,
}

/// The whole project as a checkpoint recorded it.
#[derive(Clone, Debug, PartialEq)]
pub struct CheckpointState {
    pub checkpoint: Checkpoint,
    pub project: Project,
    pub pages: Vec<Page>,
    pub artboards: Vec<ArtboardSnapshot>,
    pub library: Library,
    pub policy: Policy,
    pub exceptions: Vec<PolicyException>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ManifestEntry {
    id: String,
    hash: String,
}

/// The list of snapshots one checkpoint is made of.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Manifest {
    format_version: u32,
    checkpoint_id: String,
    project: ManifestProject,
    pages: String,
    policy: String,
    exceptions: String,
    artboards: Vec<ManifestEntry>,
    collections: Vec<ManifestEntry>,
    variables: Vec<ManifestEntry>,
    components: Vec<ManifestEntry>,
    assets: Vec<ManifestEntry>,
    /// Content hashes of embedded asset and font files.
    blobs: Vec<String>,
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct ManifestProject {
    id: String,
    name: String,
    generation: u64,
    document_revision: u64,
    library_revision: u64,
    created_at: String,
    updated_at: String,
}

/// Snapshot kinds, as stored in `snapshots.kind` and `checkpoint_refs.kind`.
const ARTBOARD: &str = "artboard";
const COLLECTION: &str = "collection";
const VARIABLE: &str = "variable";
const COMPONENT: &str = "component";
const ASSET: &str = "asset";
const PAGES: &str = "pages";
const POLICY: &str = "policy";
const EXCEPTIONS: &str = "exceptions";
const MANIFEST: &str = "manifest";
const BLOB: &str = "blob";

/// Snapshots only this checkpoint refers to.
const RECLAIMABLE_SNAPSHOTS: &str = "
SELECT s.hash, s.bytes FROM snapshots AS s
WHERE s.hash IN (SELECT hash FROM checkpoint_refs WHERE checkpoint_id = ?1 AND kind <> 'blob')
  AND NOT EXISTS (
      SELECT 1 FROM checkpoint_refs AS o
      WHERE o.hash = s.hash AND o.kind <> 'blob' AND o.checkpoint_id <> ?1)";

/// Asset content only this checkpoint keeps alive.
const RECLAIMABLE_BLOBS: &str = "
SELECT b.sha256, b.bytes FROM blobs AS b
WHERE b.sha256 IN (SELECT hash FROM checkpoint_refs WHERE checkpoint_id = ?1 AND kind = 'blob')
  AND NOT EXISTS (
      SELECT 1 FROM checkpoint_refs AS o
      WHERE o.hash = b.sha256 AND o.kind = 'blob' AND o.checkpoint_id <> ?1)
  AND NOT EXISTS (SELECT 1 FROM assets AS a WHERE a.sha256 = b.sha256)";

/// Builds snapshots inside one transaction and counts the bytes it adds.
struct Builder<'a> {
    conn: &'a Connection,
    checkpoint_id: &'a str,
    new_bytes: u64,
}

impl Builder<'_> {
    /// Stores `data` as a snapshot unless an identical one exists, and
    /// records that this checkpoint refers to it.
    fn put(&mut self, kind: &str, data: &[u8]) -> Result<String> {
        let hash = sha256_hex(data);
        let bytes = data.len() as u64;
        let inserted = self
            .conn
            .prepare_cached(
                "INSERT INTO snapshots (hash, kind, bytes, data) VALUES (?1, ?2, ?3, ?4)
                 ON CONFLICT (hash) DO NOTHING",
            )?
            .execute(params![hash, kind, to_sql_int(bytes)?, data])?;
        if inserted > 0 {
            self.new_bytes += bytes;
        }
        self.refer(kind, &hash)?;
        Ok(hash)
    }

    fn refer(&self, kind: &str, hash: &str) -> Result<()> {
        self.conn
            .prepare_cached(
                "INSERT INTO checkpoint_refs (checkpoint_id, kind, hash) VALUES (?1, ?2, ?3)
                 ON CONFLICT DO NOTHING",
            )?
            .execute(params![self.checkpoint_id, kind, hash])?;
        Ok(())
    }

    /// One snapshot per row of `sql`, which selects `id, body`.
    fn records(&mut self, kind: &str, sql: &str) -> Result<Vec<ManifestEntry>> {
        let rows = id_bodies(self.conn, sql)?;
        rows.into_iter()
            .map(|(id, body)| {
                let hash = self.put(kind, body.as_bytes())?;
                Ok::<_, StoreError>(ManifestEntry { id, hash })
            })
            .collect()
    }

    /// The snapshot of every artboard. An artboard no commit touched since
    /// the last checkpoint reuses its cached snapshot without rereading its
    /// nodes.
    fn artboards(&mut self) -> Result<Vec<ManifestEntry>> {
        let rows = id_bodies(
            self.conn,
            "SELECT a.id, a.body FROM artboards AS a
             LEFT JOIN pages AS p ON p.id = a.page_id
             ORDER BY p.ord, a.page_id, a.ord, a.id",
        )?;
        let mut entries = Vec::with_capacity(rows.len());
        for (id, body) in rows {
            let cached: Option<String> = self
                .conn
                .prepare_cached(
                    "SELECT c.hash FROM artboard_snapshot_cache AS c
                     JOIN snapshots AS s ON s.hash = c.hash
                     WHERE c.artboard_id = ?1",
                )?
                .query_row([&id], |row| row.get(0))
                .optional()?;
            let hash = match cached {
                Some(hash) => {
                    self.refer(ARTBOARD, &hash)?;
                    hash
                }
                None => {
                    let data = artboard_snapshot_json(self.conn, &id, &body)?;
                    let hash = self.put(ARTBOARD, data.as_bytes())?;
                    self.conn
                        .prepare_cached(
                            "INSERT INTO artboard_snapshot_cache (artboard_id, hash) VALUES (?1, ?2)
                             ON CONFLICT (artboard_id) DO UPDATE SET hash = excluded.hash",
                        )?
                        .execute(params![id, hash])?;
                    hash
                }
            };
            entries.push(ManifestEntry { id, hash });
        }
        Ok(entries)
    }
}

/// `{"artboard": …, "nodes": [… by ID]}`, the JSON of an
/// [`ArtboardSnapshot`], built from the stored bodies without decoding them.
fn artboard_snapshot_json(conn: &Connection, artboard_id: &str, body: &str) -> Result<String> {
    let mut stmt =
        conn.prepare_cached("SELECT body FROM nodes WHERE artboard_id = ?1 ORDER BY id")?;
    let nodes = stmt
        .query_map([artboard_id], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let mut json = String::with_capacity(
        body.len() + nodes.iter().map(|node| node.len() + 1).sum::<usize>() + 24,
    );
    json.push_str("{\"artboard\":");
    json.push_str(body);
    json.push_str(",\"nodes\":[");
    for (index, node) in nodes.iter().enumerate() {
        if index > 0 {
            json.push(',');
        }
        json.push_str(node);
    }
    json.push_str("]}");
    Ok(json)
}

fn id_bodies(conn: &Connection, sql: &str) -> Result<Vec<(String, String)>> {
    let mut stmt = conn.prepare_cached(sql)?;
    let rows = stmt
        .query_map([], |row| Ok((row.get(0)?, row.get(1)?)))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(rows)
}

/// A JSON array of the bodies `sql` selects, in order.
fn body_array(conn: &Connection, sql: &str) -> Result<String> {
    let mut stmt = conn.prepare_cached(sql)?;
    let bodies = stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(format!("[{}]", bodies.join(",")))
}

fn snapshot_data(conn: &Connection, hash: &str) -> Result<Vec<u8>> {
    conn.prepare_cached("SELECT data FROM snapshots WHERE hash = ?1")?
        .query_row([hash], |row| row.get(0))
        .optional()?
        .ok_or_else(|| {
            StoreError::new(
                ErrorCode::IntegrityFailed,
                format!("checkpoint snapshot {hash} is missing"),
            )
        })
}

fn snapshot<T: DeserializeOwned>(conn: &Connection, hash: &str) -> Result<T> {
    Ok(serde_json::from_slice(&snapshot_data(conn, hash)?)?)
}

fn snapshots<T: DeserializeOwned>(conn: &Connection, entries: &[ManifestEntry]) -> Result<Vec<T>> {
    entries
        .iter()
        .map(|entry| snapshot(conn, &entry.hash))
        .collect()
}

fn not_found(id: &CheckpointId) -> StoreError {
    StoreError::new(
        ErrorCode::NotFound,
        format!("checkpoint `{id}` does not exist"),
    )
}

/// Sums the second column and collects the first.
fn hashes_and_bytes(
    conn: &Connection,
    sql: &str,
    checkpoint_id: &str,
) -> Result<(Vec<String>, u64)> {
    let mut stmt = conn.prepare_cached(sql)?;
    let rows = stmt
        .query_map([checkpoint_id], |row| {
            Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
        })?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let bytes: u64 = rows.iter().map(|(_, bytes)| from_sql_int(*bytes)).sum();
    Ok((rows.into_iter().map(|(hash, _)| hash).collect(), bytes))
}

impl Store {
    /// Records a checkpoint of the current state.
    ///
    /// Unchanged artboards and library records reuse the snapshots earlier
    /// checkpoints stored. The returned checkpoint's `bytes` is what this
    /// checkpoint added to the file; `changed_artboards` lists artboards
    /// added, removed or changed since the previous checkpoint.
    pub fn create_checkpoint(&mut self, new: &NewCheckpoint) -> Result<Checkpoint> {
        check_id(CheckpointId::PREFIX, new.id.as_str())?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let exists: bool = tx
            .prepare_cached("SELECT EXISTS (SELECT 1 FROM checkpoints WHERE id = ?1)")?
            .query_row([new.id.as_str()], |row| row.get(0))?;
        if exists {
            return Err(StoreError::new(
                ErrorCode::Conflict,
                format!("checkpoint `{}` already exists", new.id),
            ));
        }
        let project = tx
            .query_row(
                "SELECT id, name, generation, document_revision, library_revision,
                        created_at, updated_at
                 FROM project WHERE singleton = 1",
                [],
                |row| {
                    Ok(ManifestProject {
                        id: row.get(0)?,
                        name: row.get(1)?,
                        generation: from_sql_int(row.get(2)?),
                        document_revision: from_sql_int(row.get(3)?),
                        library_revision: from_sql_int(row.get(4)?),
                        created_at: row.get(5)?,
                        updated_at: row.get(6)?,
                    })
                },
            )
            .optional()?
            .ok_or_else(|| {
                StoreError::new(
                    ErrorCode::ProjectNotOpen,
                    "this file does not hold a project yet",
                )
            })?;

        let previous: Option<String> = tx
            .query_row(
                "SELECT manifest FROM checkpoints ORDER BY seq DESC LIMIT 1",
                [],
                |row| row.get(0),
            )
            .optional()?;
        let previous: Option<Manifest> = previous.map(|hash| snapshot(&tx, &hash)).transpose()?;

        let mut builder = Builder {
            conn: &tx,
            checkpoint_id: new.id.as_str(),
            new_bytes: 0,
        };
        let artboards = builder.artboards()?;
        let collections = builder.records(
            COLLECTION,
            "SELECT id, body FROM collections ORDER BY ord, id",
        )?;
        let variables = builder.records(
            VARIABLE,
            "SELECT id, body FROM variables ORDER BY collection_id, name, id",
        )?;
        let components = builder.records(
            COMPONENT,
            "SELECT id, body FROM components ORDER BY name, id",
        )?;
        let assets = builder.records(ASSET, "SELECT id, body FROM assets ORDER BY id")?;
        let pages = body_array(&tx, "SELECT body FROM pages ORDER BY ord, id")?;
        let pages = builder.put(PAGES, pages.as_bytes())?;
        let policy = serde_json::to_vec(&read_policy(&tx)?)?;
        let policy = builder.put(POLICY, &policy)?;
        let exceptions = body_array(&tx, "SELECT body FROM exceptions ORDER BY rule, id")?;
        let exceptions = builder.put(EXCEPTIONS, exceptions.as_bytes())?;
        let mut stmt = tx.prepare_cached(
            "SELECT DISTINCT a.sha256 FROM assets AS a JOIN blobs AS b ON b.sha256 = a.sha256
             WHERE a.embedded = 1 ORDER BY a.sha256",
        )?;
        let blobs = stmt
            .query_map([], |row| row.get::<_, String>(0))?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        drop(stmt);
        for blob in &blobs {
            builder.refer(BLOB, blob)?;
        }

        let changed_artboards = changed_artboards(previous.as_ref(), &artboards);
        let manifest = Manifest {
            format_version: FORMAT_VERSION,
            checkpoint_id: new.id.as_str().to_owned(),
            project,
            pages,
            policy,
            exceptions,
            artboards,
            collections,
            variables,
            components,
            assets,
            blobs,
        };
        let manifest_hash = builder.put(MANIFEST, &serde_json::to_vec(&manifest)?)?;
        let bytes = builder.new_bytes;

        let checkpoint = Checkpoint {
            id: new.id.clone(),
            name: new.name.clone(),
            note: new.note.clone(),
            author: new.author.clone(),
            created_at: new.created_at.clone(),
            generation: manifest.project.generation,
            document_revision: manifest.project.document_revision,
            library_revision: manifest.project.library_revision,
            changed_artboards,
            automatic: new.automatic,
            bytes,
        };
        upsert_actor(&tx, &new.author)?;
        tx.prepare_cached(
            "INSERT INTO checkpoints (id, manifest, created_at, body) VALUES (?1, ?2, ?3, ?4)",
        )?
        .execute(params![
            new.id.as_str(),
            manifest_hash,
            new.created_at,
            serde_json::to_string(&checkpoint)?,
        ])?;
        tx.commit()?;
        Ok(checkpoint)
    }

    /// Every checkpoint, oldest first.
    pub fn checkpoints(&self) -> Result<Vec<Checkpoint>> {
        self.bodies("SELECT body FROM checkpoints ORDER BY seq", [])
    }

    pub fn checkpoint(&self, id: &CheckpointId) -> Result<Option<Checkpoint>> {
        Ok(self
            .bodies::<Checkpoint, _>("SELECT body FROM checkpoints WHERE id = ?1", [id.as_str()])?
            .into_iter()
            .next())
    }

    fn manifest(&self, id: &CheckpointId) -> Result<(Checkpoint, Manifest)> {
        let row: Option<(String, String)> = self
            .conn
            .prepare_cached("SELECT manifest, body FROM checkpoints WHERE id = ?1")?
            .query_row([id.as_str()], |row| Ok((row.get(0)?, row.get(1)?)))
            .optional()?;
        let (hash, body) = row.ok_or_else(|| not_found(id))?;
        Ok((serde_json::from_str(&body)?, snapshot(&self.conn, &hash)?))
    }

    /// Reads back everything a checkpoint recorded.
    pub fn load_checkpoint(&self, id: &CheckpointId) -> Result<CheckpointState> {
        let (checkpoint, manifest) = self.manifest(id)?;
        let conn = &self.conn;
        let project = Project {
            id: ProjectId(manifest.project.id.clone()),
            name: manifest.project.name.clone(),
            format_version: manifest.format_version,
            generation: manifest.project.generation,
            document_revision: manifest.project.document_revision,
            library_revision: manifest.project.library_revision,
            created_at: manifest.project.created_at.clone(),
            updated_at: manifest.project.updated_at.clone(),
        };
        Ok(CheckpointState {
            checkpoint,
            pages: snapshot(conn, &manifest.pages)?,
            artboards: snapshots(conn, &manifest.artboards)?,
            library: Library {
                revision: manifest.project.library_revision,
                collections: snapshots(conn, &manifest.collections)?,
                variables: snapshots(conn, &manifest.variables)?,
                components: snapshots(conn, &manifest.components)?,
                assets: snapshots(conn, &manifest.assets)?,
            },
            policy: snapshot(conn, &manifest.policy)?,
            exceptions: snapshot(conn, &manifest.exceptions)?,
            project,
        })
    }

    /// One artboard and its nodes as a checkpoint recorded them.
    pub fn checkpoint_artboard(
        &self,
        id: &CheckpointId,
        artboard_id: &ArtboardId,
    ) -> Result<Option<ArtboardSnapshot>> {
        let (_, manifest) = self.manifest(id)?;
        manifest
            .artboards
            .iter()
            .find(|entry| entry.id == artboard_id.as_str())
            .map(|entry| snapshot(&self.conn, &entry.hash))
            .transpose()
    }

    /// Bytes that deleting this checkpoint would free: snapshots and asset
    /// content no other checkpoint and no live asset uses.
    pub fn reclaimable_bytes(&self, id: &CheckpointId) -> Result<u64> {
        self.manifest(id)?;
        let (_, snapshots) = hashes_and_bytes(&self.conn, RECLAIMABLE_SNAPSHOTS, id.as_str())?;
        let (_, blobs) = hashes_and_bytes(&self.conn, RECLAIMABLE_BLOBS, id.as_str())?;
        Ok(snapshots + blobs)
    }

    /// Deletes a checkpoint and what only it kept alive. Returns the bytes
    /// freed inside the file; the file itself shrinks only when SQLite reuses
    /// or vacuums the free pages.
    pub fn delete_checkpoint(&mut self, id: &CheckpointId) -> Result<u64> {
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let exists: bool = tx
            .prepare_cached("SELECT EXISTS (SELECT 1 FROM checkpoints WHERE id = ?1)")?
            .query_row([id.as_str()], |row| row.get(0))?;
        if !exists {
            return Err(not_found(id));
        }
        let (snapshot_hashes, snapshot_bytes) =
            hashes_and_bytes(&tx, RECLAIMABLE_SNAPSHOTS, id.as_str())?;
        let (blob_hashes, blob_bytes) = hashes_and_bytes(&tx, RECLAIMABLE_BLOBS, id.as_str())?;
        tx.prepare_cached("DELETE FROM checkpoint_refs WHERE checkpoint_id = ?1")?
            .execute([id.as_str()])?;
        tx.prepare_cached("DELETE FROM checkpoints WHERE id = ?1")?
            .execute([id.as_str()])?;
        for hash in &snapshot_hashes {
            tx.prepare_cached("DELETE FROM snapshots WHERE hash = ?1")?
                .execute([hash])?;
            tx.prepare_cached("DELETE FROM artboard_snapshot_cache WHERE hash = ?1")?
                .execute([hash])?;
        }
        for hash in &blob_hashes {
            tx.prepare_cached("DELETE FROM blobs WHERE sha256 = ?1")?
                .execute([hash])?;
        }
        tx.commit()?;
        Ok(snapshot_bytes + blob_bytes)
    }

    /// Removes asset content no live asset and no checkpoint uses, and
    /// snapshots no checkpoint uses. Returns the bytes freed inside the file.
    pub fn collect_garbage(&mut self) -> Result<u64> {
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let blobs: i64 = tx.query_row(
            "SELECT COALESCE(SUM(b.bytes), 0) FROM blobs AS b
             WHERE NOT EXISTS (SELECT 1 FROM assets AS a WHERE a.sha256 = b.sha256)
               AND NOT EXISTS (SELECT 1 FROM checkpoint_refs AS r
                               WHERE r.hash = b.sha256 AND r.kind = 'blob')",
            [],
            |row| row.get(0),
        )?;
        tx.execute(
            "DELETE FROM blobs
             WHERE NOT EXISTS (SELECT 1 FROM assets AS a WHERE a.sha256 = blobs.sha256)
               AND NOT EXISTS (SELECT 1 FROM checkpoint_refs AS r
                               WHERE r.hash = blobs.sha256 AND r.kind = 'blob')",
            [],
        )?;
        let snapshots: i64 = tx.query_row(
            "SELECT COALESCE(SUM(s.bytes), 0) FROM snapshots AS s
             WHERE NOT EXISTS (SELECT 1 FROM checkpoint_refs AS r
                               WHERE r.hash = s.hash AND r.kind <> 'blob')",
            [],
            |row| row.get(0),
        )?;
        tx.execute(
            "DELETE FROM snapshots
             WHERE NOT EXISTS (SELECT 1 FROM checkpoint_refs AS r
                               WHERE r.hash = snapshots.hash AND r.kind <> 'blob')",
            [],
        )?;
        tx.execute(
            "DELETE FROM artboard_snapshot_cache
             WHERE NOT EXISTS (SELECT 1 FROM snapshots AS s
                               WHERE s.hash = artboard_snapshot_cache.hash)",
            [],
        )?;
        tx.commit()?;
        Ok(from_sql_int(blobs) + from_sql_int(snapshots))
    }

    /// How many snapshots of each kind the file holds, and their bytes.
    pub fn snapshot_counts(&self) -> Result<BTreeMap<String, (u64, u64)>> {
        let mut stmt = self.conn.prepare_cached(
            "SELECT kind, count(*), COALESCE(SUM(bytes), 0) FROM snapshots GROUP BY kind",
        )?;
        let rows = stmt
            .query_map([], |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, i64>(1)?,
                    row.get::<_, i64>(2)?,
                ))
            })?
            .collect::<rusqlite::Result<Vec<_>>>()?;
        Ok(rows
            .into_iter()
            .map(|(kind, count, bytes)| (kind, (from_sql_int(count), from_sql_int(bytes))))
            .collect())
    }
}

/// The policy as stored, read inside a transaction.
fn read_policy(conn: &Connection) -> Result<Policy> {
    let enforcement: String = conn.query_row(
        "SELECT enforcement FROM policy WHERE singleton = 1",
        [],
        |row| row.get(0),
    )?;
    let mut stmt = conn.prepare_cached("SELECT body FROM rules ORDER BY position, rule")?;
    let rules = stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    Ok(Policy {
        enforcement: serde_json::from_value(serde_json::Value::String(enforcement))?,
        rules: rules
            .iter()
            .map(|body| serde_json::from_str(body))
            .collect::<serde_json::Result<_>>()?,
    })
}

/// Artboards added, removed or changed since `previous`, in manifest order
/// and then removed ones by ID.
fn changed_artboards(previous: Option<&Manifest>, current: &[ManifestEntry]) -> Vec<ArtboardId> {
    let before: BTreeMap<&str, &str> = previous
        .map(|manifest| {
            manifest
                .artboards
                .iter()
                .map(|entry| (entry.id.as_str(), entry.hash.as_str()))
                .collect()
        })
        .unwrap_or_default();
    let mut changed: Vec<ArtboardId> = current
        .iter()
        .filter(|entry| before.get(entry.id.as_str()) != Some(&entry.hash.as_str()))
        .map(|entry| ArtboardId(entry.id.clone()))
        .collect();
    let now: BTreeSet<&str> = current.iter().map(|entry| entry.id.as_str()).collect();
    changed.extend(
        before
            .keys()
            .filter(|id| !now.contains(*id))
            .map(|id| ArtboardId((*id).to_owned())),
    );
    changed
}

#[cfg(test)]
mod tests {
    use super::*;

    fn entry(id: &str, hash: &str) -> ManifestEntry {
        ManifestEntry {
            id: id.into(),
            hash: hash.into(),
        }
    }

    #[test]
    fn lists_added_changed_and_removed_artboards() {
        let previous = Manifest {
            format_version: FORMAT_VERSION,
            checkpoint_id: "cp_a".into(),
            project: ManifestProject {
                id: "prj_a".into(),
                name: "A".into(),
                generation: 0,
                document_revision: 0,
                library_revision: 0,
                created_at: String::new(),
                updated_at: String::new(),
            },
            pages: String::new(),
            policy: String::new(),
            exceptions: String::new(),
            artboards: vec![
                entry("ab_1", "h1"),
                entry("ab_2", "h2"),
                entry("ab_3", "h3"),
            ],
            collections: vec![],
            variables: vec![],
            components: vec![],
            assets: vec![],
            blobs: vec![],
        };
        let current = [
            entry("ab_1", "h1"),
            entry("ab_2", "x2"),
            entry("ab_4", "h4"),
        ];
        let changed = changed_artboards(Some(&previous), &current);
        let ids: Vec<&str> = changed.iter().map(ArtboardId::as_str).collect();
        assert_eq!(ids, ["ab_2", "ab_4", "ab_3"]);
        assert_eq!(changed_artboards(None, &current).len(), 3);
    }
}
