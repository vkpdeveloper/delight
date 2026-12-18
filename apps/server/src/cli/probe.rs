//! Looks at a `.delight` file without changing it.
//!
//! The start screen lists every file in the projects folder with its project
//! name and whether this build can open it. A file from a newer version of
//! Delight is reported as [`FileStatus::NewerFormat`] here, before anything
//! tries to open it, so it is never touched. The file is opened read-only and
//! only its header, project row and what the projects home shows of it (the
//! cover artboard, counts and the last edit) are read; nothing is migrated.

use delight_protocol::{Actor, ArtboardId, FORMAT_VERSION, ProjectId};
use delight_store::Store;
use rusqlite::{Connection, OpenFlags, OptionalExtension};
use serde::Serialize;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// How long a read waits for a lock the runtime holds on an open project.
const READ_WAIT: Duration = Duration::from_secs(2);

/// The file extension of a project, without the dot.
pub const EXTENSION: &str = "delight";

/// Whether this build can open a file.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum FileStatus {
    /// It opens normally.
    Ready,
    /// A newer version of Delight made it. Opening is refused before any write.
    NewerFormat,
    /// It isn't a `.delight` file.
    Unsupported,
    /// It couldn't be read, for example because it is damaged or locked.
    Unreadable,
    /// It is no longer where it was.
    Missing,
}

/// What the start screen shows for one file.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileInfo {
    pub file_name: String,
    pub status: FileStatus,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub project_id: Option<ProjectId>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub updated_at: Option<String>,
    /// How many nodes the project holds.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub nodes: Option<u64>,
    pub bytes: u64,
    /// Why it can't be opened, in a sentence, when it can't.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
    /// What the projects home shows of the project, for files this build
    /// reads as they are.
    #[serde(flatten)]
    pub summary: Summary,
}

/// The projects home's view of one project: its cover artboard, how much it
/// holds and who changed it last.
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Summary {
    /// Changes with every edit to the document or the library, so a preview
    /// drawn at one revision is known to be out of date at the next.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub revision: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub pages: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub artboards: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cover: Option<Cover>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub last_edit: Option<LastEdit>,
}

/// The artboard that stands for a project in the projects home.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cover {
    pub id: ArtboardId,
    pub name: String,
    pub width: f64,
    pub height: f64,
}

/// The newest change a person or an agent made.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LastEdit {
    pub actor: Actor,
    pub at: String,
}

impl FileInfo {
    fn bare(file_name: String, status: FileStatus, bytes: u64) -> Self {
        Self {
            file_name,
            status,
            project_id: None,
            name: None,
            updated_at: None,
            nodes: None,
            bytes,
            message: None,
            summary: Summary::default(),
        }
    }

    fn with_message(mut self, message: impl Into<String>) -> Self {
        self.message = Some(message.into());
        self
    }
}

/// The message shown for a file made by a newer version.
pub fn newer_format_message() -> String {
    "A newer version of Delight made this file. Update Delight to open it; the file has not been \
     changed."
        .into()
}

/// Whether a file name is a plain `.delight` name, as the runtime accepts.
pub fn is_project_file(name: &str) -> bool {
    name.len() > EXTENSION.len() + 1
        && name.ends_with(&format!(".{EXTENSION}"))
        && !name.starts_with('.')
        && !name.contains(['/', '\\'])
}

/// Looks at one file in `dir`.
pub fn probe(dir: &Path, file_name: &str) -> FileInfo {
    let path = dir.join(file_name);
    let bytes = match std::fs::metadata(&path) {
        Ok(meta) if meta.is_file() => meta.len(),
        Ok(_) => {
            return FileInfo::bare(file_name.into(), FileStatus::Unsupported, 0)
                .with_message("This is a folder, not a project file.");
        }
        Err(_) => {
            return FileInfo::bare(file_name.into(), FileStatus::Missing, 0).with_message(
                "This file is no longer in the projects folder. Locate it, or move it back.",
            );
        }
    };
    match read_header(&path) {
        Ok(Header::Project {
            id,
            name,
            updated_at,
            nodes,
        }) => FileInfo {
            file_name: file_name.into(),
            status: FileStatus::Ready,
            project_id: Some(id),
            name: Some(name),
            updated_at: Some(updated_at),
            nodes,
            bytes,
            message: None,
            // A file that opens but can't be summarised still opens: the
            // home shows it without a preview.
            summary: summarize(&path).unwrap_or_default(),
        },
        Ok(Header::Older) => FileInfo {
            name: Some(stem(file_name).into()),
            ..FileInfo::bare(file_name.into(), FileStatus::Ready, bytes)
        },
        Ok(Header::Newer) => FileInfo::bare(file_name.into(), FileStatus::NewerFormat, bytes)
            .with_message(newer_format_message()),
        Ok(Header::NotDelight) => FileInfo::bare(file_name.into(), FileStatus::Unsupported, bytes)
            .with_message("This isn't a Delight project file."),
        Err(error) => FileInfo::bare(file_name.into(), FileStatus::Unreadable, bytes)
            .with_message(format!("Delight couldn't read this file: {error}")),
    }
}

/// Every `.delight` file in `dir`, sorted by file name. A folder that doesn't
/// exist yet holds no files; any other error reading the folder or one of its
/// entries is returned, so an unreadable folder never looks empty.
pub fn scan(dir: &Path) -> std::io::Result<Vec<FileInfo>> {
    let entries = match std::fs::read_dir(dir) {
        Ok(entries) => entries,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(err) => return Err(err),
    };
    let mut names = Vec::new();
    for entry in entries {
        let file_name = entry?.file_name();
        if let Some(name) = file_name.to_str()
            && is_project_file(name)
        {
            names.push(name.to_owned());
        }
    }
    names.sort();
    Ok(names.iter().map(|name| probe(dir, name)).collect())
}

/// Reads what the projects home shows of a current-version project.
fn summarize(path: &Path) -> delight_store::Result<Summary> {
    let store = Store::open_read_only(path, READ_WAIT)?;
    let project = store.project()?;
    let (pages, artboards) = store.page_and_artboard_counts()?;
    let cover = store.cover_artboard()?.map(|board| Cover {
        id: board.id,
        name: board.name,
        width: board.width,
        height: board.height,
    });
    let last_edit = store.last_edit()?.map(|entry| LastEdit {
        actor: entry.actor,
        at: entry.at,
    });
    Ok(Summary {
        revision: Some(revision_key(&project)),
        pages: Some(pages),
        artboards: Some(artboards),
        cover,
        last_edit,
    })
}

/// One key for the project's generation, document revision and library
/// revision: any edit, undo or restore changes it.
pub fn revision_key(project: &delight_protocol::Project) -> String {
    format!(
        "{}.{}.{}",
        project.generation, project.document_revision, project.library_revision
    )
}

/// The file name without `.delight`.
pub fn stem(file_name: &str) -> &str {
    file_name
        .strip_suffix(&format!(".{EXTENSION}"))
        .unwrap_or(file_name)
}

/// The path of a file in `dir`, refusing anything but a plain project file name.
pub fn path_in(dir: &Path, file_name: &str) -> Option<PathBuf> {
    is_project_file(file_name).then(|| dir.join(file_name))
}

enum Header {
    Project {
        id: ProjectId,
        name: String,
        updated_at: String,
        nodes: Option<u64>,
    },
    /// An older schema this build migrates when it opens the file.
    Older,
    Newer,
    NotDelight,
}

/// The SQLite file header's `user_version` and `application_id`, read as
/// plain bytes so a file from a newer version is recognised without SQLite
/// opening it (which could add `-wal` or `-shm` files beside it).
fn raw_header(path: &Path) -> Option<(u32, i32)> {
    use std::io::Read;
    let mut bytes = [0u8; 100];
    std::fs::File::open(path)
        .ok()?
        .read_exact(&mut bytes)
        .ok()?;
    if &bytes[..16] != b"SQLite format 3\0" {
        return None;
    }
    let word = |at: usize| [bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]];
    Some((u32::from_be_bytes(word(60)), i32::from_be_bytes(word(68))))
}

/// The newest committed copy of the database's first page in its `-wal`
/// file, read as plain bytes. A newer build that stopped without folding its
/// write-ahead log back into the file leaves its new `user_version` only
/// there, so the probe looks here too before SQLite opens anything.
///
/// Frames count only while their salts match the log's header (older frames
/// belong to an earlier round of the log) and their running checksum is
/// right, the same test SQLite uses, and a first page counts only once a
/// commit frame follows it.
fn wal_first_page(path: &Path) -> Option<[u8; 100]> {
    use std::io::Read;
    let mut wal_path = path.as_os_str().to_owned();
    wal_path.push("-wal");
    let mut file = std::io::BufReader::new(std::fs::File::open(wal_path).ok()?);
    let mut header = [0u8; 32];
    file.read_exact(&mut header).ok()?;
    let word = |bytes: &[u8], at: usize| {
        u32::from_be_bytes([bytes[at], bytes[at + 1], bytes[at + 2], bytes[at + 3]])
    };
    // The magic number says which byte order the checksums are summed in.
    let big_endian = match word(&header, 0) {
        0x377f_0682 => false,
        0x377f_0683 => true,
        _ => return None,
    };
    let page_size = usize::try_from(word(&header, 8)).ok()?;
    if !(512..=65536).contains(&page_size) || !page_size.is_power_of_two() {
        return None;
    }
    let mut sum = wal_checksum(big_endian, &header[..24], (0, 0));
    if sum != (word(&header, 24), word(&header, 28)) {
        return None;
    }
    let salts = (word(&header, 16), word(&header, 20));
    let mut frame = [0u8; 24];
    let mut page = vec![0u8; page_size];
    let (mut pending, mut committed) = (None, None);
    while file.read_exact(&mut frame).is_ok() && file.read_exact(&mut page).is_ok() {
        // SQLite stops at the first frame whose salts or running checksum
        // don't match, so the probe does too: a stray frame after that point
        // is never read, and can't hide an earlier committed page 1.
        if (word(&frame, 8), word(&frame, 12)) != salts {
            break;
        }
        sum = wal_checksum(big_endian, &frame[..8], sum);
        sum = wal_checksum(big_endian, &page, sum);
        if sum != (word(&frame, 16), word(&frame, 20)) {
            break;
        }
        if word(&frame, 0) == 1 {
            let mut first = [0u8; 100];
            first.copy_from_slice(&page[..100]);
            pending = Some(first);
        }
        if word(&frame, 4) != 0 && pending.is_some() {
            committed = pending;
        }
    }
    committed
}

/// SQLite's running write-ahead log checksum over `data` (a multiple of 8
/// bytes), continuing from `sum`.
fn wal_checksum(big_endian: bool, data: &[u8], sum: (u32, u32)) -> (u32, u32) {
    let (mut s0, mut s1) = sum;
    for pair in data.as_chunks::<8>().0 {
        let word = |at: usize| {
            let bytes = [pair[at], pair[at + 1], pair[at + 2], pair[at + 3]];
            if big_endian {
                u32::from_be_bytes(bytes)
            } else {
                u32::from_le_bytes(bytes)
            }
        };
        s0 = s0.wrapping_add(word(0)).wrapping_add(s1);
        s1 = s1.wrapping_add(word(4)).wrapping_add(s0);
    }
    (s0, s1)
}

fn read_header(path: &Path) -> rusqlite::Result<Header> {
    let wal_version = wal_first_page(path)
        .filter(|page| &page[..16] == b"SQLite format 3\0")
        .map(|page| u32::from_be_bytes([page[60], page[61], page[62], page[63]]));
    match (raw_header(path), wal_version) {
        (None, _) => return Ok(Header::NotDelight),
        (Some((version, _)), wal)
            if version.max(wal.unwrap_or(0)) > delight_store::SCHEMA_VERSION =>
        {
            return Ok(Header::Newer);
        }
        _ => {}
    }
    let conn = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )?;
    conn.busy_timeout(READ_WAIT)?;
    let version: i64 = conn.pragma_query_value(None, "user_version", |row| row.get(0))?;
    let version = u32::try_from(version).unwrap_or(u32::MAX);
    if version > delight_store::SCHEMA_VERSION {
        return Ok(Header::Newer);
    }
    let application_id: i32 = conn.pragma_query_value(None, "application_id", |row| row.get(0))?;
    if version == 0 || (application_id != 0 && application_id != delight_store::APPLICATION_ID) {
        return Ok(Header::NotDelight);
    }
    let has = |table: &str| -> rusqlite::Result<bool> {
        conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?1)",
            [table],
            |row| row.get(0),
        )
    };
    if !has("meta")? {
        return Ok(Header::NotDelight);
    }
    let format: Option<String> = conn
        .query_row(
            "SELECT value FROM meta WHERE key = 'format_version'",
            [],
            |row| row.get(0),
        )
        .optional()?;
    let format: u32 = format.and_then(|v| v.parse().ok()).unwrap_or(0);
    if format > FORMAT_VERSION {
        return Ok(Header::Newer);
    }
    if format == 0 {
        return Ok(Header::NotDelight);
    }
    if version < delight_store::SCHEMA_VERSION || !has("project")? {
        return Ok(Header::Older);
    }
    let row = conn
        .query_row(
            "SELECT id, name, updated_at FROM project WHERE singleton = 1",
            [],
            |row| {
                Ok((
                    row.get::<_, String>(0)?,
                    row.get::<_, String>(1)?,
                    row.get::<_, String>(2)?,
                ))
            },
        )
        .optional()?;
    let nodes = if has("nodes")? {
        conn.query_row("SELECT count(*) FROM nodes", [], |row| row.get::<_, i64>(0))
            .ok()
            .and_then(|count| u64::try_from(count).ok())
    } else {
        None
    };
    Ok(match row {
        Some((id, name, updated_at)) => Header::Project {
            id: ProjectId(id),
            name,
            updated_at,
            nodes,
        },
        None => Header::NotDelight,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_plain_project_names_only() {
        assert!(is_project_file("atom.delight"));
        for bad in [
            ".delight",
            ".atom.delight",
            "a/b.delight",
            "atom.json",
            "atom",
        ] {
            assert!(!is_project_file(bad), "{bad}");
        }
        assert_eq!(stem("atom.delight"), "atom");
        assert!(path_in(Path::new("/tmp"), "../x.delight").is_none());
    }

    #[test]
    fn reads_a_project_and_its_status() {
        let dir = tempfile::tempdir().unwrap();
        let path = delight_runtime::seed::seed_atom(dir.path()).unwrap();
        let file = path.file_name().unwrap().to_str().unwrap().to_owned();
        let info = probe(dir.path(), &file);
        assert_eq!(info.status, FileStatus::Ready, "{info:?}");
        assert!(info.project_id.is_some());
        assert_eq!(info.name.as_deref(), Some("Atom"));
        assert!(info.bytes > 0);
        assert_eq!(scan(dir.path()).unwrap(), vec![info.clone()]);

        // What the projects home shows: the top-left artboard of the first
        // page, the counts, and no last edit, because only the runtime has
        // written to a seeded file.
        let summary = &info.summary;
        assert!(summary.revision.is_some());
        assert_eq!((summary.pages, summary.artboards), (Some(1), Some(3)));
        let cover = summary.cover.as_ref().expect("a cover artboard");
        assert_eq!(cover.name, "Profile");
        assert_eq!((cover.width, cover.height), (390.0, 844.0));
        assert!(summary.last_edit.is_none());
    }

    #[test]
    fn flags_newer_foreign_and_missing_files_without_changing_them() {
        let dir = tempfile::tempdir().unwrap();
        let path = delight_runtime::seed::seed_atom(dir.path()).unwrap();
        let newer = dir.path().join("newer.delight");
        std::fs::copy(&path, &newer).unwrap();
        {
            let conn = Connection::open(&newer).unwrap();
            conn.pragma_update(None, "user_version", delight_store::SCHEMA_VERSION + 1)
                .unwrap();
        }
        let before = std::fs::read(&newer).unwrap();
        let info = probe(dir.path(), "newer.delight");
        assert_eq!(info.status, FileStatus::NewerFormat);
        assert!(info.message.unwrap().contains("newer version"));
        assert_eq!(std::fs::read(&newer).unwrap(), before);
        for sidecar in ["newer.delight-wal", "newer.delight-shm"] {
            assert!(!dir.path().join(sidecar).exists(), "{sidecar} was created");
        }

        std::fs::write(dir.path().join("notes.delight"), b"hello").unwrap();
        let notes = probe(dir.path(), "notes.delight");
        assert!(
            matches!(
                notes.status,
                FileStatus::Unsupported | FileStatus::Unreadable
            ),
            "{notes:?}"
        );

        assert_eq!(
            probe(dir.path(), "gone.delight").status,
            FileStatus::Missing
        );
    }

    #[test]
    fn flags_a_newer_version_that_is_only_in_the_write_ahead_log() {
        let dir = tempfile::tempdir().unwrap();
        let path = delight_runtime::seed::seed_atom(dir.path()).unwrap();
        let source = dir.path().join("source.delight");
        std::fs::copy(&path, &source).unwrap();
        let copy = dir.path().join("walonly.delight");
        {
            // Copy the file and its log while the change is still only in
            // the log, as a newer build that stopped without folding it in
            // would leave them.
            let conn = Connection::open(&source).unwrap();
            let mode: String = conn
                .pragma_update_and_check(None, "journal_mode", "wal", |row| row.get(0))
                .unwrap();
            assert_eq!(mode, "wal");
            conn.pragma_update(None, "wal_autocheckpoint", 0).unwrap();
            conn.pragma_update(None, "user_version", delight_store::SCHEMA_VERSION + 1)
                .unwrap();
            std::fs::copy(&source, &copy).unwrap();
            std::fs::copy(
                dir.path().join("source.delight-wal"),
                dir.path().join("walonly.delight-wal"),
            )
            .unwrap();
        }
        let main_before = std::fs::read(&copy).unwrap();
        let wal_before = std::fs::read(dir.path().join("walonly.delight-wal")).unwrap();
        assert!(
            u32::from_be_bytes([
                main_before[60],
                main_before[61],
                main_before[62],
                main_before[63]
            ]) <= delight_store::SCHEMA_VERSION,
            "the main file should still hold the old version"
        );
        let info = probe(dir.path(), "walonly.delight");
        assert_eq!(info.status, FileStatus::NewerFormat, "{info:?}");
        assert_eq!(std::fs::read(&copy).unwrap(), main_before);
        assert_eq!(
            std::fs::read(dir.path().join("walonly.delight-wal")).unwrap(),
            wal_before
        );
        assert!(!dir.path().join("walonly.delight-shm").exists());

        // A trailing frame with the right salts but a bad checksum, holding
        // the old page 1 and marked as a commit, is one SQLite ignores, so
        // the probe must too and still see the newer version before it.
        let page_size = usize::from(u16::from_be_bytes([main_before[16], main_before[17]]));
        let page_size = if page_size == 1 { 65536 } else { page_size };
        let mut stray = vec![0u8; 24];
        stray[0..4].copy_from_slice(&1u32.to_be_bytes());
        stray[4..8].copy_from_slice(&1u32.to_be_bytes());
        stray[8..16].copy_from_slice(&wal_before[16..24]);
        stray.extend_from_slice(&main_before[..page_size]);
        let mut wal = wal_before.clone();
        wal.extend_from_slice(&stray);
        std::fs::write(dir.path().join("walonly.delight-wal"), &wal).unwrap();
        let info = probe(dir.path(), "walonly.delight");
        assert_eq!(info.status, FileStatus::NewerFormat, "{info:?}");
        assert!(!dir.path().join("walonly.delight-shm").exists());
    }
}
