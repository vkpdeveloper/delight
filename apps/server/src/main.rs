use axum::{
    Router,
    http::{StatusCode, Uri},
    response::{IntoResponse, Response},
    routing::get,
};

#[tokio::main]
async fn main() -> std::io::Result<()> {
    let addr = std::env::var("DELIGHT_ADDR").unwrap_or_else(|_| "127.0.0.1:7410".into());
    let listener = tokio::net::TcpListener::bind(addr).await?;
    axum::serve(listener, app()).await
}

fn app() -> Router {
    Router::new()
        .route("/health", get(|| async { "ok" }))
        .fallback(editor)
}

#[cfg(editor_built)]
async fn editor(uri: Uri) -> Response {
    #[derive(rust_embed::RustEmbed)]
    #[folder = "../editor/dist/"]
    struct Editor;

    let path = uri.path().trim_start_matches('/');
    match Editor::get(path).or_else(|| Editor::get("index.html")) {
        Some(file) => (
            [(axum::http::header::CONTENT_TYPE, file.metadata.mimetype())],
            file.data,
        )
            .into_response(),
        None => StatusCode::NOT_FOUND.into_response(),
    }
}

#[cfg(not(editor_built))]
async fn editor(_: Uri) -> Response {
    (StatusCode::NOT_FOUND, "Editor has not been built").into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::{Body, to_bytes},
        http::Request,
    };
    use tower::ServiceExt;

    #[tokio::test]
    async fn health() {
        let request = Request::get("/health").body(Body::empty()).unwrap();
        let response = app().oneshot(request).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        assert_eq!(to_bytes(response.into_body(), 2).await.unwrap(), "ok");
    }
}
