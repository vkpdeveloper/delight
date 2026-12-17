//! Writes a React export of a snapshot into a folder, so a real Vite and
//! Tailwind app can type-check and build it.
//!
//! ```sh
//! cargo run -p delight-export --example export_fixture -- \
//!     crates/export/fixtures/billing.json fixtures/export-app
//! ```
//!
//! Options: `--artboard <artboardId>` (defaults to the first artboard) and
//! `--mode <collectionId>=<modeId>`, which may repeat.

use delight_export::{ExportOptions, ExportSnapshot, export_snapshot};
use delight_protocol::mcp::{ExportInput, ExportKind};
use delight_protocol::{ArtboardId, CollectionId, ModeId};
use std::collections::BTreeMap;
use std::error::Error;
use std::path::{Component, Path, PathBuf};

const USAGE: &str = "usage: export_fixture <snapshot.json> <out-dir> [--artboard <artboardId>] [--mode <collectionId>=<modeId>]";

fn main() -> Result<(), Box<dyn Error>> {
    let mut args = std::env::args().skip(1);
    let snapshot_path = PathBuf::from(args.next().ok_or(USAGE)?);
    let out_dir = PathBuf::from(args.next().ok_or(USAGE)?);
    let mut artboard = None;
    let mut modes = BTreeMap::new();
    while let Some(flag) = args.next() {
        match flag.as_str() {
            "--artboard" => artboard = Some(ArtboardId::parse(&args.next().ok_or(USAGE)?)?),
            "--mode" => {
                let value = args.next().ok_or(USAGE)?;
                let (collection, mode) = value.split_once('=').ok_or(USAGE)?;
                modes.insert(CollectionId::parse(collection)?, ModeId::parse(mode)?);
            }
            _ => return Err(USAGE.into()),
        }
    }

    let snapshot: ExportSnapshot = serde_json::from_str(&std::fs::read_to_string(snapshot_path)?)?;
    let artboard_id = match artboard {
        Some(id) => id,
        None => snapshot
            .artboards
            .first()
            .ok_or("the snapshot has no artboards")?
            .id
            .clone(),
    };
    let input = ExportInput {
        project_id: snapshot.project.id.clone(),
        kind: ExportKind::React,
        checkpoint_id: None,
        artboard_id: Some(artboard_id),
        node_id: None,
        widths: Vec::new(),
        modes: if modes.is_empty() {
            Vec::new()
        } else {
            vec![modes]
        },
    };
    let export = export_snapshot(&snapshot, &input, &ExportOptions::default())?;

    for file in &export.output.files {
        let relative = Path::new(&file.path);
        if !relative
            .components()
            .all(|part| matches!(part, Component::Normal(_)))
        {
            return Err(
                format!("refusing to write outside the output folder: {}", file.path).into(),
            );
        }
        let Some(contents) = &file.contents else {
            eprintln!(
                "skipped {} ({} bytes): download it from {}",
                file.path,
                file.bytes,
                file.url.as_deref().unwrap_or("the project")
            );
            continue;
        };
        let path = out_dir.join(relative);
        if let Some(parent) = path.parent() {
            std::fs::create_dir_all(parent)?;
        }
        std::fs::write(path, contents)?;
        println!("wrote {}", file.path);
    }

    let manifest = &export.output.manifest;
    println!("entry: {}", export.report.entry);
    println!("dependencies: {}", manifest.dependencies.join(" "));
    for font in &manifest.missing_fonts {
        println!("missing font: {font}");
    }
    for note in &manifest.unverified {
        println!("unverified: {note}");
    }
    for note in &manifest.lossy {
        println!("lossy: {note}");
    }
    for issue in &export.output.open_issues {
        println!("open issue: {} ({})", issue.message, issue.rule);
    }
    Ok(())
}
