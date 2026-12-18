//! The access boundaries, checked against a real server: scoped agent
//! credentials, revocation, cross-origin live connections, design links
//! without a sign-in, and sign-ins with fewer permissions.

use delight_auth::{Permission, Permissions};
use delight_server::{AppState, access, config::Config};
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
    tungstenite::{Error as WsError, Message, client::IntoClientRequest, http::HeaderValue},
};

const WAIT: Duration = Duration::from_secs(10);
const LINK: &str = "/p/prj_0193f2a4c1d27b3e?artboard=ab_0193f2a4c1d27b3e";

struct Server {
    addr: SocketAddr,
    state: Arc<AppState>,
    _dir: tempfile::TempDir,
    stop: oneshot::Sender<()>,
    task: JoinHandle<std::io::Result<()>>,
}

impl Server {
    async fn start(adjust: impl FnOnce(&mut Config)) -> Self {
        let dir = tempfile::tempdir().expect("temp dir");
        let mut config = Config::local(dir.path().join("projects"), dir.path().join("data"));
        adjust(&mut config);
        let listener = TcpListener::bind(config.addr).await.expect("bind");
        config.addr = listener.local_addr().expect("addr");
        let state = AppState::new(config).expect("state");
        let (stop, stopped) = oneshot::channel::<()>();
        let task = tokio::spawn(delight_server::serve(listener, state.clone(), async move {
            let _ = stopped.await;
        }));
        Self {
            addr: state.config.addr,
            state,
            _dir: dir,
            stop,
            task,
        }
    }

    /// A server that other machines may reach, at `http://delight.test`.
    async fn remote() -> Self {
        Self::start(|config| {
            config.remote = true;
            config.public_url = Some("http://delight.test".into());
            config.insecure_http = true;
        })
        .await
    }

    fn pair(&self, name: &str, permissions: Permissions) -> (String, String) {
        let paired = self
            .state
            .agents
            .pair_with(name, Vec::new(), permissions)
            .expect("pair");
        (paired.agent.id, paired.token)
    }

    async fn stop(self) {
        let _ = self.stop.send(());
        let _ = tokio::time::timeout(WAIT, self.task).await;
    }
}

struct Reply {
    status: u16,
    headers: Vec<(String, String)>,
    body: Vec<u8>,
}

impl Reply {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(k, _)| k.eq_ignore_ascii_case(name))
            .map(|(_, v)| v.as_str())
    }

    fn cookies(&self) -> Vec<&str> {
        self.headers
            .iter()
            .filter(|(k, _)| k.eq_ignore_ascii_case("set-cookie"))
            .map(|(_, v)| v.as_str())
            .collect()
    }

    fn text(&self) -> String {
        String::from_utf8_lossy(&self.body).into_owned()
    }

    fn json(&self) -> Value {
        serde_json::from_slice(&self.body)
            .unwrap_or_else(|_| panic!("expected JSON, got {}: {}", self.status, self.text()))
    }
}

/// One HTTP/1.1 request, read to the end. A `Host` entry replaces the default.
async fn request(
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
        body = dechunk(&body);
    }
    Reply {
        status,
        headers,
        body,
    }
}

fn dechunk(mut body: &[u8]) -> Vec<u8> {
    let mut out = Vec::new();
    while let Some(end) = body.windows(2).position(|w| w == b"\r\n") {
        let size = String::from_utf8_lossy(&body[..end]);
        let size =
            usize::from_str_radix(size.split(';').next().unwrap_or("0").trim(), 16).unwrap_or(0);
        body = &body[end + 2..];
        if size == 0 || body.len() < size {
            break;
        }
        out.extend_from_slice(&body[..size]);
        body = &body[(size + 2).min(body.len())..];
    }
    out
}

/// The `name=value` part of a `Set-Cookie` header with that name.
fn cookie_pair(reply: &Reply, name: &str) -> String {
    reply
        .cookies()
        .into_iter()
        .find(|c| c.starts_with(&format!("{name}=")))
        .unwrap_or_else(|| panic!("no {name} cookie in {:?}", reply.cookies()))
        .split(';')
        .next()
        .unwrap()
        .to_string()
}

/// A small MCP client.
struct Mcp {
    addr: SocketAddr,
    token: String,
    session: Option<String>,
    next_id: i64,
}

impl Mcp {
    async fn connect(addr: SocketAddr, token: &str) -> Self {
        let mut mcp = Self {
            addr,
            token: token.into(),
            session: None,
            next_id: 1,
        };
        let reply = mcp
            .post(&json!({
                "jsonrpc": "2.0",
                "id": 0,
                "method": "initialize",
                "params": {
                    "protocolVersion": "2025-06-18",
                    "capabilities": {},
                    "clientInfo": { "name": "access-test", "version": "1.0.0" },
                },
            }))
            .await;
        assert_eq!(reply.status, 200, "initialize: {}", reply.text());
        mcp.session = reply.header("mcp-session-id").map(str::to_string);
        assert!(mcp.session.is_some(), "initialize returns a session");
        let done = mcp
            .post(&json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }))
            .await;
        assert_eq!(done.status, 202);
        mcp
    }

    async fn post(&self, body: &Value) -> Reply {
        let auth = format!("Bearer {}", self.token);
        let mut headers = vec![
            ("Content-Type", "application/json"),
            ("Accept", "application/json, text/event-stream"),
            ("Authorization", auth.as_str()),
        ];
        if let Some(session) = &self.session {
            headers.push(("Mcp-Session-Id", session.as_str()));
            headers.push(("MCP-Protocol-Version", "2025-06-18"));
        }
        request(
            self.addr,
            "POST",
            "/mcp",
            &headers,
            Some(body.to_string().as_bytes()),
        )
        .await
    }

    /// Calls a tool and returns the raw reply.
    async fn call_raw(&mut self, tool: &str, arguments: Value) -> Reply {
        let id = self.next_id;
        self.next_id += 1;
        self.post(&json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": { "name": tool, "arguments": arguments },
        }))
        .await
    }

    /// Calls a tool and returns the error code it failed with, or `None` when
    /// it succeeded.
    async fn error_code(&mut self, tool: &str, arguments: Value) -> Option<String> {
        let reply = self.call_raw(tool, arguments).await;
        assert_eq!(reply.status, 200, "{tool}: {}", reply.text());
        let body = reply.json();
        let result = &body["result"];
        if !result["isError"].as_bool().unwrap_or(false) {
            return None;
        }
        let text = result["content"][0]["text"].as_str().expect("error text");
        let error: Value = serde_json::from_str(text).expect("error text is JSON");
        Some(
            error["error"]["code"]
                .as_str()
                .unwrap_or_default()
                .to_string(),
        )
    }
}

type Socket = WebSocketStream<MaybeTlsStream<TcpStream>>;

async fn open_ws(addr: SocketAddr, headers: &[(&str, &str)]) -> Result<Socket, WsError> {
    let mut request = format!("ws://{addr}/ws").into_client_request()?;
    for (key, value) in headers {
        request.headers_mut().insert(
            tokio_tungstenite::tungstenite::http::HeaderName::from_bytes(key.as_bytes()).unwrap(),
            HeaderValue::from_str(value).unwrap(),
        );
    }
    tokio_tungstenite::connect_async(request)
        .await
        .map(|(socket, _)| socket)
}

async fn ws_send(socket: &mut Socket, value: Value) {
    socket
        .send(Message::Text(value.to_string().into()))
        .await
        .expect("ws send");
}

async fn ws_next(socket: &mut Socket) -> Value {
    loop {
        let message = tokio::time::timeout(WAIT, socket.next())
            .await
            .expect("ws message in time")
            .expect("the server closed the socket")
            .expect("ws read");
        if let Message::Text(text) = message {
            return serde_json::from_str(text.as_str()).expect("json");
        }
    }
}

/// The next message that answers `request_id`.
async fn ws_answer(socket: &mut Socket, request_id: &str) -> Value {
    loop {
        let message = ws_next(socket).await;
        if message["requestId"] == request_id {
            return message;
        }
    }
}

async fn hello(socket: &mut Socket) {
    ws_send(
        socket,
        json!({ "type": "hello", "protocolVersion": 1, "clientId": "tab-1" }),
    )
    .await;
    loop {
        if ws_next(socket).await["type"] == "welcome" {
            return;
        }
    }
}

/// Signs in on a remote server with a link limited to `permissions`, and
/// returns the session cookie.
async fn sign_in(server: &Server, permissions: Permissions) -> String {
    let link = access::create_signin_link_with(&server.state.config, permissions).unwrap();
    let token = link.split("token=").nth(1).unwrap();
    let form = format!("token={token}");
    let signed = request(
        server.addr,
        "POST",
        "/auth/redeem",
        &[
            ("Host", "delight.test"),
            ("Content-Type", "application/x-www-form-urlencoded"),
        ],
        Some(form.as_bytes()),
    )
    .await;
    assert_eq!(signed.status, 303, "{}", signed.text());
    cookie_pair(&signed, "delight_session")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn an_agent_without_restore_cannot_restore() {
    let server = Server::start(|_| {}).await;
    let (_, limited) = server.pair(
        "No restore",
        Permissions::all().without(Permission::Restore),
    );
    let mut mcp = Mcp::connect(server.addr, &limited).await;
    let restore = json!({
        "action": "restore",
        "projectId": "prj_0193f2a4c1d27b3e",
        "checkpointId": "cp_0193f2a4c1d27b3e",
    });
    assert_eq!(
        mcp.error_code("checkpoint", restore.clone())
            .await
            .as_deref(),
        Some("permission_denied")
    );
    // Listing still works for it: only the restore needs the permission.
    assert_ne!(
        mcp.error_code(
            "checkpoint",
            json!({ "action": "list", "projectId": "prj_0193f2a4c1d27b3e" })
        )
        .await
        .as_deref(),
        Some("permission_denied")
    );

    // An agent with every permission gets past the check (and then fails
    // for its own reasons, since the project doesn't exist).
    let (_, full) = server.pair("Everything", Permissions::all());
    let mut mcp = Mcp::connect(server.addr, &full).await;
    assert_ne!(
        mcp.error_code("checkpoint", restore).await.as_deref(),
        Some("permission_denied")
    );

    // A read-only agent can't write or export either.
    let (_, reader) = server.pair("Reader", Permissions::read_only());
    let mut mcp = Mcp::connect(server.addr, &reader).await;
    assert_eq!(
        mcp.error_code("project", json!({ "action": "create", "name": "Nope" }))
            .await
            .as_deref(),
        Some("permission_denied")
    );
    assert_eq!(
        mcp.error_code(
            "export",
            json!({ "projectId": "prj_0193f2a4c1d27b3e", "format": "png" })
        )
        .await
        .as_deref(),
        Some("permission_denied")
    );
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_revoked_credential_is_refused_on_its_next_call() {
    let server = Server::start(|_| {}).await;
    let (id, token) = server.pair("Soon revoked", Permissions::all());
    let mut mcp = Mcp::connect(server.addr, &token).await;
    let listed = mcp.call_raw("project", json!({ "action": "list" })).await;
    assert_eq!(listed.status, 200, "{}", listed.text());

    let revoked = request(
        server.addr,
        "DELETE",
        &format!("/api/agents/{id}"),
        &[],
        None,
    )
    .await;
    assert_eq!(revoked.status, 200, "{}", revoked.text());

    let refused = mcp.call_raw("project", json!({ "action": "list" })).await;
    assert_eq!(refused.status, 401, "{}", refused.text());
    assert_eq!(refused.json()["error"]["data"]["code"], "unauthorized");
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_cross_origin_live_connection_is_refused() {
    let server = Server::start(|_| {}).await;
    match open_ws(server.addr, &[("Origin", "https://evil.example")]).await {
        Err(WsError::Http(response)) => assert_eq!(response.status().as_u16(), 403),
        Err(other) => panic!("expected a 403, got {other}"),
        Ok(_) => panic!("a live connection from another site was accepted"),
    }
    // The editor's own page may connect.
    let own = format!("http://{}", server.addr);
    let mut socket = open_ws(server.addr, &[("Origin", own.as_str())])
        .await
        .expect("same-origin connection");
    hello(&mut socket).await;
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_link_without_a_session_asks_for_signin() {
    let server = Server::remote().await;
    let host = [("Host", "delight.test")];
    let page = request(server.addr, "GET", LINK, &host, None).await;
    assert_eq!(page.status, 401, "{}", page.text());
    assert!(page.text().contains("Sign in to open this design"));
    let next = cookie_pair(&page, "delight_next");

    // Signing in comes back to the same design.
    let link = access::create_signin_link(&server.state.config).unwrap();
    let token = link.split("token=").nth(1).unwrap();
    let form = format!("token={token}");
    let signed = request(
        server.addr,
        "POST",
        "/auth/redeem",
        &[
            ("Host", "delight.test"),
            ("Content-Type", "application/x-www-form-urlencoded"),
            ("Cookie", next.as_str()),
        ],
        Some(form.as_bytes()),
    )
    .await;
    assert_eq!(signed.status, 303, "{}", signed.text());
    assert_eq!(signed.header("location"), Some(LINK));
    let session = cookie_pair(&signed, "delight_session");

    let opened = request(
        server.addr,
        "GET",
        LINK,
        &[("Host", "delight.test"), ("Cookie", session.as_str())],
        None,
    )
    .await;
    assert_ne!(opened.status, 401, "{}", opened.text());
    assert!(!opened.text().contains("Sign in to open this design"));

    // A link never carries anything that grants access.
    let tricked = request(
        server.addr,
        "GET",
        "/p/prj_0193f2a4c1d27b3e?token=dls_0000",
        &host,
        None,
    )
    .await;
    assert_eq!(tricked.status, 401);
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_read_only_signin_cannot_write_or_manage_agents() {
    let server = Server::remote().await;
    let session = sign_in(&server, Permissions::read_only()).await;
    let headers = [("Host", "delight.test"), ("Cookie", session.as_str())];

    let viewer = request(server.addr, "GET", "/api/session", &headers, None)
        .await
        .json();
    assert_eq!(viewer["signedIn"], true, "{viewer}");
    assert_eq!(
        viewer["viewer"]["permissions"],
        json!(["read", "subscribe"]),
        "{viewer}"
    );

    let mut socket = open_ws(server.addr, &headers).await.expect("ws");
    hello(&mut socket).await;
    ws_send(
        &mut socket,
        json!({
            "type": "write",
            "requestId": "w1",
            "request": {
                "projectId": "prj_0193f2a4c1d27b3e",
                "operationId": "op_1",
                "expect": { "generation": 0 },
                "ops": [],
            },
        }),
    )
    .await;
    let refused = ws_answer(&mut socket, "w1").await;
    assert_eq!(refused["type"], "error", "{refused}");
    assert_eq!(refused["error"]["code"], "permission_denied", "{refused}");

    let pair = request(
        server.addr,
        "POST",
        "/api/agents",
        &[
            ("Host", "delight.test"),
            ("Cookie", session.as_str()),
            ("Content-Type", "application/json"),
        ],
        Some(br#"{"name":"Sneaky"}"#),
    )
    .await;
    assert_eq!(pair.status, 403, "{}", pair.text());
    assert_eq!(pair.json()["error"]["code"], "permission_denied");
    server.stop().await;
}
