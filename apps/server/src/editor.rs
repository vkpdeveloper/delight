//! The compiled editor, embedded in the binary at build time.
//!
//! `build.rs` sets `editor_built` when `apps/editor/dist/index.html` exists, so
//! `cargo build` works before the editor has been built; the server then shows
//! a short page saying how to build it.

use axum::{
    http::{HeaderMap, HeaderValue, Method, StatusCode, Uri, header},
    response::{IntoResponse, Response},
};

#[cfg(editor_built)]
#[derive(rust_embed::RustEmbed)]
#[folder = "../editor/dist/"]
struct Assets;

/// Whether the editor was built into this binary.
pub fn embedded() -> bool {
    cfg!(editor_built)
}

fn is_asset_path(path: &str) -> bool {
    path.rsplit('/')
        .next()
        .is_some_and(|last| last.contains('.'))
}

/// With `--dev`, people open the editor from Vite's dev server, which always
/// has the current code; the copy in `apps/editor/dist` may be an old build.
/// The render page is the exception: the runtime's own headless browser
/// opens it, so it stays here and never waits on Vite.
pub fn to_dev_editor(dev: &str, uri: &Uri) -> Response {
    let rest = uri.path_and_query().map_or("/", |pq| pq.as_str());
    let mut response =
        axum::response::Redirect::temporary(&format!("{}{rest}", dev.trim_end_matches('/')))
            .into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    response
}

pub async fn serve(method: Method, uri: Uri, headers: HeaderMap) -> Response {
    if method != Method::GET && method != Method::HEAD {
        return (
            StatusCode::METHOD_NOT_ALLOWED,
            [(header::ALLOW, "GET, HEAD")],
        )
            .into_response();
    }
    let path = uri.path().trim_start_matches('/');
    if path.starts_with("api/") || path == "mcp" || path == "ws" {
        return StatusCode::NOT_FOUND.into_response();
    }
    serve_path(path, &headers)
}

#[cfg(editor_built)]
fn serve_path(path: &str, headers: &HeaderMap) -> Response {
    let (name, file) = match Assets::get(path) {
        Some(file) if !path.is_empty() => (path, file),
        // Client-side routes such as /p/<id> get the app; missing files get a 404.
        _ if path.is_empty() || !is_asset_path(path) => match Assets::get("index.html") {
            Some(file) => ("index.html", file),
            None => return StatusCode::NOT_FOUND.into_response(),
        },
        _ => return StatusCode::NOT_FOUND.into_response(),
    };
    let etag = format!(
        "\"{}\"",
        crate::util::hex(&file.metadata.sha256_hash()[..16])
    );
    let cache = if name.starts_with("assets/") {
        "public, max-age=31536000, immutable"
    } else {
        "no-cache"
    };
    let not_modified = headers
        .get(header::IF_NONE_MATCH)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|v| v.split(',').any(|tag| tag.trim() == etag));
    let mut response = if not_modified {
        StatusCode::NOT_MODIFIED.into_response()
    } else {
        let mut response = file.data.into_owned().into_response();
        if let Ok(mime) = HeaderValue::from_str(file.metadata.mimetype()) {
            response.headers_mut().insert(header::CONTENT_TYPE, mime);
        }
        response
    };
    let headers = response.headers_mut();
    if let Ok(etag) = HeaderValue::from_str(&etag) {
        headers.insert(header::ETAG, etag);
    }
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache));
    response
}

#[cfg(not(editor_built))]
fn serve_path(path: &str, _headers: &HeaderMap) -> Response {
    if path == "favicon.svg" {
        return (
            [(header::CONTENT_TYPE, "image/svg+xml")],
            include_str!("../../editor/public/favicon.svg"),
        )
            .into_response();
    }
    if !path.is_empty() && is_asset_path(path) {
        return StatusCode::NOT_FOUND.into_response();
    }
    let mut response = axum::response::Html(PLACEHOLDER).into_response();
    response
        .headers_mut()
        .insert(header::CACHE_CONTROL, HeaderValue::from_static("no-cache"));
    response
}

#[cfg(not(editor_built))]
const PLACEHOLDER: &str = "<!doctype html><html lang=\"en\"><head><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width,initial-scale=1\"><link rel=\"icon\" href=\"/favicon.svg\" type=\"image/svg+xml\"><title>Delight</title>\
<style>body{font-family:system-ui,sans-serif;max-width:40rem;margin:4rem auto;padding:0 1rem;line-height:1.5}code{background:#8882;padding:.1rem .3rem;border-radius:.25rem}</style></head>\
<body><img src=\"/favicon.svg\" width=\"44\" height=\"44\" alt=\"\"><h1>Delight is running</h1><p>This build doesn't include the editor yet. Build it with <code>bun run build</code> \
in <code>apps/editor</code>, then rebuild the server. The MCP endpoint at <code>/mcp</code> works either way.</p></body></html>";

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_assets_from_routes() {
        assert!(is_asset_path("assets/index-abc.js"));
        assert!(is_asset_path("favicon.ico"));
        assert!(!is_asset_path("p/prj_123"));
        assert!(!is_asset_path(""));
    }
}
