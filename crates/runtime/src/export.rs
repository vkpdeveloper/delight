//! Exports from the store (W1-02) through `delight-export`: React, TSX and
//! design-system exports of the current state or of a checkpoint, and the
//! project itself as a `.delight` file.
//!
//! Each export reads one consistent version of the project into an
//! [`ExportSnapshot`], then hands it to `delight-export`. Binary assets are
//! not inlined: their files carry a URL under the server's asset route.
//! SVGs are text, so they are inlined.

use delight_export::ExportSnapshot;
use delight_protocol::{
    Artboard, AssetId, CheckpointId, Library, Node, Page, PageId, Policy, ProjectId, ProtocolError,
};
use delight_store::Store;
use std::collections::BTreeMap;

/// SVGs larger than this are linked instead of inlined.
const MAX_INLINE_SVG_BYTES: u64 = 1024 * 1024;

/// Where the server serves an asset's current bytes.
pub fn asset_url(project: &ProjectId, asset: &AssetId) -> String {
    format!("{}/{asset}", asset_base_url(project, None))
}

/// The base an export's binary asset URLs are built on: `<base>/<assetId>`.
/// A checkpoint's assets are read from that checkpoint, so an asset removed
/// since still downloads.
pub fn asset_base_url(project: &ProjectId, checkpoint: Option<&CheckpointId>) -> String {
    match checkpoint {
        Some(checkpoint) => format!("/api/assets/{project}/checkpoints/{checkpoint}"),
        None => format!("/api/assets/{project}"),
    }
}

/// The project as it is now, with its findings, and its rule policy for
/// the design system's lint contract.
pub fn current_snapshot(store: &Store) -> Result<(ExportSnapshot, Policy), ProtocolError> {
    let project = store.project()?;
    let pages = sorted_pages(store.pages()?);
    let mut artboards = Vec::new();
    let mut nodes = Vec::new();
    for page in &pages {
        let mut on_page = store.artboards(&page.id)?;
        on_page.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));
        for artboard in &on_page {
            nodes.extend(store.artboard_nodes(&artboard.id)?);
        }
        artboards.extend(on_page);
    }
    let library = store.library()?;
    let asset_text = asset_text(store, &library)?;
    let snapshot = ExportSnapshot {
        project,
        pages,
        artboards,
        nodes,
        library,
        issues: store.issues(None)?,
        checkpoint: None,
        checks: None,
        asset_text,
    };
    Ok((snapshot, store.policy()?))
}

/// The project and its rule policy as `checkpoint` saved them. The store
/// keeps findings for the current state only, so a checkpoint's snapshot
/// carries none.
pub fn checkpoint_snapshot(
    store: &Store,
    checkpoint: &CheckpointId,
) -> Result<(ExportSnapshot, Policy), ProtocolError> {
    let saved = store.load_checkpoint(checkpoint)?;
    let pages = sorted_pages(saved.pages);
    let page_order: BTreeMap<&PageId, usize> = pages
        .iter()
        .enumerate()
        .map(|(index, page)| (&page.id, index))
        .collect();
    let mut boards = saved.artboards;
    boards.sort_by(|a, b| {
        let page = |artboard: &Artboard| {
            page_order
                .get(&artboard.page_id)
                .copied()
                .unwrap_or(usize::MAX)
        };
        page(&a.artboard)
            .cmp(&page(&b.artboard))
            .then_with(|| a.artboard.order.cmp(&b.artboard.order))
            .then_with(|| a.artboard.id.cmp(&b.artboard.id))
    });
    let mut artboards = Vec::with_capacity(boards.len());
    let mut nodes: Vec<Node> = Vec::new();
    for snapshot in boards {
        artboards.push(snapshot.artboard);
        nodes.extend(snapshot.nodes);
    }
    let asset_text = asset_text(store, &saved.library)?;
    let snapshot = ExportSnapshot {
        project: saved.project,
        pages,
        artboards,
        nodes,
        library: saved.library,
        issues: Vec::new(),
        checkpoint: Some(saved.checkpoint),
        checks: None,
        asset_text,
    };
    Ok((snapshot, saved.policy))
}

fn sorted_pages(mut pages: Vec<Page>) -> Vec<Page> {
    pages.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));
    pages
}

/// The contents of the library's SVG assets, so the export writes them
/// inline. Assets whose bytes are missing or aren't UTF-8 are left to their
/// download URL.
fn asset_text(
    store: &Store,
    library: &Library,
) -> Result<BTreeMap<AssetId, String>, ProtocolError> {
    let mut text = BTreeMap::new();
    for asset in &library.assets {
        if !asset.mime.starts_with("image/svg") || asset.bytes > MAX_INLINE_SVG_BYTES {
            continue;
        }
        let Some(bytes) = store.content(&asset.sha256)? else {
            continue;
        };
        if let Ok(svg) = String::from_utf8(bytes) {
            text.insert(asset.id.clone(), svg);
        }
    }
    Ok(text)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asset_urls_name_the_project_and_the_version() {
        let project = ProjectId("prj_atom0000001".into());
        let asset = AssetId("ast_logo0001".into());
        assert_eq!(
            asset_url(&project, &asset),
            "/api/assets/prj_atom0000001/ast_logo0001"
        );
        let checkpoint = CheckpointId("cp_billing01".into());
        assert_eq!(
            asset_base_url(&project, Some(&checkpoint)),
            "/api/assets/prj_atom0000001/checkpoints/cp_billing01"
        );
    }
}
