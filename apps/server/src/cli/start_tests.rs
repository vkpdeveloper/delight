//! The start API against the real runtime, over HTTP on loopback.

use crate::config::Config;
use serde_json::{Value, json};
use std::{net::SocketAddr, path::Path};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::TcpStream,
};

struct Server {
    addr: SocketAddr,
    stop: Option<tokio::sync::oneshot::Sender<()>>,
    task: tokio::task::JoinHandle<std::io::Result<()>>,
}

impl Server {
    async fn start(projects: &Path, data: &Path) -> Self {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let mut config = Config::local(projects.to_path_buf(), data.to_path_buf());
        config.addr = addr;
        let state = crate::app::state(config).unwrap();
        let (stop, stopped) = tokio::sync::oneshot::channel::<()>();
        let task = tokio::spawn(crate::serve(listener, state, async move {
            let _ = stopped.await;
        }));
        Self {
            addr,
            stop: Some(stop),
            task,
        }
    }

    async fn stop(mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
        let _ = (&mut self.task).await;
    }

    async fn request(&self, method: &str, path: &str, body: Option<Value>) -> (u16, Vec<u8>) {
        let (status, _, body) = self.send(method, path, body, "").await;
        (status, body)
    }

    /// Sends a request with extra header lines (each ending in `\r\n`) and
    /// returns the status, the response head and the body.
    async fn send(
        &self,
        method: &str,
        path: &str,
        body: Option<Value>,
        extra: &str,
    ) -> (u16, String, Vec<u8>) {
        let mut stream = TcpStream::connect(self.addr).await.unwrap();
        let body = body.map(|b| b.to_string()).unwrap_or_default();
        let head = format!(
            "{method} {path} HTTP/1.1\r\nHost: {}\r\nAccept: application/json\r\nContent-Type: application/json\r\nContent-Length: {}\r\n{extra}Connection: close\r\n\r\n",
            self.addr,
            body.len()
        );
        stream.write_all(head.as_bytes()).await.unwrap();
        stream.write_all(body.as_bytes()).await.unwrap();
        let mut raw = Vec::new();
        stream.read_to_end(&mut raw).await.unwrap();
        let split = raw
            .windows(4)
            .position(|w| w == b"\r\n\r\n")
            .expect("an HTTP response");
        let head = String::from_utf8_lossy(&raw[..split]).to_string();
        let status: u16 = head
            .split_whitespace()
            .nth(1)
            .and_then(|s| s.parse().ok())
            .unwrap();
        let mut body = raw[split + 4..].to_vec();
        if head
            .to_ascii_lowercase()
            .contains("transfer-encoding: chunked")
        {
            body = dechunk(&body);
        }
        (status, head, body)
    }

    async fn json(&self, method: &str, path: &str, body: Option<Value>) -> (u16, Value) {
        let (status, bytes) = self.request(method, path, body).await;
        let value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        (status, value)
    }

    async fn ok(&self, path: &str, body: Value) -> Value {
        let (status, value) = self.json("POST", path, Some(body)).await;
        assert_eq!(status, 200, "{path}: {value}");
        value
    }
}

fn dechunk(mut data: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    while let Some(end) = data.windows(2).position(|w| w == b"\r\n") {
        let size = usize::from_str_radix(
            String::from_utf8_lossy(&data[..end])
                .split(';')
                .next()
                .unwrap()
                .trim(),
            16,
        )
        .unwrap_or(0);
        if size == 0 {
            break;
        }
        let start = end + 2;
        out.extend_from_slice(&data[start..start + size]);
        data = &data[start + size + 2..];
    }
    out
}

fn file_status(overview: &Value, file: &str) -> Option<String> {
    overview["files"]
        .as_array()?
        .iter()
        .find(|f| f["fileName"] == file)
        .map(|f| f["status"].as_str().unwrap_or_default().to_owned())
}

fn bump_version(path: &Path) {
    let conn = rusqlite::Connection::open(path).unwrap();
    conn.pragma_update(None, "user_version", delight_store::SCHEMA_VERSION + 1)
        .unwrap();
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn opens_renames_duplicates_exports_and_closes() {
    let projects = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let seeded = delight_runtime::seed::seed_atom(projects.path()).unwrap();
    let file = seeded.file_name().unwrap().to_string_lossy().to_string();
    let server = Server::start(projects.path(), data.path()).await;

    let (status, overview) = server.json("GET", "/api/start", None).await;
    assert_eq!(status, 200, "{overview}");
    assert_eq!(file_status(&overview, &file).as_deref(), Some("ready"));
    assert!(overview["mcpUrl"].as_str().unwrap().ends_with("/mcp"));

    let opened = server
        .ok("/api/start/open", json!({ "fileName": file }))
        .await;
    let id = opened["project"]["project"]["id"]
        .as_str()
        .unwrap()
        .to_owned();
    assert!(opened["project"]["link"].as_str().unwrap().contains(&id));

    let renamed = server
        .ok(
            "/api/start/rename",
            json!({ "projectId": id, "fileName": file, "name": "Atom renamed" }),
        )
        .await;
    assert_eq!(renamed["project"]["project"]["name"], "Atom renamed");

    let (_, overview) = server.json("GET", "/api/start", None).await;
    let recents = overview["recents"].as_array().unwrap();
    assert_eq!(recents.len(), 1);
    assert_eq!(recents[0]["name"], "Atom renamed");
    assert_eq!(recents[0]["open"], true);

    let copy = server
        .ok("/api/start/duplicate", json!({ "fileName": file }))
        .await;
    let copy_id = copy["project"]["project"]["id"].as_str().unwrap();
    assert_ne!(copy_id, id);
    assert_eq!(copy["project"]["project"]["name"], "Atom renamed copy");
    let copy_file = copy["project"]["fileName"].as_str().unwrap().to_owned();
    assert!(projects.path().join(&copy_file).is_file());

    let exported = server
        .ok(
            "/api/start/export",
            json!({ "projectId": id, "fileName": file }),
        )
        .await;
    let download = exported["download"].as_str().unwrap().to_owned();
    let (status, bytes) = server.request("GET", &download, None).await;
    assert_eq!(status, 200);
    assert!(bytes.len() > 1024, "the copy is {} bytes", bytes.len());
    assert!(bytes.starts_with(b"SQLite format 3\0"));

    server
        .ok("/api/start/close", json!({ "projectId": id }))
        .await;
    let (_, overview) = server.json("GET", "/api/start", None).await;
    let atom = overview["recents"]
        .as_array()
        .unwrap()
        .iter()
        .find(|r| r["fileName"] == file)
        .unwrap()
        .clone();
    assert_eq!(atom["open"], false);

    // A closed project opens again from the start screen.
    server
        .ok("/api/start/open", json!({ "fileName": file }))
        .await;

    let forgot = server
        .ok("/api/start/forget", json!({ "fileName": copy_file }))
        .await;
    assert_eq!(forgot["removed"], true);
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn refuses_a_newer_file_without_writing_to_it() {
    let projects = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let seeded = delight_runtime::seed::seed_atom(projects.path()).unwrap();
    let newer = projects.path().join("future.delight");
    std::fs::copy(&seeded, &newer).unwrap();
    bump_version(&newer);
    let before = std::fs::read(&newer).unwrap();
    let server = Server::start(projects.path(), data.path()).await;

    let (_, overview) = server.json("GET", "/api/start", None).await;
    assert_eq!(
        file_status(&overview, "future.delight").as_deref(),
        Some("newerFormat")
    );
    let (status, answer) = server
        .json(
            "POST",
            "/api/start/open",
            Some(json!({ "fileName": "future.delight" })),
        )
        .await;
    assert_ne!(status, 200);
    assert_eq!(answer["error"]["code"], "newer_format", "{answer}");
    let (status, answer) = server
        .json(
            "POST",
            "/api/start/duplicate",
            Some(json!({ "fileName": "future.delight" })),
        )
        .await;
    assert_ne!(status, 200, "{answer}");
    server.stop().await;
    assert_eq!(std::fs::read(&newer).unwrap(), before, "the file changed");
    assert!(!projects.path().join("future.delight-wal").exists());
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn locates_a_moved_file() {
    let projects = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let seeded = delight_runtime::seed::seed_atom(projects.path()).unwrap();
    let file = seeded.file_name().unwrap().to_string_lossy().to_string();

    // Open it once so it is a recent file, then stop and move it.
    let server = Server::start(projects.path(), data.path()).await;
    server
        .ok("/api/start/open", json!({ "fileName": file }))
        .await;
    server.stop().await;
    let moved = "moved-atom.delight";
    std::fs::rename(&seeded, projects.path().join(moved)).unwrap();
    for sidecar in ["-wal", "-shm"] {
        let from = projects.path().join(format!("{file}{sidecar}"));
        if from.exists() {
            std::fs::rename(from, projects.path().join(format!("{moved}{sidecar}"))).unwrap();
        }
    }

    let server = Server::start(projects.path(), data.path()).await;
    let (_, overview) = server.json("GET", "/api/start", None).await;
    let recent = &overview["recents"][0];
    assert_eq!(recent["fileName"], file.as_str());
    assert_eq!(recent["status"], "missing");

    let (status, answer) = server
        .json(
            "POST",
            "/api/start/locate",
            Some(json!({ "fileName": file, "to": "not-there.delight" })),
        )
        .await;
    assert_ne!(status, 200, "{answer}");

    let located = server
        .ok(
            "/api/start/locate",
            json!({ "fileName": file, "to": moved }),
        )
        .await;
    assert_eq!(located["recent"]["fileName"], moved);
    let (_, overview) = server.json("GET", "/api/start", None).await;
    assert_eq!(overview["recents"][0]["status"], "ready");
    server
        .ok("/api/start/open", json!({ "fileName": moved }))
        .await;
    server.stop().await;
}

/// The value of a response header, by lowercase name.
fn header_value(head: &str, name: &str) -> Option<String> {
    head.lines().find_map(|line| {
        let (key, value) = line.split_once(':')?;
        (key.trim().eq_ignore_ascii_case(name)).then(|| value.trim().to_owned())
    })
}

#[tokio::test(flavor = "multi_thread", worker_threads = 2)]
async fn serves_each_project_cover_for_the_projects_home() {
    let projects = tempfile::tempdir().unwrap();
    let data = tempfile::tempdir().unwrap();
    let seeded = delight_runtime::seed::seed_atom(projects.path()).unwrap();
    let file = seeded.file_name().unwrap().to_string_lossy().to_string();
    let server = Server::start(projects.path(), data.path()).await;

    // The overview names each project's cover and revision.
    let (_, overview) = server.json("GET", "/api/start", None).await;
    let entry = overview["files"]
        .as_array()
        .unwrap()
        .iter()
        .find(|f| f["fileName"] == file)
        .unwrap()
        .clone();
    assert_eq!(entry["cover"]["name"], "Profile", "{entry}");
    assert_eq!(entry["artboards"], 3);
    let revision = entry["revision"].as_str().unwrap().to_owned();

    // The cover reads while the project is closed, and again while it is
    // open, without disturbing the runtime.
    for open in [false, true] {
        if open {
            server
                .ok("/api/start/open", json!({ "fileName": file }))
                .await;
        }
        let (status, head, body) = server
            .send("GET", &format!("/api/start/cover/{file}"), None, "")
            .await;
        assert_eq!(status, 200, "{}", String::from_utf8_lossy(&body));
        let cover: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(cover["artboard"]["name"], "Profile");
        assert!(!cover["nodes"].as_array().unwrap().is_empty());
        assert!(cover["library"]["components"].as_array().unwrap().len() > 1);
        let etag = header_value(&head, "etag").unwrap();
        assert_eq!(etag, format!("\"{}\"", cover["revision"].as_str().unwrap()));
        if !open {
            assert_eq!(cover["revision"], revision.as_str());
        }

        // Asking again at the same revision reads nothing.
        let (status, _, body) = server
            .send(
                "GET",
                &format!("/api/start/cover/{file}"),
                None,
                &format!("If-None-Match: {etag}\r\n"),
            )
            .await;
        assert_eq!(status, 304);
        assert!(body.is_empty());
    }

    // Names that aren't plain project files, and unknown content, are refused.
    let (status, _) = server
        .json("GET", "/api/start/cover/..%2Fsecret.delight", None)
        .await;
    assert!(status == 400 || status == 404, "{status}");
    let (status, _) = server
        .json("GET", "/api/start/cover/gone.delight", None)
        .await;
    assert_eq!(status, 404);
    let missing = "0".repeat(64);
    let (status, _) = server
        .json("GET", &format!("/api/start/content/{file}/{missing}"), None)
        .await;
    assert_eq!(status, 404);
    server.stop().await;
}
