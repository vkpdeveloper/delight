//! Exports and asset bytes over HTTP, on the real runtime: an agent uploads
//! an image and exports the project file, and both download from the URLs
//! the tools answered with.

mod common;

use common::*;
use delight_server::app;
use serde_json::json;

/// Standard base64 with padding, enough for a test upload.
fn base64(bytes: &[u8]) -> String {
    const ALPHABET: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::new();
    for chunk in bytes.chunks(3) {
        let n = chunk
            .iter()
            .enumerate()
            .fold(0u32, |n, (i, b)| n | (u32::from(*b) << (16 - 8 * i)));
        for i in 0..4 {
            if i <= chunk.len() {
                out.push(char::from(ALPHABET[((n >> (18 - 6 * i)) & 63) as usize]));
            } else {
                out.push('=');
            }
        }
    }
    out
}

#[test]
fn base64_matches_the_standard() {
    assert_eq!(base64(b"Man"), "TWFu");
    assert_eq!(base64(b"Ma"), "TWE=");
    assert_eq!(base64(b"M"), "TQ==");
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn uploads_and_project_exports_download_from_their_urls() {
    let server = TestServer::build(|_| {}, |config| app::state(config).expect("state")).await;
    let token = server.pair("Codex");
    let mut codex = Mcp::connect_as(server.addr, &token, "codex-mcp-client", "0.42.0").await;
    let project = codex.create_project("Exports").await;
    let context = codex.declare(&project, "test-model", "low").await;
    let library = context["project"]["libraryRevision"]
        .as_u64()
        .expect("library revision");

    // The upload's URL serves its bytes with their type.
    let png = b"\x89PNG\r\n\x1a\nan export test".to_vec();
    let uploaded = codex
        .ok(
            "assets",
            json!({
                "action": "upload",
                "projectId": project,
                "name": "card.png",
                "mime": "image/png",
                "dataBase64": base64(&png),
                "operationId": "op_export_upload",
                "expect": { "generation": 0, "library": library },
            }),
        )
        .await;
    let url = uploaded["url"].as_str().expect("an asset URL");
    assert!(
        url.starts_with(&format!("/api/assets/{project}/ast_")),
        "{url}"
    );
    let asset = server.get(url).await;
    assert_eq!(asset.status, 200, "{}", asset.text());
    assert_eq!(asset.header("content-type"), Some("image/png"));
    assert_eq!(asset.body, png);

    let missing = server
        .get(&format!("/api/assets/{project}/ast_missing0001"))
        .await;
    assert_eq!(missing.status, 404, "{}", missing.text());

    // The project file downloads from the export's URL.
    let exported = codex
        .ok("export", json!({ "projectId": project, "kind": "delight" }))
        .await;
    let file = &exported["files"][0];
    assert_eq!(file["path"], "exports.delight");
    let download = server
        .get(file["url"].as_str().expect("a download URL"))
        .await;
    assert_eq!(download.status, 200, "{}", download.text());
    assert_eq!(
        download.body.len() as u64,
        file["bytes"].as_u64().expect("bytes")
    );
    server.stop().await;
}
