//! Copies of the file, integrity checks, recovery and file statistics.
//!
//! A live `.delight` file is a main file plus a write-ahead log, so copying
//! only the main file can lose committed writes or produce a torn file.
//! Every copy here goes through SQLite's online backup API, which reads a
//! consistent snapshot while other connections keep writing.

use crate::error::{Result, StoreError};
use crate::{OpenOptions, SCHEMA_VERSION, Store, display_name, from_sql_int};
use delight_protocol::{ErrorCode, FORMAT_VERSION, Project, ProjectId};
use rusqlite::backup::{Backup, StepResult};
use rusqlite::types::Value;
use rusqlite::{Connection, OpenFlags, OptionalExtension, params_from_iter};
use std::ffi::OsString;
use std::fs::File;
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

/// How many problems an integrity check reports at most.
const MAX_PROBLEMS: u32 = 100;

/// How long a copy waits for locks before giving up.
const COPY_RETRY: Duration = Duration::from_secs(10);

/// Tables a recovery copies, parents before children. `project`, `meta` and
/// `migration_history` belong to the new file.
const RECOVERED_TABLES: &[&str] = &[
    "pages",
    "artboards",
    "nodes",
    "collections",
    "modes",
    "variables",
    "components",
    "blobs",
    "assets",
    "refs",
    "policy",
    "rules",
    "exceptions",
    "issues",
    "actors",
    "history",
    "receipts",
    "snapshots",
    "checkpoints",
    "checkpoint_refs",
];

/// Tables declared `WITHOUT ROWID`, which cannot be scanned by `rowid`.
const WITHOUT_ROWID: &[&str] = &["refs", "checkpoint_refs"];

/// The result of `PRAGMA quick_check` or `PRAGMA integrity_check`.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct IntegrityReport {
    pub ok: bool,
    /// What SQLite found, at most 100 lines. Empty when `ok`.
    pub problems: Vec<String>,
}

impl IntegrityReport {
    pub(crate) fn into_error(self, path: &Path) -> StoreError {
        let mut message = format!("{} failed its integrity check", display_name(path));
        if let Some(first) = self.problems.first() {
            message.push_str(": ");
            message.push_str(first);
        }
        StoreError::new(ErrorCode::IntegrityFailed, message).with_next_action(
            "The file was not changed. Recover what can be read into a new file with Store::recover.",
        )
    }
}

/// A finished export.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ExportReport {
    /// Size of the published copy.
    pub bytes: u64,
    /// Pages SQLite copied.
    pub pages: u64,
    pub elapsed: Duration,
}

/// What a recovery copied and what it had to drop.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RecoveryReport {
    /// Rows copied into the new file, before dropping orphans.
    pub copied_rows: u64,
    /// Tables that could not be read in full.
    pub damaged_tables: Vec<String>,
    /// Rows removed because what they belong to was lost.
    pub dropped_rows: u64,
    /// Checkpoints removed because a snapshot they need was lost.
    pub dropped_checkpoints: u64,
    /// What SQLite reported while reading, at most 100 lines.
    pub problems: Vec<String>,
}

/// Size of the file and its log, and room left on the disk.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct StoreStats {
    pub page_size: u64,
    pub page_count: u64,
    /// The main file on disk.
    pub file_bytes: u64,
    /// The write-ahead log on disk.
    pub wal_bytes: u64,
    /// Free pages inside the file, reused before the file grows.
    pub free_bytes: u64,
    /// Space left for this user on the file's disk, where the platform says.
    pub disk_free_bytes: Option<u64>,
}

fn run_check(conn: &Connection, pragma: &str) -> Result<IntegrityReport> {
    let sql = format!("PRAGMA {pragma}({MAX_PROBLEMS})");
    let mut stmt = conn.prepare(&sql)?;
    let lines = stmt
        .query_map([], |row| row.get::<_, String>(0))?
        .collect::<rusqlite::Result<Vec<_>>>()?;
    let ok = lines.len() == 1 && lines[0] == "ok";
    Ok(IntegrityReport {
        ok,
        problems: if ok { Vec::new() } else { lines },
    })
}

/// A fast structural check, run before a file is used.
pub(crate) fn quick_check(conn: &Connection) -> Result<IntegrityReport> {
    match run_check(conn, "quick_check") {
        Err(error) if error.code() == ErrorCode::IntegrityFailed => Ok(IntegrityReport {
            ok: false,
            problems: vec![error.protocol().message.clone()],
        }),
        other => other,
    }
}

/// The full check, plus foreign keys.
fn full_check(conn: &Connection) -> Result<IntegrityReport> {
    let mut report = run_check(conn, "integrity_check")?;
    let mut stmt = conn.prepare("PRAGMA foreign_key_check")?;
    let orphans = stmt
        .query_map([], |row| {
            Ok(format!(
                "{} row {} refers to a missing {}",
                row.get::<_, String>(0)?,
                row.get::<_, Option<i64>>(1)?
                    .map_or_else(|| "?".to_owned(), |rowid| rowid.to_string()),
                row.get::<_, String>(2)?,
            ))
        })?
        .take(MAX_PROBLEMS as usize)
        .collect::<rusqlite::Result<Vec<_>>>()?;
    if !orphans.is_empty() {
        report.ok = false;
        report.problems.extend(orphans);
    }
    Ok(report)
}

/// Copies the main database of `source` into a new file at `target` with
/// the online backup API, as one consistent snapshot.
fn backup_into(source: &Connection, target: &Path) -> Result<u64> {
    let mut dest = Connection::open_with_flags(
        target,
        OpenFlags::SQLITE_OPEN_READ_WRITE
            | OpenFlags::SQLITE_OPEN_CREATE
            | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    let pages = {
        let backup = Backup::new(source, &mut dest)?;
        let started = Instant::now();
        loop {
            // All remaining pages in one step: one read snapshot, which in
            // WAL mode never blocks the writer.
            match backup.step(-1)? {
                StepResult::Done => break,
                StepResult::More => {}
                _ => {
                    if started.elapsed() > COPY_RETRY {
                        return Err(StoreError::new(
                            ErrorCode::Locked,
                            "the file stayed locked while copying it",
                        )
                        .with_next_action("Try again when the project is idle."));
                    }
                    std::thread::sleep(Duration::from_millis(20));
                }
            }
        }
        u64::try_from(backup.progress().pagecount).unwrap_or(0)
    };
    // The copy is one file: no write-ahead log next to it.
    dest.pragma_update(None, "journal_mode", "DELETE")?;
    dest.close().map_err(|(_, error)| StoreError::from(error))?;
    File::open(target)?.sync_all()?;
    Ok(pages)
}

/// `name.delight` becomes `name.v1-backup.delight`, or `name.v1-backup-2.delight`
/// when that exists.
fn backup_path(path: &Path, version: u32) -> Result<PathBuf> {
    let stem = path
        .file_stem()
        .map(|stem| stem.to_string_lossy().into_owned())
        .unwrap_or_else(|| "project".to_owned());
    let extension = path
        .extension()
        .map(|extension| format!(".{}", extension.to_string_lossy()))
        .unwrap_or_default();
    for attempt in 1..=1000 {
        let suffix = if attempt == 1 {
            String::new()
        } else {
            format!("-{attempt}")
        };
        let candidate = path.with_file_name(format!("{stem}.v{version}-backup{suffix}{extension}"));
        if !candidate.exists() {
            return Ok(candidate);
        }
    }
    Err(StoreError::new(
        ErrorCode::Io,
        format!("too many backups of {} already exist", display_name(path)),
    ))
}

/// Copies a file about to be migrated to a backup beside it. Returns the
/// backup's file name, which is all the file records about it.
pub(crate) fn backup_before_migration(
    conn: &Connection,
    path: &Path,
    version: u32,
) -> Result<String> {
    let target = backup_path(path, version)?;
    if let Err(error) = backup_into(conn, &target) {
        let _ = std::fs::remove_file(&target);
        return Err(error.with_next_action(
            "The file was not migrated or changed. Free space or fix permissions, then open it again.",
        ));
    }
    Ok(display_name(&target))
}

fn sync_dir(path: &Path) {
    #[cfg(unix)]
    {
        let dir = path
            .parent()
            .filter(|dir| !dir.as_os_str().is_empty())
            .unwrap_or_else(|| Path::new("."));
        // Best effort: not every platform can flush a directory.
        let _ = File::open(dir).and_then(|dir| dir.sync_all());
    }
    #[cfg(not(unix))]
    let _ = path;
}

fn with_suffix(path: &Path, suffix: &str) -> PathBuf {
    let mut name = OsString::from(path.as_os_str());
    name.push(suffix);
    PathBuf::from(name)
}

fn file_size(path: &Path) -> Result<u64> {
    match std::fs::metadata(path) {
        Ok(metadata) => Ok(metadata.len()),
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => Ok(0),
        Err(error) => Err(error.into()),
    }
}

#[cfg(unix)]
#[allow(clippy::useless_conversion)]
fn disk_free(path: &Path) -> Option<u64> {
    use std::ffi::CString;
    use std::os::unix::ffi::OsStrExt;

    let dir = path
        .parent()
        .filter(|dir| !dir.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."));
    let dir = CString::new(dir.as_os_str().as_bytes()).ok()?;
    // SAFETY: `statvfs` is plain data, all zeroes is a valid value, and the
    // call only writes into it.
    let mut stat: libc::statvfs = unsafe { std::mem::zeroed() };
    // SAFETY: `dir` is a valid NUL-terminated string and `stat` is writable.
    let status = unsafe { libc::statvfs(dir.as_ptr(), &mut stat) };
    if status != 0 {
        return None;
    }
    Some(u64::from(stat.f_bavail).saturating_mul(u64::from(stat.f_frsize)))
}

#[cfg(not(unix))]
fn disk_free(_path: &Path) -> Option<u64> {
    None
}

impl Store {
    /// The full integrity check, plus foreign keys.
    pub fn check_integrity(&self) -> Result<IntegrityReport> {
        full_check(&self.conn)
    }

    /// Writes a consistent copy of the project to `dest` while it stays
    /// open for writing.
    ///
    /// The copy is taken with the online backup API into a temporary file
    /// beside `dest`, checked with `PRAGMA integrity_check`, flushed, and only
    /// then renamed over `dest`. A copy that fails its check is deleted and
    /// `dest` is left as it was.
    pub fn export_copy(&self, dest: impl AsRef<Path>) -> Result<ExportReport> {
        let dest = dest.as_ref();
        let started = Instant::now();
        let same = match (
            std::fs::canonicalize(&self.path),
            std::fs::canonicalize(dest),
        ) {
            (Ok(own), Ok(other)) => own == other,
            _ => dest == self.path,
        };
        if same {
            return Err(StoreError::new(
                ErrorCode::InvalidRequest,
                "a copy cannot replace the open file",
            ));
        }
        let partial = with_suffix(dest, ".partial");
        let _ = std::fs::remove_file(&partial);
        let pages = match backup_into(&self.conn, &partial) {
            Ok(pages) => pages,
            Err(error) => {
                let _ = std::fs::remove_file(&partial);
                return Err(error);
            }
        };
        let report = Connection::open_with_flags(
            &partial,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )
        .map_err(StoreError::from)
        .and_then(|copy| full_check(&copy));
        match report {
            Ok(report) if report.ok => {}
            Ok(report) => {
                let _ = std::fs::remove_file(&partial);
                return Err(report.into_error(dest));
            }
            Err(error) => {
                let _ = std::fs::remove_file(&partial);
                return Err(error);
            }
        }
        std::fs::rename(&partial, dest)?;
        sync_dir(dest);
        Ok(ExportReport {
            bytes: file_size(dest)?,
            pages,
            elapsed: started.elapsed(),
        })
    }

    /// Copies whatever can still be read from a damaged file at `source`
    /// into a new file at `dest`, and opens it. `source` is only read.
    ///
    /// Rows whose parent was lost are dropped, as are checkpoints missing a
    /// snapshot. The report says what was lost.
    pub fn recover(
        source: impl AsRef<Path>,
        dest: impl AsRef<Path>,
        options: &OpenOptions,
    ) -> Result<(Self, RecoveryReport)> {
        let source = source.as_ref();
        let dest = dest.as_ref();
        let old = Connection::open_with_flags(
            source,
            OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
        )?;
        let version: i64 = old.pragma_query_value(None, "user_version", |row| row.get(0))?;
        if version > i64::from(SCHEMA_VERSION) {
            return Err(StoreError::new(
                ErrorCode::NewerFormat,
                format!(
                    "{} uses schema version {version}; this build reads up to {SCHEMA_VERSION}",
                    display_name(source)
                ),
            ));
        }
        if version != i64::from(SCHEMA_VERSION) {
            return Err(StoreError::new(
                ErrorCode::UnsupportedFormat,
                format!(
                    "{} has no project to recover at schema version {version}",
                    display_name(source)
                ),
            ));
        }
        let project = old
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
            .optional()
            .map_err(StoreError::from)?
            .ok_or_else(|| {
                StoreError::new(
                    ErrorCode::IntegrityFailed,
                    "the project record cannot be read, so there is nothing to recover into",
                )
            })?;

        let mut store = Self::create(dest, &project, options)?;
        let mut report = RecoveryReport::default();
        store.conn.pragma_update(None, "foreign_keys", false)?;
        let result = copy_tables(&old, &mut store.conn, &mut report)
            .and_then(|()| drop_orphans(&mut store.conn, &mut report));
        store.conn.pragma_update(None, "foreign_keys", true)?;
        result?;
        let check = store.check_integrity()?;
        if !check.ok {
            return Err(check.into_error(dest));
        }
        Ok((store, report))
    }

    /// File size, log size, free pages and free disk space.
    pub fn stats(&self) -> Result<StoreStats> {
        let page_size: i64 = self
            .conn
            .pragma_query_value(None, "page_size", |row| row.get(0))?;
        let page_count: i64 = self
            .conn
            .pragma_query_value(None, "page_count", |row| row.get(0))?;
        let free_pages: i64 = self
            .conn
            .pragma_query_value(None, "freelist_count", |row| row.get(0))?;
        let page_size = from_sql_int(page_size);
        Ok(StoreStats {
            page_size,
            page_count: from_sql_int(page_count),
            file_bytes: file_size(&self.path)?,
            wal_bytes: file_size(&with_suffix(&self.path, "-wal"))?,
            free_bytes: from_sql_int(free_pages).saturating_mul(page_size),
            disk_free_bytes: disk_free(&self.path),
        })
    }
}

fn note_problem(report: &mut RecoveryReport, table: &str, error: &rusqlite::Error) {
    if !report.damaged_tables.iter().any(|name| name == table) {
        report.damaged_tables.push(table.to_owned());
    }
    if report.problems.len() < MAX_PROBLEMS as usize {
        report.problems.push(format!("{table}: {error}"));
    }
}

/// Reads rows of `table` in one direction until the first unreadable page.
fn read_rows(
    old: &Connection,
    table: &str,
    order: &str,
    rows: &mut Vec<Vec<Value>>,
) -> std::result::Result<(), rusqlite::Error> {
    let mut stmt = old.prepare(&format!("SELECT * FROM \"{table}\" {order}"))?;
    let columns = stmt.column_count();
    let mut cursor = stmt.query([])?;
    while let Some(row) = cursor.next()? {
        let values = (0..columns)
            .map(|index| row.get::<_, Value>(index))
            .collect::<rusqlite::Result<Vec<_>>>()?;
        rows.push(values);
    }
    Ok(())
}

fn copy_tables(old: &Connection, new: &mut Connection, report: &mut RecoveryReport) -> Result<()> {
    let tx = new.transaction()?;
    for table in RECOVERED_TABLES {
        let mut rows = Vec::new();
        if let Err(error) = read_rows(old, table, "", &mut rows) {
            note_problem(report, table, &error);
            // Read from the other end to reach rows past the damage.
            if !WITHOUT_ROWID.contains(table)
                && let Err(error) = read_rows(old, table, "ORDER BY rowid DESC", &mut rows)
            {
                note_problem(report, table, &error);
            }
        }
        let Some(first) = rows.first() else {
            continue;
        };
        let placeholders = vec!["?"; first.len()].join(", ");
        let sql = format!("INSERT OR REPLACE INTO \"{table}\" VALUES ({placeholders})");
        let mut stmt = tx.prepare(&sql)?;
        for row in &rows {
            stmt.execute(params_from_iter(row.iter()))?;
            report.copied_rows += 1;
        }
    }
    tx.commit()?;
    Ok(())
}

/// Removes rows whose parent was lost, checkpoints missing a snapshot, and
/// the snapshot cache, which the next checkpoint rebuilds.
fn drop_orphans(conn: &mut Connection, report: &mut RecoveryReport) -> Result<()> {
    let tx = conn.transaction()?;
    let broken_checkpoints = tx.execute(
        "DELETE FROM checkpoints WHERE id IN (
             SELECT c.id FROM checkpoints AS c
             WHERE NOT EXISTS (SELECT 1 FROM snapshots AS s WHERE s.hash = c.manifest)
                OR EXISTS (SELECT 1 FROM checkpoint_refs AS r
                           WHERE r.checkpoint_id = c.id AND r.kind <> 'blob'
                             AND NOT EXISTS (SELECT 1 FROM snapshots AS s WHERE s.hash = r.hash))
                OR EXISTS (SELECT 1 FROM checkpoint_refs AS r
                           WHERE r.checkpoint_id = c.id AND r.kind = 'blob'
                             AND NOT EXISTS (SELECT 1 FROM blobs AS b WHERE b.sha256 = r.hash)))",
        [],
    )?;
    report.dropped_checkpoints = broken_checkpoints as u64;
    let mut dropped = 0;
    dropped += tx.execute(
        "DELETE FROM checkpoint_refs
         WHERE NOT EXISTS (SELECT 1 FROM checkpoints AS c WHERE c.id = checkpoint_refs.checkpoint_id)",
        [],
    )?;
    dropped += tx.execute(
        "DELETE FROM artboards
         WHERE NOT EXISTS (SELECT 1 FROM pages AS p WHERE p.id = artboards.page_id)",
        [],
    )?;
    dropped += tx.execute(
        "DELETE FROM nodes
         WHERE NOT EXISTS (SELECT 1 FROM artboards AS a WHERE a.id = nodes.artboard_id)",
        [],
    )?;
    loop {
        let removed = tx.execute(
            "DELETE FROM nodes
             WHERE parent_id IS NOT NULL
               AND NOT EXISTS (SELECT 1 FROM nodes AS p WHERE p.id = nodes.parent_id)",
            [],
        )?;
        dropped += removed;
        if removed == 0 {
            break;
        }
    }
    dropped += tx.execute(
        "DELETE FROM modes
         WHERE NOT EXISTS (SELECT 1 FROM collections AS c WHERE c.id = modes.collection_id)",
        [],
    )?;
    dropped += tx.execute(
        "DELETE FROM variables
         WHERE NOT EXISTS (SELECT 1 FROM collections AS c WHERE c.id = variables.collection_id)",
        [],
    )?;
    dropped += tx.execute(
        "DELETE FROM refs WHERE NOT EXISTS (SELECT 1 FROM nodes AS n WHERE n.id = refs.owner_id)
             AND NOT EXISTS (SELECT 1 FROM variables AS v WHERE v.id = refs.owner_id)
             AND NOT EXISTS (SELECT 1 FROM components AS c WHERE c.id = refs.owner_id)",
        [],
    )?;
    dropped += tx.execute(
        "DELETE FROM assets WHERE embedded = 1
             AND NOT EXISTS (SELECT 1 FROM blobs AS b WHERE b.sha256 = assets.sha256)",
        [],
    )?;
    tx.execute("DELETE FROM artboard_snapshot_cache", [])?;
    tx.commit()?;
    report.dropped_rows = dropped as u64;
    Ok(())
}
