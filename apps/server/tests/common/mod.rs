//! Test helpers: an in-process server, a small HTTP client, an MCP client and
//! a WebSocket client. Also used by `examples/latency.rs`.
#![allow(dead_code)]

use delight_server::{AppState, config::Config, engine::memory::MemoryEngine};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::{net::SocketAddr, sync::Arc, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::oneshot,
    task::JoinHandle,
};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream,
    tungstenite::{Message, client::IntoClientRequest},
};

pub const WAIT: Duration = Duration::from_secs(10);

pub struct TestServer {
    pub addr: SocketAddr,
    pub state: Arc<AppState>,
    pub dir: tempfile::TempDir,
    stop: Option<oneshot::Sender<()>>,
    task: Option<JoinHandle<std::io::Result<()>>>,
}

impl TestServer {
    pub async fn start() -> Self {
        Self::with(|_| {}).await
    }

    pub async fn with(adjust: impl FnOnce(&mut Config)) -> Self {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut config = Config::local(dir.path().join("projects"), dir.path().join("data"));
        adjust(&mut config);
        let listener = TcpListener::bind(config.addr).await.expect("bind");
        config.addr = listener.local_addr().expect("addr");
        let state = AppState::new(config, Arc::new(MemoryEngine::new())).expect("state");
        let (stop, stopped) = oneshot::channel::<()>();
        let task = tokio::spawn(delight_server::serve(listener, state.clone(), async move {
            let _ = stopped.await;
        }));
        Self {
            addr: state.config.addr,
            state,
            dir,
            stop: Some(stop),
            task: Some(task),
        }
    }

    pub fn host(&self) -> String {
        self.addr.to_string()
    }

    /// Pairs an agent and returns its token.
    pub fn pair(&self, name: &str) -> String {
        self.state
            .agents
            .pair(name, Vec::new())
            .expect("pair")
            .token
    }

    pub async fn get(&self, path: &str) -> Reply {
        request(self.addr, "GET", path, &[], None).await
    }

    pub async fn stop(mut self) {
        if let Some(stop) = self.stop.take() {
            let _ = stop.send(());
        }
        if let Some(task) = self.task.take() {
            let _ = tokio::time::timeout(WAIT, task).await;
        }
    }
}

#[derive(Debug)]
pub struct Reply {
    pub status: u16,
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl Reply {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    pub fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }

    pub fn json(&self) -> Value {
        serde_json::from_slice(&self.body)
            .unwrap_or_else(|_| panic!("expected JSON, got {}: {}", self.status, self.text()))
    }
}

fn decode_chunked(mut body: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    while let Some(end) = body.windows(2).position(|w| w == b"\r\n") {
        let size_text = String::from_utf8_lossy(&body[..end]);
        let size = usize::from_str_radix(size_text.split(';').next().unwrap_or("0").trim(), 16)
            .unwrap_or(0);
        body = &body[end + 2..];
        if size == 0 || body.len() < size {
            break;
        }
        out.extend_from_slice(&body[..size]);
        body = &body[(size + 2).min(body.len())..];
    }
    out
}

/// Sends one HTTP/1.1 request and reads the whole response. A `Host` entry in
/// `headers` replaces the default.
pub async fn request(
    addr: SocketAddr,
    method: &str,
    path: &str,
    headers: &[(&str, &str)],
    body: Option<&[u8]>,
) -> Reply {
    let mut stream = TcpStream::connect(addr).await.expect("connect");
    let mut head = format!("{method} {path} HTTP/1.1\r\nConnection: close\r\n");
    if !headers.iter().any(|(k, _)| k.eq_ignore_ascii_case("host")) {
        head.push_str(&format!("Host: {addr}\r\n"));
    }
    for (key, value) in headers {
        head.push_str(&format!("{key}: {value}\r\n"));
    }
    let body = body.unwrap_or_default();
    head.push_str(&format!("Content-Length: {}\r\n\r\n", body.len()));
    // One write, so a short body arrives with the head and is not left unread
    // when the server answers early.
    let mut bytes = head.into_bytes();
    bytes.extend_from_slice(body);
    stream.write_all(&bytes).await.expect("write");
    let mut raw = Vec::new();
    tokio::time::timeout(WAIT, stream.read_to_end(&mut raw))
        .await
        .expect("response in time")
        .expect("read");
    let split = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .expect("response head");
    let head = String::from_utf8_lossy(&raw[..split]).into_owned();
    let mut lines = head.split("\r\n");
    let status = lines
        .next()
        .and_then(|l| l.split(' ').nth(1))
        .and_then(|s| s.parse().ok())
        .expect("status");
    let headers: Vec<(String, String)> = lines
        .filter_map(|l| l.split_once(':'))
        .map(|(k, v)| (k.trim().to_string(), v.trim().to_string()))
        .collect();
    let mut body = raw[split + 4..].to_vec();
    if headers
        .iter()
        .any(|(k, v)| k.eq_ignore_ascii_case("transfer-encoding") && v.contains("chunked"))
    {
        body = decode_chunked(&body);
    }
    Reply {
        status,
        headers,
        body,
    }
}

pub async fn post_json(
    addr: SocketAddr,
    path: &str,
    headers: &[(&str, &str)],
    body: &Value,
) -> Reply {
    let mut all = vec![("Content-Type", "application/json")];
    all.extend_from_slice(headers);
    request(addr, "POST", path, &all, Some(body.to_string().as_bytes())).await
}

/// A minimal MCP client over Streamable HTTP.
pub struct Mcp {
    pub addr: SocketAddr,
    pub token: String,
    pub session: Option<String>,
    pub protocol: String,
    pub extra_headers: Vec<(String, String)>,
    next_id: i64,
}

impl Mcp {
    pub fn new(addr: SocketAddr, token: &str) -> Self {
        Self {
            addr,
            token: token.to_string(),
            session: None,
            protocol: "2025-06-18".into(),
            extra_headers: Vec::new(),
            next_id: 1,
        }
    }

    /// Initializes a session as `client`, with optional `_meta`.
    pub async fn connect(addr: SocketAddr, token: &str, client: &str, meta: Value) -> Self {
        let mut mcp = Self::new(addr, token);
        let reply = mcp
            .send(&json!({
                "jsonrpc": "2.0",
                "id": 0,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-06-18",
                    "capabilities": {},
                    "clientInfo": { "name": client, "version": "1.0.0" },
                    "_meta": meta,
                },
            }))
            .await;
        assert_eq!(reply.status, 200, "initialize failed: {}", reply.text());
        mcp.session = reply.header("mcp-session-id").map(str::to_string);
        assert!(
            mcp.session.is_some(),
            "initialize should return a session ID"
        );
        let done = mcp
            .send(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))
            .await;
        assert_eq!(done.status, 202);
        mcp
    }

    pub async fn send(&self, body: &Value) -> Reply {
        let auth = format!("Bearer {}", self.token);
        let mut headers: Vec<(&str, &str)> = vec![
            ("Authorization", auth.as_str()),
            ("Accept", "application/json, text/event-stream"),
        ];
        if let Some(session) = &self.session {
            headers.push(("Mcp-Session-Id", session.as_str()));
            headers.push(("MCP-Protocol-Version", self.protocol.as_str()));
        }
        for (k, v) in &self.extra_headers {
            headers.push((k.as_str(), v.as_str()));
        }
        post_json(self.addr, "/mcp", &headers, body).await
    }

    pub async fn rpc(&mut self, method: &str, params: Value) -> Value {
        let id = self.next_id;
        self.next_id += 1;
        let reply = self
            .send(&json!({ "jsonrpc": "2.0", "id": id, "method": method, "params": params }))
            .await;
        assert_eq!(reply.status, 200, "{method} failed: {}", reply.text());
        let body = reply.json();
        assert_eq!(body["id"], id);
        body
    }

    /// Calls a tool. Returns whether it failed and its structured result.
    pub async fn call(&mut self, tool: &str, args: Value) -> (bool, Value) {
        let body = self
            .rpc("tools/call", json!({ "name": tool, "arguments": args }))
            .await;
        let result = &body["result"];
        assert!(
            result["content"][0]["text"].is_string(),
            "missing text content: {body}"
        );
        (
            result["isError"].as_bool().unwrap_or(false),
            result["structuredContent"].clone(),
        )
    }

    /// Calls a tool that must succeed.
    pub async fn ok(&mut self, tool: &str, args: Value) -> Value {
        let (failed, value) = self.call(tool, args.clone()).await;
        assert!(!failed, "{tool} {args} failed: {value}");
        value
    }

    /// Calls a tool that must fail, and returns its error code.
    pub async fn fails(&mut self, tool: &str, args: Value) -> String {
        let (failed, value) = self.call(tool, args.clone()).await;
        assert!(failed, "{tool} {args} should have failed: {value}");
        value["error"]["code"]
            .as_str()
            .unwrap_or_default()
            .to_string()
    }
}

pub type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

/// A WebSocket client for the editor channel.
pub struct Ws {
    pub socket: Socket,
}

impl Ws {
    pub async fn connect(addr: SocketAddr, query: &str) -> Self {
        Self::connect_with(addr, query, &[]).await
    }

    pub async fn connect_with(addr: SocketAddr, query: &str, headers: &[(&str, &str)]) -> Self {
        let mut request = format!("ws://{addr}/ws{query}")
            .into_client_request()
            .expect("request");
        for (key, value) in headers {
            request.headers_mut().insert(
                tokio_tungstenite::tungstenite::http::HeaderName::from_bytes(key.as_bytes())
                    .unwrap(),
                value.parse().unwrap(),
            );
        }
        let (socket, _) = tokio_tungstenite::connect_async(request)
            .await
            .expect("ws connect");
        let mut ws = Self { socket };
        let hello = ws.next().await;
        assert_eq!(hello["type"], "hello");
        ws
    }

    pub async fn send(&mut self, value: Value) {
        self.socket
            .send(Message::Text(value.to_string().into()))
            .await
            .expect("ws send");
    }

    /// The next JSON message, skipping pings.
    pub async fn next(&mut self) -> Value {
        loop {
            let message = tokio::time::timeout(WAIT, self.socket.next())
                .await
                .expect("ws message in time")
                .expect("ws open")
                .expect("ws read");
            match message {
                Message::Text(text) => return serde_json::from_str(text.as_str()).expect("json"),
                Message::Close(_) => panic!("the server closed the socket"),
                _ => continue,
            }
        }
    }

    /// The next message of a given type, skipping others.
    pub async fn next_of(&mut self, kind: &str) -> Value {
        loop {
            let message = self.next().await;
            if message["type"] == kind {
                return message;
            }
        }
    }

    /// Runs a tool over the socket and waits for its result.
    pub async fn call(&mut self, id: i64, tool: &str, args: Value) -> Value {
        self.send(json!({ "type": "call", "id": id, "tool": tool, "args": args }))
            .await;
        loop {
            let message = self.next_of("result").await;
            if message["id"] == id {
                return message;
            }
        }
    }
}

/// Creates a project and an artboard over MCP. Returns (project ID, artboard revision).
pub async fn project_with_artboard(mcp: &mut Mcp, name: &str, artboard: &str) -> (String, u64) {
    let created = mcp
        .ok("project", json!({ "action": "create", "name": name }))
        .await;
    let project = created["project"]["id"]
        .as_str()
        .expect("project id")
        .to_string();
    let out = mcp
        .ok(
            "write",
            json!({
                "project": project,
                "scope": "project",
                "revision": 0,
                "operationId": format!("setup-{artboard}"),
                "ops": [{ "op": "insert", "node": { "id": artboard, "kind": "artboard", "name": "Home" } }],
            }),
        )
        .await;
    let revision = out["artboards"][0]["revision"]
        .as_u64()
        .expect("artboard revision");
    (project, revision)
}
