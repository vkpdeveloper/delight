//! The commit API: one write's changes, revisions and receipt in one short
//! transaction.

use crate::error::{Result, StoreError};
use crate::hash::{is_sha256_hex, sha256_hex};
use crate::{Store, enum_text, from_sql_int, to_sql_int};
use delight_protocol::sync::Change;
use delight_protocol::{
    Actor, ActorId, Artboard, Asset, AssetKind, AssetLicense, ComponentDefinition,
    CurrentRevisions, ErrorCode, HistoryEntry, Issue, Node, OperationId, Page, Policy,
    PolicyException, Variable, VariableCollection, WriteResult, validate_id,
};
use rusqlite::{OptionalExtension, Transaction, TransactionBehavior, params};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

/// The stored acknowledgement of one committed operation ID.
#[derive(Clone, Debug, PartialEq)]
pub struct Receipt {
    pub operation_id: OperationId,
    pub actor_id: ActorId,
    /// A hash of the request's content. A retry with the same operation ID
    /// and the same hash is a replay; a different hash is a reuse.
    pub request_hash: String,
    pub committed_at: String,
    /// The result returned to the writer. Its revisions become the project's
    /// revisions when the commit lands.
    pub result: WriteResult,
}

/// Everything one write stores, applied together or not at all.
#[derive(Clone, Debug, PartialEq)]
pub struct Commit {
    pub receipt: Receipt,
    /// When present, the commit is refused unless the project's generation,
    /// document and library revisions and each listed artboard revision are
    /// exactly these (`stale_generation` or `stale_revision`).
    pub expected: Option<CurrentRevisions>,
    /// Whole-record upserts and removals, applied in order. Removing a page,
    /// artboard, node or collection also removes what it contains.
    pub changes: Vec<Change>,
    /// The attributed history entry for this write.
    pub history: Option<HistoryEntry>,
    /// Actors to record, as they were when they wrote. The history entry's
    /// actor is recorded too.
    pub actors: Vec<Actor>,
    /// Content of assets the changes add. Matched to assets by SHA-256.
    pub asset_content: Vec<Vec<u8>>,
}

impl Store {
    /// Applies a commit in one transaction and returns once it is durable.
    ///
    /// On any error nothing is stored, not even the receipt, and the caller
    /// still holds the commit to retry. An operation ID that already has a
    /// receipt is refused with `operation_id_reused`; look it up with
    /// [`Store::receipt`] first to replay.
    pub fn commit(&mut self, commit: &Commit) -> Result<()> {
        validate(commit)?;
        let tx = self
            .conn
            .transaction_with_behavior(TransactionBehavior::Immediate)?;
        let existing: Option<String> = tx
            .prepare_cached("SELECT request_hash FROM receipts WHERE operation_id = ?1")?
            .query_row([commit.receipt.operation_id.as_str()], |row| row.get(0))
            .optional()?;
        if existing.is_some() {
            return Err(StoreError::new(
                ErrorCode::OperationIdReused,
                format!(
                    "operation ID `{}` already has a committed receipt",
                    commit.receipt.operation_id
                ),
            )
            .with_next_action(
                "Return the stored receipt for a retry, or use a new operation ID.",
            ));
        }
        let project_id: Option<String> = tx
            .query_row("SELECT id FROM project WHERE singleton = 1", [], |row| {
                row.get(0)
            })
            .optional()?;
        match project_id {
            None => {
                return Err(StoreError::new(
                    ErrorCode::ProjectNotOpen,
                    "this file does not hold a project yet",
                ));
            }
            Some(id) if id != commit.receipt.result.project_id.as_str() => {
                return Err(StoreError::new(
                    ErrorCode::InvalidRequest,
                    format!(
                        "the write is for project `{}` but this file holds `{id}`",
                        commit.receipt.result.project_id
                    ),
                ));
            }
            Some(_) => {}
        }
        if let Some(expected) = &commit.expected {
            check_expected(&tx, expected)?;
        }

        let content: BTreeMap<String, &[u8]> = commit
            .asset_content
            .iter()
            .map(|data| (sha256_hex(data), data.as_slice()))
            .collect();
        let mut touched = BTreeSet::new();
        for change in &commit.changes {
            apply_change(&tx, change, &content, &mut touched)?;
        }
        for artboard_id in &touched {
            tx.prepare_cached("DELETE FROM artboard_snapshot_cache WHERE artboard_id = ?1")?
                .execute([artboard_id])?;
        }
        for actor in commit
            .actors
            .iter()
            .chain(commit.history.as_ref().map(|entry| &entry.actor))
        {
            upsert_actor(&tx, actor)?;
        }
        if let Some(entry) = &commit.history {
            tx.prepare_cached(
                "INSERT INTO history (sequence, operation_id, actor_id, body)
                 VALUES (?1, ?2, ?3, ?4)",
            )?
            .execute(params![
                to_sql_int(entry.sequence)?,
                entry.operation_id.as_str(),
                entry.actor.id.as_str(),
                serde_json::to_string(entry)?,
            ])?;
        }

        let receipt = &commit.receipt;
        let result = &receipt.result;
        tx.prepare_cached(
            "INSERT INTO receipts (operation_id, actor_id, request_hash, committed_at, result)
             VALUES (?1, ?2, ?3, ?4, ?5)",
        )?
        .execute(params![
            receipt.operation_id.as_str(),
            receipt.actor_id.as_str(),
            receipt.request_hash,
            receipt.committed_at,
            serde_json::to_string(result)?,
        ])?;
        tx.prepare_cached(
            "UPDATE project SET generation = ?1, document_revision = ?2, library_revision = ?3,
                 updated_at = ?4
             WHERE singleton = 1",
        )?
        .execute(params![
            to_sql_int(result.generation)?,
            to_sql_int(result.document_revision)?,
            to_sql_int(result.library_revision)?,
            receipt.committed_at,
        ])?;
        // Durable once this returns: WAL with `synchronous=FULL` syncs the log
        // before the commit is reported.
        tx.commit()?;
        Ok(())
    }

    /// The receipt stored for an operation ID, if it was committed.
    pub fn receipt(&self, operation_id: &OperationId) -> Result<Option<Receipt>> {
        let row: Option<(String, String, String, String)> = self
            .conn
            .prepare_cached(
                "SELECT actor_id, request_hash, committed_at, result
                 FROM receipts WHERE operation_id = ?1",
            )?
            .query_row([operation_id.as_str()], |row| {
                Ok((row.get(0)?, row.get(1)?, row.get(2)?, row.get(3)?))
            })
            .optional()?;
        let Some((actor_id, request_hash, committed_at, result)) = row else {
            return Ok(None);
        };
        Ok(Some(Receipt {
            operation_id: operation_id.clone(),
            actor_id: ActorId(actor_id),
            request_hash,
            committed_at,
            result: serde_json::from_str(&result)?,
        }))
    }

    /// The sequence number the next history entry should use.
    pub fn next_history_sequence(&self) -> Result<u64> {
        let last: i64 = self.conn.query_row(
            "SELECT COALESCE(MAX(sequence), 0) FROM history",
            [],
            |row| row.get(0),
        )?;
        Ok(from_sql_int(last) + 1)
    }

    /// How many receipts the file holds.
    pub fn receipt_count(&self) -> Result<u64> {
        let count: i64 = self
            .conn
            .query_row("SELECT count(*) FROM receipts", [], |row| row.get(0))?;
        Ok(from_sql_int(count))
    }
}

fn invalid(message: impl Into<String>) -> StoreError {
    StoreError::new(ErrorCode::InvalidRequest, message)
}

fn validate(commit: &Commit) -> Result<()> {
    let receipt = &commit.receipt;
    if !receipt.operation_id.is_valid() {
        return Err(invalid(format!(
            "`{}` is not a valid operation ID",
            receipt.operation_id
        )));
    }
    if receipt.result.operation_id != receipt.operation_id {
        return Err(invalid("the receipt's result is for another operation ID"));
    }
    if receipt.result.actor_id != receipt.actor_id {
        return Err(invalid("the receipt's result names another actor"));
    }
    if receipt.result.dry_run.is_some() {
        return Err(invalid("a dry run commits nothing"));
    }
    if let Some(entry) = &commit.history
        && entry.operation_id != receipt.operation_id
    {
        return Err(invalid("the history entry is for another operation ID"));
    }
    Ok(())
}

/// Refuses the commit unless the stored revisions are the expected ones.
fn check_expected(tx: &Transaction<'_>, expected: &CurrentRevisions) -> Result<()> {
    let (generation, document, library): (i64, i64, i64) = tx.query_row(
        "SELECT generation, document_revision, library_revision FROM project WHERE singleton = 1",
        [],
        |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
    )?;
    let mut current = CurrentRevisions {
        generation: from_sql_int(generation),
        document_revision: from_sql_int(document),
        library_revision: from_sql_int(library),
        artboards: BTreeMap::new(),
    };
    let mut stale_artboards = false;
    for (artboard_id, revision) in &expected.artboards {
        let stored: Option<i64> = tx
            .prepare_cached("SELECT revision FROM artboards WHERE id = ?1")?
            .query_row([artboard_id.as_str()], |row| row.get(0))
            .optional()?;
        match stored {
            Some(stored) => {
                let stored = from_sql_int(stored);
                stale_artboards |= stored != *revision;
                current.artboards.insert(artboard_id.clone(), stored);
            }
            None => stale_artboards = true,
        }
    }
    let error = if current.generation != expected.generation {
        Some(
            StoreError::new(
                ErrorCode::StaleGeneration,
                "a checkpoint was restored since this write was prepared",
            )
            .with_next_action("Read again, then rebuild the write against the new generation."),
        )
    } else if stale_artboards
        || current.document_revision != expected.document_revision
        || current.library_revision != expected.library_revision
    {
        Some(
            StoreError::new(
                ErrorCode::StaleRevision,
                "the project changed since this write was prepared",
            )
            .with_next_action("Read the current revisions and rebuild the write."),
        )
    } else {
        None
    };
    match error {
        Some(mut error) => {
            error.protocol_mut().details.current = Some(current);
            Err(error)
        }
        None => Ok(()),
    }
}

pub(crate) fn check_id(prefix: &'static str, id: &str) -> Result<()> {
    validate_id(prefix, id).map_err(|error| invalid(error.to_string()))
}

fn apply_change(
    tx: &Transaction<'_>,
    change: &Change,
    content: &BTreeMap<String, &[u8]>,
    touched: &mut BTreeSet<String>,
) -> Result<()> {
    match change {
        Change::ProjectUpdated(changed) => {
            tx.prepare_cached("UPDATE project SET name = ?1 WHERE singleton = 1")?
                .execute([&changed.project.name])?;
        }
        Change::PageUpserted(changed) => upsert_page(tx, &changed.page)?,
        Change::PageRemoved(removed) => {
            let mut stmt = tx.prepare_cached("SELECT id FROM artboards WHERE page_id = ?1")?;
            let artboards = stmt
                .query_map([&removed.id], |row| row.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            for artboard_id in artboards {
                remove_artboard(tx, &artboard_id)?;
                touched.insert(artboard_id);
            }
            tx.prepare_cached("DELETE FROM pages WHERE id = ?1")?
                .execute([&removed.id])?;
        }
        Change::ArtboardUpserted(changed) => {
            upsert_artboard(tx, &changed.artboard)?;
            touched.insert(changed.artboard.id.as_str().to_owned());
        }
        Change::ArtboardRemoved(removed) => {
            remove_artboard(tx, &removed.id)?;
            touched.insert(removed.id.clone());
        }
        Change::NodeUpserted(changed) => {
            let node = &changed.node;
            let previous: Option<String> = tx
                .prepare_cached("SELECT artboard_id FROM nodes WHERE id = ?1")?
                .query_row([node.id.as_str()], |row| row.get(0))
                .optional()?;
            if let Some(previous) = previous {
                touched.insert(previous);
            }
            upsert_node(tx, node)?;
            touched.insert(node.artboard_id.as_str().to_owned());
        }
        Change::NodeRemoved(removed) => {
            let artboard: Option<String> = tx
                .prepare_cached("SELECT artboard_id FROM nodes WHERE id = ?1")?
                .query_row([&removed.id], |row| row.get(0))
                .optional()?;
            if let Some(artboard) = artboard {
                tx.prepare_cached(
                    "WITH RECURSIVE doomed (id) AS (
                         SELECT ?1
                         UNION ALL
                         SELECT n.id FROM doomed CROSS JOIN nodes AS n WHERE n.parent_id = doomed.id
                     )
                     DELETE FROM nodes WHERE id IN (SELECT id FROM doomed)",
                )?
                .execute([&removed.id])?;
                touched.insert(artboard);
            }
        }
        Change::CollectionUpserted(changed) => upsert_collection(tx, &changed.collection)?,
        Change::CollectionRemoved(removed) => {
            tx.prepare_cached("DELETE FROM variables WHERE collection_id = ?1")?
                .execute([&removed.id])?;
            tx.prepare_cached("DELETE FROM modes WHERE collection_id = ?1")?
                .execute([&removed.id])?;
            tx.prepare_cached("DELETE FROM collections WHERE id = ?1")?
                .execute([&removed.id])?;
        }
        Change::VariableUpserted(changed) => upsert_variable(tx, &changed.variable)?,
        Change::VariableRemoved(removed) => {
            tx.prepare_cached("DELETE FROM variables WHERE id = ?1")?
                .execute([&removed.id])?;
        }
        Change::ComponentUpserted(changed) => upsert_component(tx, &changed.component)?,
        Change::ComponentRemoved(removed) => {
            tx.prepare_cached("DELETE FROM components WHERE id = ?1")?
                .execute([&removed.id])?;
        }
        Change::AssetUpserted(changed) => upsert_asset(tx, &changed.asset, content)?,
        Change::AssetRemoved(removed) => {
            // The content stays while a checkpoint needs it; unreferenced
            // content is reclaimed by `Store::collect_garbage`.
            tx.prepare_cached("DELETE FROM assets WHERE id = ?1")?
                .execute([&removed.id])?;
        }
        Change::IssueUpserted(changed) => upsert_issue(tx, &changed.issue)?,
        Change::IssueRemoved(removed) => {
            tx.prepare_cached("DELETE FROM issues WHERE id = ?1")?
                .execute([&removed.id])?;
        }
        Change::PolicyUpdated(changed) => update_policy(tx, &changed.policy)?,
        Change::ExceptionUpserted(changed) => upsert_exception(tx, &changed.exception)?,
        Change::ExceptionRemoved(removed) => {
            tx.prepare_cached("DELETE FROM exceptions WHERE id = ?1")?
                .execute([&removed.id])?;
        }
    }
    Ok(())
}

fn upsert_page(tx: &Transaction<'_>, page: &Page) -> Result<()> {
    check_id("pg", page.id.as_str())?;
    tx.prepare_cached(
        "INSERT INTO pages (id, ord, body) VALUES (?1, ?2, ?3)
         ON CONFLICT (id) DO UPDATE SET ord = excluded.ord, body = excluded.body",
    )?
    .execute(params![
        page.id.as_str(),
        page.order,
        serde_json::to_string(page)?
    ])?;
    Ok(())
}

fn upsert_artboard(tx: &Transaction<'_>, artboard: &Artboard) -> Result<()> {
    check_id("ab", artboard.id.as_str())?;
    tx.prepare_cached(
        "INSERT INTO artboards (id, page_id, ord, revision, body) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (id) DO UPDATE SET page_id = excluded.page_id, ord = excluded.ord,
             revision = excluded.revision, body = excluded.body",
    )?
    .execute(params![
        artboard.id.as_str(),
        artboard.page_id.as_str(),
        artboard.order,
        to_sql_int(artboard.revision)?,
        serde_json::to_string(artboard)?,
    ])?;
    Ok(())
}

fn remove_artboard(tx: &Transaction<'_>, artboard_id: &str) -> Result<()> {
    tx.prepare_cached("DELETE FROM nodes WHERE artboard_id = ?1")?
        .execute([artboard_id])?;
    tx.prepare_cached("DELETE FROM artboards WHERE id = ?1")?
        .execute([artboard_id])?;
    Ok(())
}

fn upsert_node(tx: &Transaction<'_>, node: &Node) -> Result<()> {
    check_id("n", node.id.as_str())?;
    let value = serde_json::to_value(node)?;
    tx.prepare_cached(
        "INSERT INTO nodes (id, artboard_id, parent_id, ord, kind, body)
         VALUES (?1, ?2, ?3, ?4, ?5, ?6)
         ON CONFLICT (id) DO UPDATE SET artboard_id = excluded.artboard_id,
             parent_id = excluded.parent_id, ord = excluded.ord, kind = excluded.kind,
             body = excluded.body",
    )?
    .execute(params![
        node.id.as_str(),
        node.artboard_id.as_str(),
        node.parent_id.as_ref().map(|id| id.as_str()),
        node.order,
        enum_text(&node.kind)?,
        value.to_string(),
    ])?;
    replace_refs(
        tx,
        node.id.as_str(),
        "node",
        &value,
        interaction_targets(node),
    )
}

fn upsert_collection(tx: &Transaction<'_>, collection: &VariableCollection) -> Result<()> {
    check_id("col", collection.id.as_str())?;
    tx.prepare_cached(
        "INSERT INTO collections (id, ord, body) VALUES (?1, ?2, ?3)
         ON CONFLICT (id) DO UPDATE SET ord = excluded.ord, body = excluded.body",
    )?
    .execute(params![
        collection.id.as_str(),
        collection.order,
        serde_json::to_string(collection)?,
    ])?;
    tx.prepare_cached("DELETE FROM modes WHERE collection_id = ?1")?
        .execute([collection.id.as_str()])?;
    for (position, mode) in collection.modes.iter().enumerate() {
        check_id("mode", mode.id.as_str())?;
        tx.prepare_cached(
            "INSERT INTO modes (id, collection_id, name, position) VALUES (?1, ?2, ?3, ?4)
             ON CONFLICT (id) DO UPDATE SET collection_id = excluded.collection_id,
                 name = excluded.name, position = excluded.position",
        )?
        .execute(params![
            mode.id.as_str(),
            collection.id.as_str(),
            mode.name,
            i64::try_from(position).unwrap_or(i64::MAX),
        ])?;
    }
    Ok(())
}

fn upsert_variable(tx: &Transaction<'_>, variable: &Variable) -> Result<()> {
    check_id("var", variable.id.as_str())?;
    let value = serde_json::to_value(variable)?;
    tx.prepare_cached(
        "INSERT INTO variables (id, collection_id, name, revision, body) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (id) DO UPDATE SET collection_id = excluded.collection_id,
             name = excluded.name, revision = excluded.revision, body = excluded.body",
    )?
    .execute(params![
        variable.id.as_str(),
        variable.collection_id.as_str(),
        variable.name,
        to_sql_int(variable.revision)?,
        value.to_string(),
    ])?;
    replace_refs(
        tx,
        variable.id.as_str(),
        "variable",
        &value,
        BTreeSet::new(),
    )
}

fn upsert_component(tx: &Transaction<'_>, component: &ComponentDefinition) -> Result<()> {
    check_id("cmp", component.id.as_str())?;
    let value = serde_json::to_value(component)?;
    tx.prepare_cached(
        "INSERT INTO components (id, name, revision, body) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (id) DO UPDATE SET name = excluded.name, revision = excluded.revision,
             body = excluded.body",
    )?
    .execute(params![
        component.id.as_str(),
        component.name,
        to_sql_int(component.revision)?,
        value.to_string(),
    ])?;
    replace_refs(
        tx,
        component.id.as_str(),
        "component",
        &value,
        BTreeSet::new(),
    )
}

/// Stores an asset and, when it may be embedded, its content.
///
/// Images must have content. Fonts are embedded only when redistributable;
/// restricted and unknown-licence fonts are recorded without content and
/// fall back to their `fallbackFamily`.
fn upsert_asset(
    tx: &Transaction<'_>,
    asset: &Asset,
    content: &BTreeMap<String, &[u8]>,
) -> Result<()> {
    check_id("ast", asset.id.as_str())?;
    if !is_sha256_hex(&asset.sha256) {
        return Err(invalid(format!(
            "asset `{}` needs a lowercase hex SHA-256",
            asset.id
        )));
    }
    let embeddable = match asset.kind {
        AssetKind::Image => true,
        AssetKind::Font => asset.license == AssetLicense::Redistributable,
    };
    let mut embedded = false;
    if embeddable {
        if let Some(data) = content.get(&asset.sha256) {
            if data.len() as u64 != asset.bytes {
                return Err(invalid(format!(
                    "asset `{}` says {} bytes but its content has {}",
                    asset.id,
                    asset.bytes,
                    data.len()
                )));
            }
            tx.prepare_cached(
                "INSERT INTO blobs (sha256, bytes, data) VALUES (?1, ?2, ?3)
                 ON CONFLICT (sha256) DO NOTHING",
            )?
            .execute(params![asset.sha256, to_sql_int(asset.bytes)?, data])?;
            embedded = true;
        } else {
            embedded = tx
                .prepare_cached("SELECT EXISTS (SELECT 1 FROM blobs WHERE sha256 = ?1)")?
                .query_row([&asset.sha256], |row| row.get(0))?;
        }
        if !embedded && asset.kind == AssetKind::Image {
            return Err(invalid(format!(
                "image `{}` has no stored content with SHA-256 {}",
                asset.id, asset.sha256
            ))
            .with_next_action("Send the image's bytes with the commit."));
        }
    }
    tx.prepare_cached(
        "INSERT INTO assets (id, kind, sha256, embedded, body) VALUES (?1, ?2, ?3, ?4, ?5)
         ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, sha256 = excluded.sha256,
             embedded = excluded.embedded, body = excluded.body",
    )?
    .execute(params![
        asset.id.as_str(),
        enum_text(&asset.kind)?,
        asset.sha256,
        embedded,
        serde_json::to_string(asset)?,
    ])?;
    Ok(())
}

fn upsert_issue(tx: &Transaction<'_>, issue: &Issue) -> Result<()> {
    check_id("iss", issue.id.as_str())?;
    tx.prepare_cached(
        "INSERT INTO issues (id, artboard_id, status, body) VALUES (?1, ?2, ?3, ?4)
         ON CONFLICT (id) DO UPDATE SET artboard_id = excluded.artboard_id,
             status = excluded.status, body = excluded.body",
    )?
    .execute(params![
        issue.id.as_str(),
        issue.artboard_id.as_ref().map(|id| id.as_str()),
        enum_text(&issue.status)?,
        serde_json::to_string(issue)?,
    ])?;
    Ok(())
}

fn update_policy(tx: &Transaction<'_>, policy: &Policy) -> Result<()> {
    tx.prepare_cached("UPDATE policy SET enforcement = ?1 WHERE singleton = 1")?
        .execute([enum_text(&policy.enforcement)?])?;
    tx.prepare_cached("DELETE FROM rules")?.execute([])?;
    for (position, rule) in policy.rules.iter().enumerate() {
        tx.prepare_cached("INSERT INTO rules (rule, position, body) VALUES (?1, ?2, ?3)")?
            .execute(params![
                rule.rule,
                i64::try_from(position).unwrap_or(i64::MAX),
                serde_json::to_string(rule)?,
            ])?;
    }
    Ok(())
}

fn upsert_exception(tx: &Transaction<'_>, exception: &PolicyException) -> Result<()> {
    check_id("exc", exception.id.as_str())?;
    tx.prepare_cached(
        "INSERT INTO exceptions (id, rule, body) VALUES (?1, ?2, ?3)
         ON CONFLICT (id) DO UPDATE SET rule = excluded.rule, body = excluded.body",
    )?
    .execute(params![
        exception.id.as_str(),
        exception.rule,
        serde_json::to_string(exception)?,
    ])?;
    Ok(())
}

pub(crate) fn upsert_actor(tx: &Transaction<'_>, actor: &Actor) -> Result<()> {
    check_id("act", actor.id.as_str())?;
    tx.prepare_cached(
        "INSERT INTO actors (id, kind, body) VALUES (?1, ?2, ?3)
         ON CONFLICT (id) DO UPDATE SET kind = excluded.kind, body = excluded.body",
    )?
    .execute(params![
        actor.id.as_str(),
        enum_text(&actor.kind)?,
        serde_json::to_string(actor)?,
    ])?;
    Ok(())
}

/// Records what `owner` refers to, replacing what it referred to before:
/// what [`collect_refs`] finds in its body, and `extra`.
fn replace_refs(
    tx: &Transaction<'_>,
    owner: &str,
    kind: &str,
    value: &Value,
    extra: BTreeSet<String>,
) -> Result<()> {
    tx.prepare_cached("DELETE FROM refs WHERE owner_id = ?1")?
        .execute([owner])?;
    let mut targets = extra;
    collect_refs(value, &mut targets);
    targets.remove(owner);
    for target in targets {
        tx.prepare_cached(
            "INSERT INTO refs (owner_id, target_id, owner_kind) VALUES (?1, ?2, ?3)
             ON CONFLICT DO NOTHING",
        )?
        .execute(params![owner, target, kind])?;
    }
    Ok(())
}

/// Finds variable, component and asset IDs a record refers to: token
/// bindings and aliases (`variableId`), instances and allowed slot components
/// (`componentId`, `allowedComponents`) and images (`assetId`).
pub(crate) fn collect_refs(value: &Value, out: &mut BTreeSet<String>) {
    match value {
        Value::Object(map) => {
            for (key, item) in map {
                match key.as_str() {
                    "variableId" | "componentId" | "assetId" => push_ref(item, out),
                    "allowedComponents" => {
                        if let Value::Array(items) = item {
                            for item in items {
                                push_ref(item, out);
                            }
                        }
                    }
                    _ => {}
                }
                collect_refs(item, out);
            }
        }
        Value::Array(items) => {
            for item in items {
                collect_refs(item, out);
            }
        }
        _ => {}
    }
}

/// The screens and layers a layer's prototype interactions name, so a
/// deleted screen or layer can find the links that pointed at it. Kept
/// apart from [`collect_refs`], which finds library references only.
pub(crate) fn interaction_targets(node: &Node) -> BTreeSet<String> {
    let mut targets = BTreeSet::new();
    for interaction in &node.interactions {
        if let Some(artboard) = interaction.artboard() {
            targets.insert(artboard.to_string());
        }
        if let Some(target) = interaction.node() {
            targets.insert(target.to_string());
        }
    }
    targets
}

fn push_ref(value: &Value, out: &mut BTreeSet<String>) {
    let id = match value {
        Value::String(id) => Some(id),
        // A property value such as `{"kind": "string", "value": "ast_..."}`.
        Value::Object(map) => match map.get("value") {
            Some(Value::String(id)) => Some(id),
            _ => None,
        },
        _ => None,
    };
    if let Some(id) = id
        && ["var", "cmp", "ast"]
            .iter()
            .any(|prefix| validate_id(prefix, id).is_ok())
    {
        out.insert(id.clone());
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn finds_token_component_and_asset_references() {
        let value = json!({
            "id": "n_0193f2a4c1d27690",
            "props": {
                "fill": {"kind": "token", "variableId": "var_0193f2a4c1d27413"},
                "assetId": {"kind": "string", "value": "ast_0193f2a4c1d27d01"},
                "label": {"kind": "string", "value": "not an id"}
            },
            "instance": {"componentId": "cmp_0193f2a4c1d27501"},
            "slots": [{"allowedComponents": ["cmp_0193f2a4c1d27502"]}]
        });
        let mut refs = BTreeSet::new();
        collect_refs(&value, &mut refs);
        let refs: Vec<_> = refs.into_iter().collect();
        assert_eq!(
            refs,
            vec![
                "ast_0193f2a4c1d27d01",
                "cmp_0193f2a4c1d27501",
                "cmp_0193f2a4c1d27502",
                "var_0193f2a4c1d27413",
            ]
        );
    }
}
