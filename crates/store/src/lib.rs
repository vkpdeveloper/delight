//! The `.delight` file: one versioned SQLite file that holds a whole project.
//!
//! The runtime is the only writer of an open project. It opens one [`Store`]
//! per project and sends every change through [`Store::commit`], which applies
//! a batch of [`delight_protocol::sync::Change`] records, the new revisions and
//! the operation receipt in one short transaction. A write is acknowledged
//! only after that transaction is durable.
//!
//! What the file holds: pages, artboards and nodes (indexed by ID, parent,
//! artboard and order, so a bounded subtree is read without scanning the
//! table); the library (collections, modes, variables, component definitions,
//! assets and fonts deduplicated by content hash); rules, exceptions and
//! issues; attributed history, operation receipts and revision counters;
//! checkpoints as manifests of immutable, content-addressed snapshots; and
//! migration history. Credentials, host paths, browser sessions and cursors
//! are never stored.
//!
//! Records are stored as the JSON of their `delight-protocol` type, next to
//! the columns that queries need, so the contracts stay the single source of
//! truth for every shape.

mod checkpoint;
mod commit;
mod copy;
mod error;
mod hash;
mod read;

pub use checkpoint::{CheckpointState, NewCheckpoint};
pub use commit::{Commit, Receipt};
pub use copy::{ExportReport, IntegrityReport, RecoveryReport, StoreStats};
pub use error::{Result, StoreError};
pub use hash::sha256_hex;
pub use read::{FontStatus, MAX_SUBTREE_DEPTH, Subtree, SubtreeNode, Usage, UsageKind};

use delight_protocol::{ErrorCode, FORMAT_VERSION, Project, ProjectId};
use rusqlite::{Connection, OpenFlags, OptionalExtension, TransactionBehavior};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Schema migrations, applied in order. `PRAGMA user_version` holds how many
/// have run.
const MIGRATIONS: &[(&str, &str)] = &[
    ("0001_init", include_str!("../migrations/0001_init.sql")),
    (
        "0002_document",
        include_str!("../migrations/0002_document.sql"),
    ),
];

/// The schema version this build writes: the number of migrations.
pub const SCHEMA_VERSION: u32 = 2;

/// `PRAGMA application_id` of a `.delight` file: `DLGT` in ASCII.
pub const APPLICATION_ID: i32 = 0x444C_4754;

/// The WAL is truncated back to this size after a checkpoint.
const JOURNAL_SIZE_LIMIT: i64 = 64 * 1024 * 1024;

/// How SQLite flushes a commit to disk.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Synchronous {
    /// Every commit is flushed before it returns, so an acknowledged write
    /// survives power loss. The default.
    #[default]
    Full,
    /// In WAL mode, commits survive a crash of the process but the last ones
    /// may be lost on power loss.
    Normal,
}

impl Synchronous {
    fn pragma(self) -> &'static str {
        match self {
            Self::Full => "FULL",
            Self::Normal => "NORMAL",
        }
    }
}

/// How to open a `.delight` file.
#[derive(Clone, Debug)]
pub struct OpenOptions {
    pub synchronous: Synchronous,
    /// Upper bound of SQLite's page cache, in KiB.
    pub cache_kib: u32,
    /// Upper bound of the prepared statement cache.
    pub statement_cache: usize,
    /// Run `PRAGMA quick_check` before using an existing file.
    pub check_integrity: bool,
    /// How long to wait for a lock held by another connection.
    pub busy_timeout: Duration,
    /// Refuse writes that would grow the file past this size with
    /// `disk_full`, as if the disk were full. `None` lets it grow.
    pub max_file_bytes: Option<u64>,
}

impl Default for OpenOptions {
    fn default() -> Self {
        Self {
            synchronous: Synchronous::Full,
            cache_kib: 16 * 1024,
            statement_cache: 64,
            check_integrity: true,
            busy_timeout: Duration::from_secs(5),
            max_file_bytes: None,
        }
    }
}

/// An open `.delight` file.
pub struct Store {
    conn: Connection,
    path: PathBuf,
}

impl std::fmt::Debug for Store {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Store").field("path", &self.path).finish()
    }
}

impl Store {
    /// Creates a new `.delight` file for `project`. Fails if the file exists.
    pub fn create(
        path: impl AsRef<Path>,
        project: &Project,
        options: &OpenOptions,
    ) -> Result<Self> {
        let path = path.as_ref();
        if path.exists() {
            return Err(StoreError::new(
                ErrorCode::InvalidRequest,
                format!("{} already exists", display_name(path)),
            )
            .with_next_action("Open the existing file, or choose another name."));
        }
        if !project.id.is_valid() {
            return Err(StoreError::new(
                ErrorCode::InvalidRequest,
                format!("`{}` is not a valid project ID", project.id),
            ));
        }
        let mut conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_WRITE
                | OpenFlags::SQLITE_OPEN_CREATE
                | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(options.busy_timeout)?;
        migrate(&mut conn, None)?;
        conn.execute(
            "INSERT INTO project (singleton, id, name, generation, document_revision,
                library_revision, created_at, updated_at)
             VALUES (1, ?1, ?2, ?3, ?4, ?5, ?6, ?7)",
            rusqlite::params![
                project.id.as_str(),
                project.name,
                to_sql_int(project.generation)?,
                to_sql_int(project.document_revision)?,
                to_sql_int(project.library_revision)?,
                project.created_at,
                project.updated_at,
            ],
        )?;
        configure(&conn, options)?;
        Ok(Self {
            conn,
            path: path.to_path_buf(),
        })
    }

    /// Opens an existing `.delight` file.
    ///
    /// Refuses a file from a newer version of Delight before writing
    /// anything (`newer_format`), and a file that is not a `.delight` file
    /// (`unsupported_format`). With `check_integrity`, a damaged file is
    /// refused unchanged (`integrity_failed`); [`Store::recover`] copies what
    /// can be read into a new file. An older file is backed up beside itself,
    /// then migrated.
    pub fn open(path: impl AsRef<Path>, options: &OpenOptions) -> Result<Self> {
        let path = path.as_ref();
        if !path.exists() {
            return Err(StoreError::new(
                ErrorCode::NotFound,
                format!("{} does not exist", display_name(path)),
            ));
        }
        let mut conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(options.busy_timeout)?;

        // Everything up to the migration only reads, so a refused file is
        // left byte for byte as it was.
        let version = inspect(&conn)?;
        if options.check_integrity {
            let report = copy::quick_check(&conn)?;
            if !report.ok {
                return Err(report.into_error(path));
            }
        }
        if version < SCHEMA_VERSION {
            let backup = copy::backup_before_migration(&conn, path, version)?;
            migrate(&mut conn, Some(&backup))?;
        }
        configure(&conn, options)?;
        Ok(Self {
            conn,
            path: path.to_path_buf(),
        })
    }

    /// Opens an existing `.delight` file to read it, without writing to it.
    ///
    /// Nothing is migrated, checkpointed or configured, so another process
    /// (or the runtime in this one) can keep writing the file while it is
    /// read. A file from an older version needs migrating first and is
    /// refused (`migration_required`), as are files from a newer version
    /// (`newer_format`) and files that aren't `.delight` files
    /// (`unsupported_format`).
    pub fn open_read_only(path: impl AsRef<Path>, busy_timeout: Duration) -> Result<Self> {
        let path = path.as_ref();
        if !path.exists() {
            return Err(StoreError::new(
                ErrorCode::NotFound,
                format!("{} does not exist", display_name(path)),
            ));
        }
        let conn = Connection::open_with_flags(
            path,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        conn.busy_timeout(busy_timeout)?;
        let version = inspect(&conn)?;
        if version < SCHEMA_VERSION {
            return Err(StoreError::new(
                ErrorCode::MigrationRequired,
                format!(
                    "{} uses schema version {version}; open it once to update it",
                    display_name(path)
                ),
            ));
        }
        Ok(Self {
            conn,
            path: path.to_path_buf(),
        })
    }

    /// Where the file is. Never stored in the file.
    pub fn path(&self) -> &Path {
        &self.path
    }

    /// The schema version of the open file.
    pub fn schema_version(&self) -> Result<u32> {
        let version: i64 = self
            .conn
            .pragma_query_value(None, "user_version", |row| row.get(0))?;
        Ok(u32::try_from(version).unwrap_or(0))
    }

    /// Project metadata and its revision counters.
    pub fn project(&self) -> Result<Project> {
        self.conn
            .query_row(
                "SELECT id, name, generation, document_revision, library_revision,
                        created_at, updated_at
                 FROM project WHERE singleton = 1",
                [],
                |row| {
                    Ok(Project {
                        id: ProjectId(row.get(0)?),
                        name: row.get(1)?,
                        format_version: FORMAT_VERSION,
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
                StoreError::new(ErrorCode::NotFound, "this file does not hold a project yet")
            })
    }

    /// The underlying connection, for tests and measurements in this crate.
    #[cfg(test)]
    pub(crate) fn connection(&self) -> &Connection {
        &self.conn
    }
}

/// Reads the header and refuses files this build must not touch.
/// Returns the schema version.
fn inspect(conn: &Connection) -> Result<u32> {
    let version: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    let version = u32::try_from(version).unwrap_or(u32::MAX);
    if version > SCHEMA_VERSION {
        return Err(newer_format(format!(
            "this .delight file uses schema version {version}; this build of Delight reads up to version {SCHEMA_VERSION}"
        )));
    }
    let application_id: i32 = conn.pragma_query_value(None, "application_id", |row| row.get(0))?;
    if application_id != 0 && application_id != APPLICATION_ID {
        return Err(not_delight());
    }
    if version == 0 {
        // Created by something else, or an empty file.
        return Err(not_delight());
    }
    let has_meta: bool = conn.query_row(
        "SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'meta')",
        [],
        |row| row.get(0),
    )?;
    if !has_meta {
        return Err(not_delight());
    }
    let format: Option<String> = conn
        .query_row(
            "SELECT value FROM meta WHERE key = 'format_version'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    let format: u32 = format.and_then(|value| value.parse().ok()).unwrap_or(0);
    if format > FORMAT_VERSION {
        return Err(newer_format(format!(
            "this .delight file uses format version {format}; this build of Delight reads up to version {FORMAT_VERSION}"
        )));
    }
    if format == 0 {
        return Err(not_delight());
    }
    Ok(version)
}

fn newer_format(message: String) -> StoreError {
    StoreError::new(ErrorCode::NewerFormat, message)
        .with_next_action("Open it with a newer version of Delight. The file was not changed.")
}

fn not_delight() -> StoreError {
    StoreError::new(ErrorCode::UnsupportedFormat, "this is not a .delight file")
}

/// Applies the pending migrations in one transaction.
fn migrate(conn: &mut Connection, backup_name: Option<&str>) -> Result<()> {
    let tx = conn.transaction_with_behavior(TransactionBehavior::Immediate)?;
    // Read again under the write lock: another process may have migrated.
    let current: i64 = tx.pragma_query_value(None, "user_version", |row| row.get(0))?;
    let current = u32::try_from(current).unwrap_or(u32::MAX);
    if current > SCHEMA_VERSION {
        return Err(newer_format(format!(
            "this .delight file uses schema version {current}; this build of Delight reads up to version {SCHEMA_VERSION}"
        )));
    }
    if current == SCHEMA_VERSION {
        return Ok(());
    }
    for (_, sql) in MIGRATIONS.iter().skip(current as usize) {
        tx.execute_batch(sql)?;
    }
    for (index, (name, _)) in MIGRATIONS.iter().enumerate().skip(current as usize) {
        let version = index + 1;
        let backup = if version == current as usize + 1 {
            backup_name
        } else {
            None
        };
        tx.execute(
            "INSERT OR REPLACE INTO migration_history (version, name, applied_at, backup_name)
             VALUES (?1, ?2, strftime('%Y-%m-%dT%H:%M:%SZ', 'now'), ?3)",
            rusqlite::params![i64::try_from(version).unwrap_or(i64::MAX), name, backup],
        )?;
    }
    tx.pragma_update(None, "application_id", APPLICATION_ID)?;
    tx.pragma_update(None, "user_version", i64::from(SCHEMA_VERSION))?;
    tx.commit()?;
    Ok(())
}

/// Per-connection settings: WAL, durability, foreign keys and bounded caches.
fn configure(conn: &Connection, options: &OpenOptions) -> Result<()> {
    conn.pragma_update(None, "journal_mode", "WAL")?;
    conn.pragma_update(None, "synchronous", options.synchronous.pragma())?;
    conn.pragma_update(None, "foreign_keys", true)?;
    conn.pragma_update(None, "cache_size", -i64::from(options.cache_kib))?;
    conn.pragma_update(None, "journal_size_limit", JOURNAL_SIZE_LIMIT)?;
    conn.pragma_update(None, "temp_store", "FILE")?;
    conn.set_prepared_statement_cache_capacity(options.statement_cache);
    if let Some(max_bytes) = options.max_file_bytes {
        let page_size: i64 = conn.pragma_query_value(None, "page_size", |row| row.get(0))?;
        let pages = i64::try_from(max_bytes).unwrap_or(i64::MAX) / page_size.max(1);
        conn.pragma_update(None, "max_page_count", pages.max(1))?;
    }
    Ok(())
}

/// A file's name without its folders, for messages and the backup record.
pub(crate) fn display_name(path: &Path) -> String {
    path.file_name()
        .map(|name| name.to_string_lossy().into_owned())
        .unwrap_or_else(|| "the .delight file".to_owned())
}

pub(crate) fn to_sql_int(value: u64) -> Result<i64> {
    i64::try_from(value).map_err(|_| {
        StoreError::new(
            ErrorCode::InvalidRequest,
            format!("{value} is too large to store"),
        )
    })
}

pub(crate) fn from_sql_int(value: i64) -> u64 {
    u64::try_from(value).unwrap_or(0)
}

/// The JSON string of a unit enum value, such as `frame` for a node kind.
pub(crate) fn enum_text<T: Serialize>(value: &T) -> Result<String> {
    match serde_json::to_value(value)? {
        serde_json::Value::String(text) => Ok(text),
        other => Ok(other.to_string()),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migration_list_matches_schema_version() {
        assert_eq!(MIGRATIONS.len(), SCHEMA_VERSION as usize);
    }

    #[test]
    fn bounded_caches_are_configured() {
        let dir = tempfile::tempdir().unwrap();
        let project = Project {
            id: ProjectId::generate(),
            name: "Atom".into(),
            format_version: FORMAT_VERSION,
            generation: 0,
            document_revision: 0,
            library_revision: 0,
            created_at: "2026-12-17T00:00:00Z".into(),
            updated_at: "2026-12-17T00:00:00Z".into(),
        };
        let options = OpenOptions {
            cache_kib: 2048,
            ..OpenOptions::default()
        };
        let store = Store::create(dir.path().join("a.delight"), &project, &options).unwrap();
        let conn = store.connection();
        let cache: i64 = conn
            .pragma_query_value(None, "cache_size", |row| row.get(0))
            .unwrap();
        assert_eq!(cache, -2048);
        let mode: String = conn
            .pragma_query_value(None, "journal_mode", |row| row.get(0))
            .unwrap();
        assert_eq!(mode, "wal");
        let foreign: i64 = conn
            .pragma_query_value(None, "foreign_keys", |row| row.get(0))
            .unwrap();
        assert_eq!(foreign, 1);
        let app: i32 = conn
            .pragma_query_value(None, "application_id", |row| row.get(0))
            .unwrap();
        assert_eq!(app, APPLICATION_ID);
        assert_eq!(store.schema_version().unwrap(), SCHEMA_VERSION);
    }
}
