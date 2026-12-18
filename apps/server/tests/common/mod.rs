//! Test helpers: an in-process server, a small HTTP client, an MCP client and
//! a client for the live channel. Also used by `examples/latency.rs`.
#![allow(dead_code)]

use delight_server::{AppState, config::Config};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Map, Value, json};
use std::{net::SocketAddr, sync::Arc, time::Duration};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    sync::oneshot,
    task::JoinHandle,
};
use tokio_tungstenite::{
    MaybeTlsStream, WebSocketStream,
    tungstenite::{
        Error as WsError, Message, client::IntoClientRequest, protocol::WebSocketConfig,
    },
};

pub const WAIT: Duration = Duration::from_secs(10);
pub const MCP_VERSION: &str = "2025-06-18";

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

    /// A server on the in-memory stand-in, with `adjust` applied to its config.
    pub async fn with(adjust: impl FnOnce(&mut Config)) -> Self {
        Self::build(adjust, |config| AppState::new(config).expect("state")).await
    }

    /// A server whose state comes from `make`, for example with other
    /// boundaries through `AppState::with`.
    pub async fn build(
        adjust: impl FnOnce(&mut Config),
        make: impl FnOnce(Config) -> Arc<AppState>,
    ) -> Self {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut config = Config::local(dir.path().join("projects"), dir.path().join("data"));
        adjust(&mut config);
        let listener = TcpListener::bind(config.addr).await.expect("bind");
        config.addr = listener.local_addr().expect("addr");
        let state = make(config);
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

pub fn initialize(id: i64, client: &str, version: &str) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "method": "initialize",
        "params": {
            "protocolVersion": MCP_VERSION,
            "capabilities": {},
            "clientInfo": { "name": client, "version": version },
        },
    })
}

/// A minimal MCP client over Streamable HTTP.
pub struct Mcp {
    pub addr: SocketAddr,
    pub token: String,
    pub session: Option<String>,
    pub protocol: String,
    pub instructions: String,
    next_id: i64,
}

impl Mcp {
    pub fn new(addr: SocketAddr, token: &str) -> Self {
        Self {
            addr,
            token: token.to_string(),
            session: None,
            protocol: MCP_VERSION.into(),
            instructions: String::new(),
            next_id: 1,
        }
    }

    /// Initializes a session as `client`.
    pub async fn connect(addr: SocketAddr, token: &str, client: &str) -> Self {
        Self::connect_as(addr, token, client, "1.0.0").await
    }

    pub async fn connect_as(addr: SocketAddr, token: &str, client: &str, version: &str) -> Self {
        let mut mcp = Self::new(addr, token);
        let reply = mcp.send(&initialize(0, client, version)).await;
        assert_eq!(reply.status, 200, "initialize failed: {}", reply.text());
        mcp.session = reply.header("mcp-session-id").map(str::to_string);
        assert!(
            mcp.session.is_some(),
            "initialize should return a session ID"
        );
        let body = reply.json();
        mcp.protocol = body["result"]["protocolVersion"]
            .as_str()
            .unwrap_or(MCP_VERSION)
            .to_string();
        mcp.instructions = body["result"]["instructions"]
            .as_str()
            .unwrap_or_default()
            .to_string();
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

    /// Calls a tool. Returns whether it failed, and its structured result or,
    /// for a failure, the `{ "error": ProtocolError }` from its text.
    pub async fn call(&mut self, tool: &str, args: Value) -> (bool, Value) {
        let body = self
            .rpc("tools/call", json!({ "name": tool, "arguments": args }))
            .await;
        let result = &body["result"];
        let text = result["content"][0]["text"]
            .as_str()
            .unwrap_or_else(|| panic!("missing text content: {body}"));
        let failed = result["isError"].as_bool().unwrap_or(false);
        if failed {
            let error: Value = serde_json::from_str(text).expect("error text is JSON");
            (true, error)
        } else {
            let structured = result["structuredContent"].clone();
            assert_eq!(
                serde_json::from_str::<Value>(text).expect("text is JSON"),
                structured,
                "text and structured content should match"
            );
            (false, structured)
        }
    }

    /// Calls a tool that must succeed.
    pub async fn ok(&mut self, tool: &str, args: Value) -> Value {
        let (failed, value) = self.call(tool, args.clone()).await;
        assert!(!failed, "{tool} {args} failed: {value}");
        value
    }

    /// Calls a tool that must fail, and returns its error.
    pub async fn error(&mut self, tool: &str, args: Value) -> Value {
        let (failed, value) = self.call(tool, args.clone()).await;
        assert!(failed, "{tool} {args} should have failed: {value}");
        value["error"].clone()
    }

    /// Calls a tool that must fail, and returns its error code.
    pub async fn fails(&mut self, tool: &str, args: Value) -> String {
        self.error(tool, args).await["code"]
            .as_str()
            .unwrap_or_default()
            .to_string()
    }

    /// Declares this agent in `project` and returns the `context` output.
    pub async fn declare(&mut self, project: &str, model: &str, effort: &str) -> Value {
        self.ok(
            "context",
            json!({
                "projectId": project,
                "agent": { "model": model, "reasoningEffort": effort },
            }),
        )
        .await
    }

    /// Creates a project and returns its ID.
    pub async fn create_project(&mut self, name: &str) -> String {
        let created = self
            .ok("project", json!({ "action": "create", "name": name }))
            .await;
        created["projects"][0]["project"]["id"]
            .as_str()
            .expect("project id")
            .to_string()
    }
}

/// The parts of a project a test writes to.
#[derive(Debug, Clone)]
pub struct Board {
    pub project: String,
    pub page: String,
    pub artboard: String,
    pub revision: u64,
}

/// Creates a project, declares the agent in it and adds one artboard.
pub async fn project_with_artboard(mcp: &mut Mcp, name: &str) -> Board {
    let project = mcp.create_project(name).await;
    let context = mcp.declare(&project, "test-model", "low").await;
    let page = context["pages"][0]["page"]["id"]
        .as_str()
        .expect("page id")
        .to_string();
    let document = context["project"]["documentRevision"]
        .as_u64()
        .expect("document revision");
    let canvas = mcp
        .ok(
            "canvas",
            json!({
                "projectId": project,
                "operationId": format!("setup-{}", unique()),
                "expect": { "generation": 0, "document": document },
                "ops": [{
                    "op": "createArtboard", "pageId": page, "name": "Home",
                    "x": 0, "y": 0, "width": 1440, "height": 900,
                }],
            }),
        )
        .await;
    let result = &canvas["result"];
    let artboard = result["created"][0]["id"]
        .as_str()
        .expect("artboard id")
        .to_string();
    let revision = result["artboards"][&artboard].as_u64().unwrap_or(1);
    Board {
        project,
        page,
        artboard,
        revision,
    }
}

fn unique() -> String {
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(1);
    format!(
        "{}-{}",
        std::process::id(),
        NEXT.fetch_add(1, Ordering::Relaxed)
    )
}

/// A `write` that adds one text node at the end of the artboard.
pub fn add_text(board: &Board, operation_id: &str, text: &str) -> Value {
    let mut artboards = Map::new();
    artboards.insert(board.artboard.clone(), json!(board.revision));
    json!({
        "projectId": board.project,
        "operationId": operation_id,
        "expect": { "generation": 0, "artboards": artboards },
        "ops": [{
            "op": "insertNodes",
            "parent": { "artboardId": board.artboard },
            "position": { "kind": "end" },
            "nodes": [{
                "kind": "text",
                "name": "Text",
                "props": { "content": { "kind": "string", "value": text } },
            }],
        }],
        "label": "Adding text",
    })
}

/// Sends `add_text` and moves the board to the new revision.
pub async fn write_text(mcp: &mut Mcp, board: &mut Board, operation_id: &str, text: &str) -> Value {
    let result = mcp.ok("write", add_text(board, operation_id, text)).await;
    board.revision = result["artboards"][&board.artboard]
        .as_u64()
        .expect("new artboard revision");
    result
}

pub type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

/// A client for the editor's live channel.
pub struct Ws {
    pub socket: Socket,
    pub welcome: Value,
}

impl Ws {
    /// Connects, says `hello` and waits for `welcome`.
    pub async fn connect(addr: SocketAddr) -> Self {
        Self::connect_with(addr, &[]).await
    }

    pub async fn connect_with(addr: SocketAddr, headers: &[(&str, &str)]) -> Self {
        let mut socket = Self::open(addr, headers).await;
        send(
            &mut socket,
            json!({ "type": "hello", "protocolVersion": 1, "clientId": "tab-1" }),
        )
        .await;
        let mut ws = Self {
            socket,
            welcome: Value::Null,
        };
        let welcome = ws.next().await;
        assert_eq!(welcome["type"], "welcome", "{welcome}");
        ws.welcome = welcome;
        ws
    }

    /// Opens the socket without saying `hello`.
    pub async fn open(addr: SocketAddr, headers: &[(&str, &str)]) -> Socket {
        let mut request = format!("ws://{addr}/ws")
            .into_client_request()
            .expect("request");
        for (key, value) in headers {
            request.headers_mut().insert(
                tokio_tungstenite::tungstenite::http::HeaderName::from_bytes(key.as_bytes())
                    .unwrap(),
                value.parse().unwrap(),
            );
        }
        // Like a browser tab, take snapshots of any size: a resync after a
        // load test can be larger than the library's default frame limit.
        let config = WebSocketConfig::default()
            .max_frame_size(Some(256 << 20))
            .max_message_size(Some(256 << 20));
        let (socket, _) =
            tokio_tungstenite::connect_async_with_config(request, Some(config), false)
                .await
                .expect("ws connect");
        socket
    }

    pub async fn send(&mut self, value: Value) {
        send(&mut self.socket, value).await;
    }

    /// The next JSON message, skipping pings.
    pub async fn next(&mut self) -> Value {
        next(&mut self.socket)
            .await
            .expect("the server closed the socket")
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

    /// Subscribes and returns `subscribed`.
    pub async fn subscribe(&mut self, request_id: &str, subscription: Value) -> Value {
        self.send(
            json!({ "type": "subscribe", "requestId": request_id, "subscription": subscription }),
        )
        .await;
        loop {
            let message = self.next().await;
            if message["requestId"] == request_id {
                assert_eq!(message["type"], "subscribed", "{message}");
                return message;
            }
        }
    }
}

pub async fn send(socket: &mut Socket, value: Value) {
    socket
        .send(Message::Text(value.to_string().into()))
        .await
        .expect("ws send");
}

/// The next JSON message, or `None` once the server closes the socket.
pub async fn next(socket: &mut Socket) -> Option<Value> {
    loop {
        let message = tokio::time::timeout(WAIT, socket.next())
            .await
            .expect("ws message in time")?;
        match message {
            Ok(Message::Text(text)) => {
                return Some(serde_json::from_str(text.as_str()).expect("json"));
            }
            Err(WsError::Capacity(err)) => panic!("a message was over the client's limit: {err}"),
            Ok(Message::Close(_)) | Err(_) => return None,
            Ok(_) => continue,
        }
    }
}
