//! Asset bytes for the editor and for exports.
//!
//! - `GET /api/assets/{projectId}/{assetId}` serves an asset of the current
//!   library: what an upload's `url` and the editor's images point to.
//! - `GET /api/assets/{projectId}/checkpoints/{checkpointId}/{assetId}`
//!   serves an asset as a checkpoint saved it, for exports of that version.
//!
//! Both need `read`. SVGs are served with a policy that blocks scripts, so
//! an uploaded file can't run in the editor's origin when opened directly.

use super::App;
use crate::{
    AppState,
    access::Viewer,
    error::{Error, Result},
};
use axum::{
    Extension, Router,
    extract::Path,
    http::{HeaderValue, header},
    response::{IntoResponse, Response},
    routing::get,
};
use delight_auth::{Holder, Permission};
use delight_protocol::{Asset, AssetId, CheckpointId, ProjectId};
use std::sync::Arc;

/// The asset routes, behind the viewer check.
pub(super) fn routes(app: Arc<App>) -> Router<Arc<AppState>> {
    Router::new()
        .route("/api/assets/{project_id}/{asset_id}", get(current))
        .route(
            "/api/assets/{project_id}/checkpoints/{checkpoint_id}/{asset_id}",
            get(saved),
        )
        .layer(Extension(app))
}

async fn current(
    Extension(app): Extension<Arc<App>>,
    Extension(viewer): Extension<Viewer>,
    Path((project, asset)): Path<(String, String)>,
) -> Result<Response> {
    serve(app, &viewer, &project, None, &asset).await
}

async fn saved(
    Extension(app): Extension<Arc<App>>,
    Extension(viewer): Extension<Viewer>,
    Path((project, checkpoint, asset)): Path<(String, String, String)>,
) -> Result<Response> {
    serve(app, &viewer, &project, Some(checkpoint.as_str()), &asset).await
}

async fn serve(
    app: Arc<App>,
    viewer: &Viewer,
    project: &str,
    checkpoint: Option<&str>,
    asset: &str,
) -> Result<Response> {
    delight_auth::check(
        viewer.permissions,
        Permission::Read,
        "asset",
        Holder::Person,
    )
    .map_err(Error)?;
    let project = ProjectId::parse(project)
        .map_err(|_| Error::invalid(format!("`{project}` is not a project ID.")))?;
    let checkpoint = checkpoint
        .map(|checkpoint| {
            CheckpointId::parse(checkpoint)
                .map_err(|_| Error::invalid(format!("`{checkpoint}` is not a checkpoint ID.")))
        })
        .transpose()?;
    let asset = AssetId::parse(asset)
        .map_err(|_| Error::invalid(format!("`{asset}` is not an asset ID.")))?;
    let (record, bytes) = tokio::task::spawn_blocking(move || {
        app.runtime()
            .asset_content(&project, checkpoint.as_ref(), &asset)
    })
    .await
    .map_err(|err| Error::internal(format!("Reading the asset stopped unexpectedly: {err}.")))?
    .map_err(Error::from)?;
    Ok(response(&record, bytes))
}

/// The asset's bytes with its type. Content never changes under an asset ID,
/// so browsers may keep it for a while.
fn response(asset: &Asset, bytes: Vec<u8>) -> Response {
    let length = bytes.len() as u64;
    let mut response = bytes.into_response();
    let headers = response.headers_mut();
    let mime = HeaderValue::from_str(&asset.mime)
        .unwrap_or_else(|_| HeaderValue::from_static("application/octet-stream"));
    headers.insert(header::CONTENT_TYPE, mime);
    headers.insert(header::CONTENT_LENGTH, HeaderValue::from(length));
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("private, max-age=3600"),
    );
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("default-src 'none'; style-src 'unsafe-inline'; sandbox"),
    );
    if let Ok(value) = HeaderValue::from_str(&format!(
        "inline; filename=\"{}\"",
        download_name(&asset.name)
    )) {
        headers.insert(header::CONTENT_DISPOSITION, value);
    }
    response
}

/// A file name safe to put in a header: printable ASCII without quotes or
/// backslashes.
fn download_name(name: &str) -> String {
    let cleaned: String = name
        .chars()
        .map(|c| {
            if (c.is_ascii_graphic() && c != '"' && c != '\\') || c == ' ' {
                c
            } else {
                '_'
            }
        })
        .take(120)
        .collect();
    if cleaned.trim().is_empty() {
        "asset".to_owned()
    } else {
        cleaned
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use delight_protocol::{AssetKind, AssetLicense};

    fn asset(name: &str, mime: &str) -> Asset {
        Asset {
            id: AssetId("ast_logo0001".into()),
            name: name.into(),
            kind: AssetKind::Image,
            mime: mime.into(),
            sha256: "0".repeat(64),
            bytes: 3,
            width: None,
            height: None,
            license: AssetLicense::Unknown,
            fallback_family: None,
        }
    }

    #[test]
    fn serves_bytes_with_their_type_and_no_scripts() {
        let response = response(&asset("logo.svg", "image/svg+xml"), b"<s>".to_vec());
        let headers = response.headers();
        assert_eq!(headers[header::CONTENT_TYPE], "image/svg+xml");
        assert_eq!(headers[header::CONTENT_LENGTH], "3");
        assert_eq!(headers[header::X_CONTENT_TYPE_OPTIONS], "nosniff");
        assert!(
            headers[header::CONTENT_SECURITY_POLICY]
                .to_str()
                .unwrap()
                .contains("sandbox")
        );
        assert_eq!(
            headers[header::CONTENT_DISPOSITION],
            "inline; filename=\"logo.svg\""
        );
    }

    #[test]
    fn header_file_names_are_plain() {
        assert_eq!(download_name("a \"b\"\\c\n.png"), "a _b__c_.png");
        assert_eq!(download_name("\u{1F600}"), "_");
        assert_eq!(download_name(""), "asset");
    }
}
