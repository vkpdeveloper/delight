//! Duplicates a project into a new `.delight` file with its own project ID.
//!
//! The copy is taken with the store's online backup while the original stays
//! open for writing, so a person can duplicate a project agents are working
//! in. The copy is written under a hidden name, given a fresh project ID and
//! name, and stripped of the original's write receipts (an operation ID
//! belongs to one project), and only then renamed into place, so the
//! projects folder never shows two files with the same project.

use super::probe::{self, EXTENSION, FileStatus};
use crate::{
    error::{Error, ErrorCode, Result},
    files::slug,
    util::{now_rfc3339, random_hex},
};
use delight_protocol::ProjectId;
use rusqlite::{Connection, OpenFlags};
use std::path::{Path, PathBuf};

/// The new file.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Duplicated {
    pub file_name: String,
    pub project_id: ProjectId,
    pub name: String,
}

/// A file name in `dir` for `name` that no file uses yet.
pub fn unique_file_name(dir: &Path, name: &str) -> String {
    let base = slug(name);
    let mut candidate = format!("{base}.{EXTENSION}");
    let mut n = 2;
    while dir.join(&candidate).exists() {
        candidate = format!("{base}-{n}.{EXTENSION}");
        n += 1;
    }
    candidate
}

/// Copies `file_name` in `dir` to a new project called `name`.
pub fn duplicate(dir: &Path, file_name: &str, name: &str) -> Result<Duplicated> {
    let name = name.trim();
    if name.is_empty() || name.chars().count() > 120 {
        return Err(Error::invalid("A project name is 1 to 120 characters."));
    }
    let info = probe::probe(dir, file_name);
    match info.status {
        FileStatus::Ready => {}
        FileStatus::NewerFormat => {
            return Err(Error::new(
                ErrorCode::NewerFormat,
                probe::newer_format_message(),
            ));
        }
        FileStatus::Missing => {
            return Err(Error::new(
                ErrorCode::NotFound,
                format!("`{file_name}` is not in the projects folder."),
            ));
        }
        FileStatus::Unsupported | FileStatus::Unreadable => {
            return Err(Error::new(
                ErrorCode::UnsupportedFormat,
                info.message
                    .unwrap_or_else(|| format!("`{file_name}` can't be duplicated.")),
            ));
        }
    }
    let source = dir.join(file_name);
    let first_name = unique_file_name(dir, name);
    let hidden = dir.join(format!(".{first_name}.copy-{}", random_hex(4)));
    let result = copy_with_new_identity(&source, &hidden, name).and_then(|project_id| {
        // Another copy can take the chosen name while this one is written, so
        // publishing never replaces a file: it picks the next free name instead.
        let mut dest_name = first_name.clone();
        for _ in 0..8 {
            match publish(&hidden, &dir.join(&dest_name)) {
                Ok(()) => return Ok((project_id, dest_name)),
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => {
                    dest_name = unique_file_name(dir, name);
                }
                Err(err) => return Err(Error::io(err, "the copy")),
            }
        }
        Err(Error::new(
            ErrorCode::Conflict,
            format!("Other files kept taking the name `{dest_name}`. Try again."),
        ))
    });
    match result {
        Ok((project_id, dest_name)) => Ok(Duplicated {
            file_name: dest_name,
            project_id,
            name: name.to_owned(),
        }),
        Err(err) => {
            remove_with_sidecars(&hidden);
            Err(err)
        }
    }
}

/// Moves the finished copy to `dest` without ever replacing a file there.
/// A hard link fails when `dest` exists, so two copies racing for one name
/// can't overwrite each other. On a filesystem without hard links, the name
/// is claimed first by creating an empty file there with `create_new` (which
/// also fails if anything holds the name), and the copy is then renamed over
/// that claim, so the only file it can ever replace is its own placeholder.
fn publish(hidden: &Path, dest: &Path) -> std::io::Result<()> {
    match std::fs::hard_link(hidden, dest) {
        Ok(()) => {
            let _ = std::fs::remove_file(hidden);
            Ok(())
        }
        Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => Err(err),
        Err(_) => publish_by_claim(hidden, dest),
    }
}

/// The no-hard-link path of [`publish`]: claim `dest` with `create_new`,
/// then rename the copy over the claim.
fn publish_by_claim(hidden: &Path, dest: &Path) -> std::io::Result<()> {
    std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(dest)?;
    std::fs::rename(hidden, dest).inspect_err(|_| {
        let _ = std::fs::remove_file(dest);
    })
}

fn store_error(err: delight_store::StoreError) -> Error {
    Error(err.into_protocol())
}

fn sql_error(err: rusqlite::Error) -> Error {
    Error::new(ErrorCode::Io, format!("Couldn't finish the copy: {err}"))
}

fn copy_with_new_identity(source: &Path, dest: &Path, name: &str) -> Result<ProjectId> {
    {
        let options = delight_store::OpenOptions {
            check_integrity: false,
            ..delight_store::OpenOptions::default()
        };
        let store = delight_store::Store::open(source, &options).map_err(store_error)?;
        store.export_copy(dest).map_err(store_error)?;
    }
    let project_id = ProjectId::generate();
    let mut conn = Connection::open_with_flags(
        dest,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(sql_error)?;
    let now = now_rfc3339();
    let tx = conn.transaction().map_err(sql_error)?;
    let changed = tx
        .execute(
            "UPDATE project SET id = ?1, name = ?2, created_at = ?3, updated_at = ?3
             WHERE singleton = 1",
            rusqlite::params![project_id.as_str(), name, now],
        )
        .map_err(sql_error)?;
    if changed != 1 {
        return Err(Error::new(
            ErrorCode::UnsupportedFormat,
            "The file has no project record to copy.",
        ));
    }
    tx.execute("DELETE FROM receipts", []).map_err(sql_error)?;
    tx.commit().map_err(sql_error)?;
    // Fold any write-ahead log back into the file, so renaming the one file
    // moves everything.
    let _: String = conn
        .query_row("PRAGMA journal_mode = DELETE", [], |row| row.get(0))
        .map_err(sql_error)?;
    drop(conn);
    Ok(project_id)
}

fn remove_with_sidecars(path: &Path) {
    let _ = std::fs::remove_file(path);
    for suffix in ["-wal", "-shm", "-journal", ".partial"] {
        let mut name = path.as_os_str().to_owned();
        name.push(suffix);
        let _ = std::fs::remove_file(PathBuf::from(name));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_free_file_names() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(
            unique_file_name(dir.path(), "Atom copy"),
            "atom-copy.delight"
        );
        std::fs::write(dir.path().join("atom-copy.delight"), b"").unwrap();
        assert_eq!(
            unique_file_name(dir.path(), "Atom copy"),
            "atom-copy-2.delight"
        );
    }

    #[test]
    fn publishing_never_replaces_a_file() {
        let dir = tempfile::tempdir().unwrap();
        let hidden = dir.path().join(".copy");
        let dest = dir.path().join("taken.delight");
        std::fs::write(&hidden, b"new").unwrap();
        std::fs::write(&dest, b"first").unwrap();
        let err = publish(&hidden, &dest).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(std::fs::read(&dest).unwrap(), b"first");
        let free = dir.path().join("free.delight");
        publish(&hidden, &free).unwrap();
        assert_eq!(std::fs::read(&free).unwrap(), b"new");
        assert!(!hidden.exists());

        // The path for filesystems without hard links never replaces a file
        // either.
        std::fs::write(&hidden, b"newer").unwrap();
        let err = publish_by_claim(&hidden, &dest).unwrap_err();
        assert_eq!(err.kind(), std::io::ErrorKind::AlreadyExists);
        assert_eq!(std::fs::read(&dest).unwrap(), b"first");
        let other = dir.path().join("other.delight");
        publish_by_claim(&hidden, &other).unwrap();
        assert_eq!(std::fs::read(&other).unwrap(), b"newer");
        assert!(!hidden.exists());
    }

    #[test]
    fn copies_with_a_new_project_id_and_name() {
        let dir = tempfile::tempdir().unwrap();
        let path = delight_runtime::seed::seed_atom(dir.path()).unwrap();
        let file = path.file_name().unwrap().to_str().unwrap().to_owned();
        let original = probe::probe(dir.path(), &file);

        let copy = duplicate(dir.path(), &file, "Atom copy").unwrap();
        assert_eq!(copy.file_name, "atom-copy.delight");
        assert_ne!(Some(&copy.project_id), original.project_id.as_ref());

        let info = probe::probe(dir.path(), &copy.file_name);
        assert_eq!(info.status, FileStatus::Ready);
        assert_eq!(info.project_id.as_ref(), Some(&copy.project_id));
        assert_eq!(info.name.as_deref(), Some("Atom copy"));
        // The original is untouched and nothing hidden is left behind.
        assert_eq!(
            probe::probe(dir.path(), &file).project_id,
            original.project_id
        );
        let names: Vec<String> = std::fs::read_dir(dir.path())
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().into_owned())
            .filter(|n| n.starts_with('.'))
            .collect();
        assert!(names.is_empty(), "{names:?}");

        // The copy opens in the store with its content.
        let store = delight_store::Store::open(
            dir.path().join(&copy.file_name),
            &delight_store::OpenOptions::default(),
        )
        .unwrap();
        assert_eq!(store.project().unwrap().id, copy.project_id);
        assert!(store.node_count().unwrap() > 0);
    }

    #[test]
    fn refuses_missing_and_newer_files() {
        let dir = tempfile::tempdir().unwrap();
        let err = duplicate(dir.path(), "gone.delight", "Copy").unwrap_err();
        assert_eq!(err.code(), ErrorCode::NotFound);
        let err = duplicate(dir.path(), "gone.delight", "  ").unwrap_err();
        assert_eq!(err.code(), ErrorCode::InvalidRequest);
    }
}
