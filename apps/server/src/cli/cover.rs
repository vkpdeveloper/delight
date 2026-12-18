//! What the projects home draws for each project, read without opening it.
//!
//! Each card on the projects home shows the project's cover artboard (see
//! [`delight_store::Store::cover_artboard`]) drawn by the editor's own
//! renderer. The editor asks for the cover's artboard, nodes and library
//! here, and for the bytes of any image on it. Both are read from the file
//! read-only, so a project that is closed stays closed, and one that is open
//! keeps its single writer.

use super::probe::{self, FileStatus};
use crate::error::{Error, ErrorCode, Result};
use delight_protocol::{Artboard, AssetKind, Library, Node, ProjectId};
use delight_store::Store;
use serde::Serialize;
use std::path::Path;
use std::time::Duration;

/// The most nodes a preview on the projects home draws. A bigger cover shows
/// the project without a preview rather than slowing the home down.
pub const MAX_COVER_NODES: usize = 4000;

/// How long a read waits for a lock the runtime holds on an open project.
const READ_WAIT: Duration = Duration::from_secs(2);

/// Everything the editor's renderer needs to draw a project's cover.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CoverData {
    pub project_id: ProjectId,
    /// The revision key this was read at, as the overview reports it.
    pub revision: String,
    pub artboard: Artboard,
    pub nodes: Vec<Node>,
    pub library: Library,
}

/// The bytes of one image or font on a project, with its media type.
#[derive(Debug)]
pub struct Content {
    pub mime: String,
    pub bytes: Vec<u8>,
}

fn readable(dir: &Path, file_name: &str) -> Result<Store> {
    let info = probe::probe(dir, file_name);
    match info.status {
        FileStatus::Ready => {}
        FileStatus::Missing => {
            return Err(Error::new(
                ErrorCode::NotFound,
                format!("`{file_name}` is not in the projects folder."),
            ));
        }
        FileStatus::NewerFormat | FileStatus::Unsupported | FileStatus::Unreadable => {
            return Err(Error::new(
                ErrorCode::UnsupportedFormat,
                info.message
                    .unwrap_or_else(|| format!("`{file_name}` can't be previewed.")),
            ));
        }
    }
    Store::open_read_only(dir.join(file_name), READ_WAIT).map_err(|err| Error(err.into_protocol()))
}

/// The revision key of a project file, to answer a conditional request
/// without reading the cover.
pub fn revision_of(dir: &Path, file_name: &str) -> Result<String> {
    let store = readable(dir, file_name)?;
    let project = store.project().map_err(|err| Error(err.into_protocol()))?;
    Ok(probe::revision_key(&project))
}

/// Reads a project's cover artboard, its nodes and the library.
pub fn cover_for(dir: &Path, file_name: &str) -> Result<CoverData> {
    let store = readable(dir, file_name)?;
    let protocol = |err: delight_store::StoreError| Error(err.into_protocol());
    let project = store.project().map_err(protocol)?;
    let artboard = store.cover_artboard().map_err(protocol)?.ok_or_else(|| {
        Error::new(
            ErrorCode::NotFound,
            format!("“{}” has no artboards yet.", project.name),
        )
    })?;
    let nodes = store.artboard_nodes(&artboard.id).map_err(protocol)?;
    if nodes.len() > MAX_COVER_NODES {
        return Err(Error::new(
            ErrorCode::PayloadTooLarge,
            format!(
                "“{}” is too large to preview here ({} layers).",
                artboard.name,
                nodes.len()
            ),
        ));
    }
    let library = store.library().map_err(protocol)?;
    Ok(CoverData {
        project_id: project.id.clone(),
        revision: probe::revision_key(&project),
        artboard,
        nodes,
        library,
    })
}

/// Whether `sha256` is a lowercase hex SHA-256, as asset records hold it.
pub fn is_sha256(sha256: &str) -> bool {
    sha256.len() == 64
        && sha256
            .bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

/// The bytes of an image or font that the project's library lists, by its
/// content hash. Content the library doesn't list as an asset is refused,
/// even if the file still keeps it for a checkpoint.
pub fn content_for(dir: &Path, file_name: &str, sha256: &str) -> Result<Content> {
    if !is_sha256(sha256) {
        return Err(Error::invalid(
            "That isn't a content hash. Use the lowercase hex SHA-256 of an asset.",
        ));
    }
    let store = readable(dir, file_name)?;
    let protocol = |err: delight_store::StoreError| Error(err.into_protocol());
    let library = store.library().map_err(protocol)?;
    let not_found = || {
        Error::new(
            ErrorCode::NotFound,
            "This project has no image or font with that content.",
        )
    };
    let asset = library
        .assets
        .iter()
        .find(|asset| {
            asset.sha256 == sha256 && matches!(asset.kind, AssetKind::Image | AssetKind::Font)
        })
        .ok_or_else(not_found)?;
    let bytes = store
        .content(sha256)
        .map_err(protocol)?
        .ok_or_else(not_found)?;
    Ok(Content {
        mime: safe_mime(&asset.mime, asset.kind),
        bytes,
    })
}

/// The media type to serve content as: the asset's own when it is an image
/// or font type, otherwise one that a browser never runs or renders as a
/// page.
fn safe_mime(mime: &str, kind: AssetKind) -> String {
    let mime = mime.trim().to_ascii_lowercase();
    let valid = mime
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b"/+-.".contains(&b))
        && mime.split('/').count() == 2;
    let allowed = match kind {
        AssetKind::Image => mime.starts_with("image/"),
        AssetKind::Font => mime.starts_with("font/") || mime.starts_with("application/font"),
    };
    if valid && allowed {
        mime
    } else {
        "application/octet-stream".into()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_the_cover_of_a_closed_project_without_changing_it() {
        let dir = tempfile::tempdir().unwrap();
        let path = delight_runtime::seed::seed_atom(dir.path()).unwrap();
        let file = path.file_name().unwrap().to_str().unwrap().to_owned();
        let before = std::fs::read(&path).unwrap();
        let cover = cover_for(dir.path(), &file).unwrap();
        assert_eq!(cover.artboard.name, "Profile");
        assert!(!cover.nodes.is_empty());
        assert!(
            cover
                .nodes
                .iter()
                .all(|n| n.artboard_id == cover.artboard.id)
        );
        assert!(!cover.library.components.is_empty());
        assert_eq!(cover.revision, revision_of(dir.path(), &file).unwrap());
        assert_eq!(std::fs::read(&path).unwrap(), before);
    }

    #[test]
    fn refuses_missing_files_bad_hashes_and_unlisted_content() {
        let dir = tempfile::tempdir().unwrap();
        let path = delight_runtime::seed::seed_atom(dir.path()).unwrap();
        let file = path.file_name().unwrap().to_str().unwrap().to_owned();
        assert_eq!(
            cover_for(dir.path(), "gone.delight").unwrap_err().code(),
            ErrorCode::NotFound
        );
        assert_eq!(
            content_for(dir.path(), &file, "../../etc/passwd")
                .unwrap_err()
                .code(),
            ErrorCode::InvalidRequest
        );
        let unknown = "0".repeat(64);
        assert_eq!(
            content_for(dir.path(), &file, &unknown).unwrap_err().code(),
            ErrorCode::NotFound
        );
        std::fs::write(dir.path().join("notes.delight"), b"hello").unwrap();
        assert!(cover_for(dir.path(), "notes.delight").is_err());
    }

    #[test]
    fn serves_only_image_and_font_media_types() {
        assert_eq!(safe_mime("image/png", AssetKind::Image), "image/png");
        assert_eq!(
            safe_mime("Image/SVG+XML", AssetKind::Image),
            "image/svg+xml"
        );
        assert_eq!(safe_mime("font/woff2", AssetKind::Font), "font/woff2");
        for (mime, kind) in [
            ("text/html", AssetKind::Image),
            ("image/png; charset=x", AssetKind::Image),
            ("image/png\r\nx: y", AssetKind::Image),
            ("image/png", AssetKind::Font),
        ] {
            assert_eq!(safe_mime(mime, kind), "application/octet-stream", "{mime}");
        }
        assert!(is_sha256(&"a".repeat(64)));
        assert!(!is_sha256(&"A".repeat(64)));
        assert!(!is_sha256("abc"));
    }
}
