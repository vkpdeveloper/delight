//! Exports on the real runtime: React of an artboard as it is now and as a
//! checkpoint saved it, the project as a `.delight` file, and asset bytes
//! for the URLs exports and uploads point to.

mod common;

use common::*;
use delight_mcp::{AssetUpload, Backend, CheckpointRequest};
use delight_protocol::mcp::{ExportInput, ExportKind, ExportOutput};
use delight_protocol::{ArtboardId, AssetId, ErrorCode, Expectations, OperationId, WriteRequest};
use delight_runtime::Role;
use delight_runtime::seed::atom;
use serde_json::json;
use std::collections::BTreeMap;

fn input(kind: ExportKind) -> ExportInput {
    ExportInput {
        project_id: project(),
        kind,
        checkpoint_id: None,
        artboard_id: Some(ArtboardId(atom::ARTBOARD_BILLING.into())),
        node_id: None,
        widths: Vec::new(),
        modes: Vec::new(),
    }
}

fn paths(output: &ExportOutput) -> Vec<&str> {
    output.files.iter().map(|file| file.path.as_str()).collect()
}

/// The exported Billing screen's source.
fn billing_source(output: &ExportOutput) -> &str {
    output
        .files
        .iter()
        .find(|file| file.path == "src/delight/Billing.tsx")
        .and_then(|file| file.contents.as_deref())
        .unwrap_or_else(|| panic!("no Billing screen in {:?}", paths(output)))
}

#[test]
fn react_export_of_billing_writes_the_screen_and_theme() {
    let env = env();
    let output = env
        .runtime
        .export(&input(ExportKind::React))
        .expect("the React export succeeds");
    let files = paths(&output);
    assert!(files.contains(&"src/delight/theme.css"), "{files:?}");
    assert!(files.contains(&"delight-export.json"), "{files:?}");
    assert!(billing_source(&output).contains("Update card"));
    assert_eq!(output.checkpoint_id, None);

    let system = env
        .runtime
        .export(&input(ExportKind::DesignSystem))
        .expect("the design system export succeeds");
    assert!(!system.files.is_empty());
    env.runtime.shutdown();
}

#[test]
fn a_checkpoint_exports_as_it_was_saved() {
    let env = env();
    let pid = project();
    let viewer = person("Kuru");
    let saved = env
        .runtime
        .create_checkpoint(
            &CheckpointRequest {
                project_id: &pid,
                name: "Before the new label",
                note: "",
                operation_id: Some(&OperationId("op_export_checkpoint".into())),
            },
            &viewer,
        )
        .expect("checkpoint");
    let rev = revision(&env.runtime, atom::ARTBOARD_BILLING);
    let request: WriteRequest = serde_json::from_value(write_args(
        "op_export_pay_now",
        0,
        json!({ (atom::ARTBOARD_BILLING): rev }),
        json!([{ "op": "setInstance", "nodeId": atom::BILLING_BUTTON, "props": { "label": "Pay now" } }]),
        "Renaming the card button",
    ))
    .expect("request");
    env.runtime
        .write_as(&request, &viewer, Role::Maintainer)
        .expect("the write commits");

    let now = env
        .runtime
        .export(&input(ExportKind::React))
        .expect("current export");
    assert!(billing_source(&now).contains("Pay now"));

    let mut earlier = input(ExportKind::React);
    earlier.checkpoint_id = Some(saved.id.clone());
    let then = env.runtime.export(&earlier).expect("checkpoint export");
    assert_eq!(then.checkpoint_id, Some(saved.id.clone()));
    let source = billing_source(&then);
    assert!(source.contains("Update card"), "{source}");
    assert!(!source.contains("Pay now"), "{source}");

    // A checkpoint can't be written as a project file yet, and says so.
    let mut file = input(ExportKind::Delight);
    file.checkpoint_id = Some(saved.id);
    let refused = env.runtime.export(&file).unwrap_err();
    assert_eq!(refused.code, ErrorCode::UnsupportedFormat);
    assert!(refused.details.next_action.is_some());
    env.runtime.shutdown();
}

#[test]
fn delight_export_is_a_downloadable_project_file() {
    let env = env();
    let mut request = input(ExportKind::Delight);
    request.artboard_id = None;
    let output = env.runtime.export(&request).expect("the file export");
    assert_eq!(output.files.len(), 1);
    let file = &output.files[0];
    assert_eq!(file.path, "atom.delight");
    assert_eq!(file.contents, None, "the project file is not inlined");
    let url = file.url.as_deref().expect("a download URL");
    let name = url
        .strip_prefix("/api/start/exports/")
        .expect("the start page's download route");
    let bytes = std::fs::read(env.dir.path().join("exports").join(name)).expect("the copy");
    assert_eq!(file.bytes, bytes.len() as u64);
    assert_eq!(file.sha256, delight_store::sha256_hex(&bytes));
    env.runtime.shutdown();
}

#[test]
fn uploaded_assets_are_served_where_their_url_points() {
    let env = env();
    let pid = project();
    let record = env.runtime.project(&pid).expect("project");
    let bytes = b"\x89PNG\r\n\x1a\nnot really a picture".to_vec();
    let (asset, _) = env
        .runtime
        .upload_asset(
            &AssetUpload {
                project_id: &pid,
                name: "card.png",
                mime: "image/png",
                bytes: &bytes,
                operation_id: &OperationId("op_export_upload".into()),
                expect: &Expectations {
                    generation: record.generation,
                    artboards: BTreeMap::new(),
                    library: Some(record.library_revision),
                    document: None,
                },
            },
            &person("Kuru"),
        )
        .expect("the upload commits");
    assert_eq!(
        env.runtime.asset_url(&pid, &asset.id),
        format!("/api/assets/{pid}/{}", asset.id)
    );
    let (served, content) = env
        .runtime
        .asset_content(&pid, None, &asset.id)
        .expect("the bytes");
    assert_eq!(served.mime, "image/png");
    assert_eq!(content, bytes);

    let missing = env
        .runtime
        .asset_content(&pid, None, &AssetId("ast_missing0001".into()))
        .unwrap_err();
    assert_eq!(missing.code, ErrorCode::NotFound);
    env.runtime.shutdown();
}
