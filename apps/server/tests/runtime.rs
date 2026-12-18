//! End-to-end checks of the runtime over real sockets.

mod common;

use common::*;
use delight_protocol::{
    AgentSessionId, ErrorCode, ProtocolError,
    mcp::{SERVER_INSTRUCTIONS, TOOL_NAMES},
    sync::{ClientMessage, ErrorMessage, ServerMessage},
};
use delight_server::{
    AppState,
    boundary::{BoxFuture, Connection, ConnectionId, Lifecycle, SyncHub, ToolCall, ToolHandler},
    metrics::Metrics,
};
use serde_json::{Value, json};
use std::{
    collections::HashMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

fn bearer(token: &str) -> String {
    format!("Bearer {token}")
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn serves_health_and_the_editor() {
    let server = TestServer::start().await;
    let health = server.get("/health").await;
    assert_eq!(health.status, 200);
    assert_eq!(health.text(), "ok");
    assert_eq!(health.header("x-content-type-options"), Some("nosniff"));

    let page = server.get("/").await;
    assert_eq!(page.status, 200);
    assert!(
        page.header("content-type")
            .unwrap_or_default()
            .starts_with("text/html")
    );
    let route = server.get("/p/prj_123").await;
    assert_eq!(route.status, 200, "client-side routes get the app");
    let missing = server.get("/assets/does-not-exist.js").await;
    assert_eq!(missing.status, 404);
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn dev_mode_sends_people_to_the_vite_editor() {
    let server = TestServer::with(|config| {
        config.dev_editor = Some("http://localhost:5173".into());
    })
    .await;
    let home = server.get("/").await;
    assert_eq!(home.status, 307);
    assert_eq!(home.header("location"), Some("http://localhost:5173/"));
    assert_eq!(home.header("cache-control"), Some("no-store"));
    let link = server.get("/p/prj_123?artboard=ab_1").await;
    assert_eq!(
        link.header("location"),
        Some("http://localhost:5173/p/prj_123?artboard=ab_1")
    );
    let start = server.get("/start").await;
    assert_eq!(
        start.header("location"),
        Some("http://localhost:5173/start")
    );
    // The runtime's headless browser keeps its render page here.
    assert_eq!(server.get("/render").await.status, 200);
    assert_eq!(server.get("/health").await.status, 200);
    let runtime = server.get("/api/runtime").await;
    assert_eq!(runtime.status, 200);
    assert_eq!(runtime.json()["editorUrl"], "http://localhost:5173/");
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn binds_to_loopback_and_prints_addresses_without_secrets() {
    let server = TestServer::start().await;
    assert!(server.addr.ip().is_loopback());
    let token = server.pair("Claude Code");
    let runtime = server.get("/api/runtime").await.json();
    assert_eq!(runtime["editorUrl"], format!("http://{}/", server.host()));
    assert_eq!(runtime["mcpUrl"], format!("http://{}/mcp", server.host()));
    assert_eq!(runtime["protocols"]["live"], 1);
    assert_eq!(runtime["backend"]["durable"], false);
    assert!(!runtime.to_string().contains(&token));
    assert!(!runtime.to_string().contains("dlt_"));
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn refuses_other_hosts_and_origins() {
    let server = TestServer::start().await;
    let rebind = request(
        server.addr,
        "GET",
        "/health",
        &[("Host", "evil.example")],
        None,
    )
    .await;
    assert_eq!(rebind.status, 403);
    assert_eq!(rebind.json()["error"]["code"], "permission_denied");

    let body = json!({ "name": "Site agent" });
    let cross = post_json(
        server.addr,
        "/api/agents",
        &[("Origin", "https://evil.example")],
        &body,
    )
    .await;
    assert_eq!(cross.status, 403);
    let origin = format!("http://{}", server.host());
    let same = post_json(
        server.addr,
        "/api/agents",
        &[("Origin", origin.as_str())],
        &body,
    )
    .await;
    assert_eq!(same.status, 201, "{}", same.text());
    assert_eq!(same.header("cache-control"), Some("no-store"));
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn mcp_needs_a_paired_token_and_a_session() {
    let server = TestServer::start().await;
    let init = initialize(1, "claude-code", "1");
    let anonymous = post_json(server.addr, "/mcp", &[], &init).await;
    assert_eq!(anonymous.status, 401);
    assert!(
        anonymous
            .header("www-authenticate")
            .unwrap_or_default()
            .starts_with("Bearer")
    );
    assert_eq!(anonymous.json()["error"]["data"]["code"], "unauthorized");
    let fake = format!("Bearer dlt_{}", "0".repeat(64));
    let wrong = post_json(
        server.addr,
        "/mcp",
        &[("Authorization", fake.as_str())],
        &init,
    )
    .await;
    assert_eq!(wrong.status, 401);
    assert_eq!(server.get("/mcp").await.status, 405);

    let token = server.pair("Claude Code");
    let mut mcp = Mcp::connect(server.addr, &token, "claude-code").await;
    assert_eq!(mcp.instructions, SERVER_INSTRUCTIONS);
    let pong = mcp.rpc("ping", json!({})).await;
    assert_eq!(pong["result"], json!({}));

    let auth = bearer(&token);
    let ping = json!({ "jsonrpc": "2.0", "id": 9, "method": "ping" });
    let missing = post_json(
        server.addr,
        "/mcp",
        &[("Authorization", auth.as_str())],
        &ping,
    )
    .await;
    assert_eq!(missing.status, 400, "no session header");
    let unknown = post_json(
        server.addr,
        "/mcp",
        &[
            ("Authorization", auth.as_str()),
            ("Mcp-Session-Id", "mcp_nope"),
        ],
        &ping,
    )
    .await;
    assert_eq!(unknown.status, 404, "unknown session");
    let other = server.pair("Codex");
    let other_auth = bearer(&other);
    let session = mcp.session.clone().unwrap();
    let stolen = post_json(
        server.addr,
        "/mcp",
        &[
            ("Authorization", other_auth.as_str()),
            ("Mcp-Session-Id", session.as_str()),
        ],
        &ping,
    )
    .await;
    assert_eq!(stolen.status, 404, "another agent's session");
    let old = post_json(
        server.addr,
        "/mcp",
        &[
            ("Authorization", auth.as_str()),
            ("Mcp-Session-Id", session.as_str()),
            ("MCP-Protocol-Version", "1999-01-01"),
        ],
        &ping,
    )
    .await;
    assert_eq!(old.status, 400, "unsupported protocol version");

    let bad = mcp
        .rpc("tools/call", json!({ "name": "teleport", "arguments": {} }))
        .await;
    assert_eq!(bad["error"]["code"], -32602);
    assert_eq!(bad["error"]["data"]["code"], "not_found");
    let odd = mcp
        .rpc("tools/call", json!({ "name": "find", "arguments": [1, 2] }))
        .await;
    assert_eq!(odd["error"]["data"]["code"], "invalid_request");

    // Only JSON-RPC answers come back as an event stream when JSON isn't accepted.
    let streamed = post_json(
        server.addr,
        "/mcp",
        &[
            ("Authorization", auth.as_str()),
            ("Mcp-Session-Id", session.as_str()),
            ("Accept", "text/event-stream"),
        ],
        &ping,
    )
    .await;
    assert_eq!(streamed.status, 200);
    assert_eq!(streamed.header("content-type"), Some("text/event-stream"));
    let data = streamed
        .text()
        .lines()
        .find_map(|l| l.strip_prefix("data: ").map(str::to_string))
        .expect("an event");
    assert_eq!(serde_json::from_str::<Value>(&data).unwrap()["id"], 9);

    let ended = request(
        server.addr,
        "DELETE",
        "/mcp",
        &[
            ("Authorization", auth.as_str()),
            ("Mcp-Session-Id", session.as_str()),
        ],
        None,
    )
    .await;
    assert_eq!(ended.status, 204);
    let after = mcp.send(&ping).await;
    assert_eq!(after.status, 404);
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn lists_the_fifteen_shared_tools() {
    let server = TestServer::start().await;
    let token = server.pair("Claude Code");
    let mut mcp = Mcp::connect(server.addr, &token, "claude-code").await;
    let tools = mcp.rpc("tools/list", json!({})).await;
    let tools = tools["result"]["tools"].as_array().unwrap();
    let names: Vec<&str> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(names, TOOL_NAMES);
    for tool in tools {
        assert_eq!(tool["inputSchema"]["type"], "object", "{}", tool["name"]);
        assert_eq!(tool["outputSchema"]["type"], "object", "{}", tool["name"]);
    }
    let read = tools.iter().find(|t| t["name"] == "read").unwrap();
    assert_eq!(read["annotations"]["readOnlyHint"], true);
    let write = tools.iter().find(|t| t["name"] == "write").unwrap();
    assert_eq!(write["annotations"]["readOnlyHint"], false);
    server.stop().await;
}

/// Records what the runtime hands to its boundaries.
#[derive(Default)]
struct Recorder {
    calls: Mutex<Vec<ToolCall>>,
    closed: Mutex<Vec<AgentSessionId>>,
    connections: Mutex<HashMap<ConnectionId, Connection>>,
    messages: Mutex<Vec<ClientMessage>>,
    disconnected: Mutex<Vec<ConnectionId>>,
}

impl ToolHandler for Recorder {
    fn call(&self, call: ToolCall) -> BoxFuture<Result<Value, ProtocolError>> {
        let echo = json!({
            "tool": call.name,
            "session": call.session_id,
            "client": call.client,
            "arguments": call.arguments,
        });
        let fail = call.name == "lint";
        self.calls.lock().unwrap().push(call);
        Box::pin(async move {
            if fail {
                Err(
                    ProtocolError::new(ErrorCode::Locked, "The artboard is locked.")
                        .with_next_action("Unlock it first."),
                )
            } else {
                Ok(echo)
            }
        })
    }

    fn session_closed(&self, session_id: &AgentSessionId) {
        self.closed.lock().unwrap().push(session_id.clone());
    }
}

impl SyncHub for Recorder {
    fn connected(&self, connection: Connection) {
        self.connections
            .lock()
            .unwrap()
            .insert(connection.id, connection);
    }

    fn message(&self, connection: ConnectionId, message: ClientMessage) -> BoxFuture<()> {
        // Answer a subscribe through the outbox, to show the path back.
        if let ClientMessage::Subscribe(subscribe) = &message
            && let Some(conn) = self.connections.lock().unwrap().get(&connection)
        {
            conn.outbox
                .send(ServerMessage::Error(Box::new(ErrorMessage {
                    request_id: Some(subscribe.request_id.clone()),
                    error: ProtocolError::new(ErrorCode::NotFound, "Nothing to watch here."),
                })));
        }
        self.messages.lock().unwrap().push(message);
        Box::pin(async {})
    }

    fn disconnected(&self, connection: ConnectionId) {
        self.disconnected.lock().unwrap().push(connection);
    }
}

impl Lifecycle for Recorder {
    fn name(&self) -> &'static str {
        "recorder"
    }

    fn durable(&self) -> bool {
        true
    }

    fn shutdown(&self) -> BoxFuture<()> {
        Box::pin(async {})
    }
}

async fn recorded() -> (TestServer, Arc<Recorder>) {
    let recorder = Arc::new(Recorder::default());
    let boundaries = recorder.clone();
    let server = TestServer::build(
        |_| {},
        move |config| {
            AppState::with(
                config,
                boundaries.clone(),
                boundaries.clone(),
                boundaries,
                Arc::new(Metrics::new()),
            )
            .expect("state")
        },
    )
    .await;
    (server, recorder)
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn tool_calls_reach_the_handler_with_the_session_and_client() {
    let (server, recorder) = recorded().await;
    let token = server.pair("Codex");
    let mut mcp = Mcp::connect_as(server.addr, &token, "codex-mcp-client", "0.42.0").await;
    let session = mcp.session.clone().unwrap();

    let echo = mcp
        .ok("find", json!({ "projectId": "prj_x", "query": "hero" }))
        .await;
    assert_eq!(echo["tool"], "find");
    assert_eq!(echo["session"], session.as_str());
    assert_eq!(echo["client"]["name"], "codex-mcp-client");
    assert_eq!(echo["client"]["version"], "0.42.0");
    assert_eq!(echo["arguments"]["query"], "hero");
    // Missing arguments arrive as an empty object.
    let empty = mcp.rpc("tools/call", json!({ "name": "project" })).await;
    assert_eq!(empty["result"]["structuredContent"]["arguments"], json!({}));

    // A handler error is a tool error carrying the ProtocolError.
    let error = mcp.error("lint", json!({})).await;
    assert_eq!(error["code"], "locked");
    assert_eq!(error["nextAction"], "Unlock it first.");

    {
        let calls = recorder.calls.lock().unwrap();
        assert_eq!(calls.len(), 3);
        assert!(calls.iter().all(|c| c.session_id.as_str() == session));
        assert!(calls.iter().all(|c| c.client.name == "codex-mcp-client"));
        assert!(calls.iter().all(|c| c.allowed_files.is_empty()));
    }

    // Ending the session tells the handler.
    let auth = bearer(&token);
    let ended = request(
        server.addr,
        "DELETE",
        "/mcp",
        &[
            ("Authorization", auth.as_str()),
            ("Mcp-Session-Id", session.as_str()),
        ],
        None,
    )
    .await;
    assert_eq!(ended.status, 204);
    let closed = recorder.closed.lock().unwrap().clone();
    assert_eq!(closed.len(), 1);
    assert_eq!(closed[0].as_str(), session);

    let runtime = server.get("/api/runtime").await.json();
    assert_eq!(runtime["backend"]["name"], "recorder");
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn the_live_channel_says_welcome_after_hello() {
    let (server, recorder) = recorded().await;

    // Anything before hello ends the connection with an explanation.
    let mut early = Ws::open(server.addr, &[]).await;
    send(&mut early, json!({ "type": "ping", "t": 1 })).await;
    let refused = next(&mut early).await.expect("an error first");
    assert_eq!(refused["type"], "error");
    assert_eq!(refused["error"]["code"], "invalid_request");
    assert!(next(&mut early).await.is_none(), "then the socket closes");

    let mut old = Ws::open(server.addr, &[]).await;
    send(
        &mut old,
        json!({ "type": "hello", "protocolVersion": 99, "clientId": "tab" }),
    )
    .await;
    assert_eq!(next(&mut old).await.unwrap()["type"], "error");

    let mut ws = Ws::connect(server.addr).await;
    assert_eq!(ws.welcome["protocolVersion"], 1);
    assert_eq!(ws.welcome["actor"]["kind"], "person");
    assert!(ws.welcome["actor"]["agent"].is_null());
    assert!(ws.welcome["limits"]["maxOpsPerBatch"].as_u64().unwrap() >= 1);

    ws.send(json!({ "type": "ping", "t": 42 })).await;
    let pong = ws.next_of("pong").await;
    assert_eq!(pong["t"], 42);

    ws.send(json!({
        "type": "subscribe",
        "requestId": "r1",
        "subscription": { "kind": "outline", "projectId": "prj_x" },
    }))
    .await;
    let answer = ws.next_of("error").await;
    assert_eq!(answer["requestId"], "r1");
    assert_eq!(answer["error"]["code"], "not_found");

    ws.send(json!({ "type": "subscribe", "requestId": "r2" }))
        .await;
    let malformed = ws.next_of("error").await;
    assert_eq!(malformed["requestId"], "r2");
    assert_eq!(malformed["error"]["code"], "invalid_request");

    assert_eq!(recorder.connections.lock().unwrap().len(), 1);
    assert_eq!(recorder.messages.lock().unwrap().len(), 1);
    drop(ws);
    let started = Instant::now();
    while recorder.disconnected.lock().unwrap().is_empty() {
        assert!(started.elapsed() < WAIT, "the hub should hear the close");
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn agents_declare_themselves_and_editors_see_who_wrote() {
    let server = TestServer::start().await;
    let claude_token = server.pair("Claude Code");
    let codex_token = server.pair("Codex");
    let mut claude = Mcp::connect_as(server.addr, &claude_token, "claude-code", "2.1.0").await;
    let mut codex = Mcp::connect_as(server.addr, &codex_token, "codex-mcp-client", "0.42.0").await;

    let project = claude.create_project("Landing").await;
    let (page, document) = {
        // Writing before declaring an identity is refused.
        let error = claude
            .error(
                "canvas",
                json!({ "projectId": project, "ops": [{ "op": "renameProject", "name": "X" }] }),
            )
            .await;
        assert_eq!(error["code"], "agent_identity_required");

        let context = claude.declare(&project, "claude-model", "high").await;
        let actor = &context["actor"];
        assert_eq!(actor["kind"], "agent");
        assert_eq!(actor["agent"]["clientKind"], "claudeCode");
        assert_eq!(actor["agent"]["model"], "claude-model");
        assert_eq!(actor["agent"]["reasoningEffort"], "high");
        assert_eq!(actor["agent"]["client"]["version"], "2.1.0");
        assert_eq!(
            actor["displayName"].as_str().unwrap().split(' ').count(),
            2,
            "a two-word name"
        );
        let page = context["pages"][0]["page"]["id"]
            .as_str()
            .unwrap()
            .to_string();
        (
            page,
            context["project"]["documentRevision"].as_u64().unwrap(),
        )
    };
    let codex_context = codex.declare(&project, "codex-model", "medium").await;
    assert_eq!(codex_context["actor"]["agent"]["clientKind"], "codex");
    assert_ne!(codex_context["actor"]["color"], "", "agents get a color");
    let claude_id = {
        let context = claude.declare(&project, "claude-model", "high").await;
        context["actor"]["id"].as_str().unwrap().to_string()
    };
    let codex_id = codex_context["actor"]["id"].as_str().unwrap().to_string();
    assert_ne!(claude_id, codex_id);

    let canvas = claude
        .ok(
            "canvas",
            json!({
                "projectId": project,
                "operationId": "make-home",
                "expect": { "generation": 0, "document": document },
                "ops": [{ "op": "createArtboard", "pageId": page, "name": "Home",
                          "x": 0, "y": 0, "width": 1440, "height": 900 }],
            }),
        )
        .await;
    let artboard = canvas["result"]["created"][0]["id"]
        .as_str()
        .unwrap()
        .to_string();
    let mut board = Board {
        project: project.clone(),
        page,
        artboard: artboard.clone(),
        revision: canvas["result"]["artboards"][&artboard].as_u64().unwrap(),
    };

    // An editor watches the artboard and who is around.
    let mut ws = Ws::connect(server.addr).await;
    let outline = ws
        .subscribe(
            "outline",
            json!({ "kind": "outline", "projectId": project }),
        )
        .await;
    assert_eq!(outline["snapshot"]["kind"], "outline");
    assert_eq!(outline["snapshot"]["artboards"][0]["id"], artboard.as_str());
    let watched = ws
        .subscribe(
            "board",
            json!({ "kind": "artboard", "projectId": project, "artboardId": artboard }),
        )
        .await;
    let board_sub = watched["subscriptionId"].as_str().unwrap().to_string();
    ws.subscribe(
        "presence",
        json!({ "kind": "presence", "projectId": project }),
    )
    .await;

    // Claude writes: the editor sees its cursor move first, then the patch.
    let started = Instant::now();
    write_text(&mut claude, &mut board, "claude-1", "Welcome").await;
    let mut saw_presence = false;
    let patch = loop {
        let message = ws.next().await;
        match message["type"].as_str() {
            Some("presenceUpserted") if message["state"]["actor"]["id"] == claude_id.as_str() => {
                if message["state"]["activity"] == "writing" {
                    assert_eq!(message["state"]["label"], "Adding text");
                    assert_eq!(
                        message["state"]["actor"]["agent"]["clientKind"],
                        "claudeCode"
                    );
                    saw_presence = true;
                }
            }
            Some("patch") if message["subscriptionId"] == board_sub.as_str() => break message,
            _ => {}
        }
    };
    assert!(saw_presence, "presence should arrive before the patch");
    assert!(started.elapsed() < Duration::from_secs(2));
    assert_eq!(patch["operationId"], "claude-1");
    assert_eq!(patch["actorId"], claude_id.as_str());
    assert_eq!(patch["revision"], board.revision);
    let node = patch["changes"]
        .as_array()
        .unwrap()
        .iter()
        .find(|c| c["type"] == "nodeUpserted")
        .expect("the new node");
    assert_eq!(node["node"]["lastEditedBy"], claude_id.as_str());

    // Codex writes next on the same artboard and is told apart.
    write_text(&mut codex, &mut board, "codex-1", "Pricing").await;
    let patch = loop {
        let message = ws.next().await;
        if message["type"] == "patch" && message["subscriptionId"] == board_sub.as_str() {
            break message;
        }
    };
    assert_eq!(patch["actorId"], codex_id.as_str());

    // A stale revision is refused with the current ones and changes nothing.
    let mut stale = board.clone();
    stale.revision -= 1;
    let error = claude
        .error("write", add_text(&stale, "claude-stale", "Nope"))
        .await;
    assert_eq!(error["code"], "stale_revision");
    assert_eq!(
        error["current"]["artboards"][&artboard], board.revision,
        "{error}"
    );
    // The same operation ID with other content is refused; a retry replays.
    let reused = claude
        .error("write", add_text(&board, "claude-1", "Other"))
        .await;
    assert_eq!(reused["code"], "operation_id_reused");

    let selection = claude
        .ok("selection", json!({ "projectId": project }))
        .await;
    assert!(selection["selections"].is_array());
    let found = codex
        .ok("find", json!({ "projectId": project, "query": "pricing" }))
        .await;
    assert_eq!(found["results"][0]["kind"], "text");
    let read = codex
        .ok(
            "read",
            json!({ "projectId": project, "artboardId": artboard, "format": "nodes" }),
        )
        .await;
    assert_eq!(read["nodes"].as_array().unwrap().len(), 2);
    assert_eq!(read["artboardRevision"], board.revision);

    // Ending a session takes its cursor away.
    let auth = bearer(&codex_token);
    let session = codex.session.clone().unwrap();
    request(
        server.addr,
        "DELETE",
        "/mcp",
        &[
            ("Authorization", auth.as_str()),
            ("Mcp-Session-Id", session.as_str()),
        ],
        None,
    )
    .await;
    loop {
        let message = ws.next().await;
        if message["type"] == "presenceRemoved" && message["actorId"] == codex_id.as_str() {
            break;
        }
    }
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn people_write_and_share_presence_over_the_socket() {
    let server = TestServer::start().await;
    let token = server.pair("Claude Code");
    let mut mcp = Mcp::connect(server.addr, &token, "claude-code").await;
    let board = project_with_artboard(&mut mcp, "Shared").await;

    let mut person = Ws::connect(server.addr).await;
    let person_id = person.welcome["actor"]["id"].as_str().unwrap().to_string();
    let watched = person
        .subscribe(
            "board",
            json!({ "kind": "artboard", "projectId": board.project, "artboardId": board.artboard }),
        )
        .await;
    assert_eq!(
        watched["snapshot"]["artboard"]["id"],
        board.artboard.as_str()
    );

    person
        .send(json!({
            "type": "write",
            "requestId": "w1",
            "request": add_text(&board, "person-1", "Hello"),
        }))
        .await;
    let accepted = person.next_of("writeAccepted").await;
    assert_eq!(accepted["requestId"], "w1");
    assert_eq!(accepted["result"]["actorId"], person_id.as_str());
    assert_eq!(
        accepted["result"]["artboards"][&board.artboard],
        board.revision + 1
    );

    person
        .send(json!({
            "type": "write",
            "requestId": "w2",
            "request": add_text(&board, "person-2", "Stale"),
        }))
        .await;
    let refused = person.next_of("error").await;
    assert_eq!(refused["requestId"], "w2");
    assert_eq!(refused["error"]["code"], "stale_revision");

    // A person's presence shows to the agent in `selection`.
    person
        .send(json!({
            "type": "presence",
            "projectId": board.project,
            "update": {
                "pageId": board.page,
                "artboardId": board.artboard,
                "cursor": { "kind": "point", "artboardId": board.artboard, "x": 10.0, "y": 20.0 },
                "selection": [],
            },
        }))
        .await;
    let started = Instant::now();
    loop {
        let selection = mcp
            .ok("selection", json!({ "projectId": board.project }))
            .await;
        let shared = selection["selections"].as_array().unwrap();
        if shared
            .iter()
            .any(|s| s["actor"]["id"] == person_id.as_str())
        {
            break;
        }
        assert!(
            started.elapsed() < WAIT,
            "the person's presence should show"
        );
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn a_stalled_viewer_never_holds_up_saves() {
    let server = TestServer::with(|config| {
        config.limits.event_buffer = 4;
        // Keep the stalled socket open for the whole test, so it can catch up.
        config.limits.ws_send_timeout = Duration::from_secs(120);
    })
    .await;
    let token = server.pair("Claude Code");
    let mut mcp = Mcp::connect(server.addr, &token, "claude-code").await;
    let mut board = project_with_artboard(&mut mcp, "Load").await;

    // This viewer subscribes and then stops reading, so its socket buffers
    // fill up well before the writes end.
    let mut stalled = Ws::connect(server.addr).await;
    let watched = stalled
        .subscribe(
            "board",
            json!({ "kind": "artboard", "projectId": board.project, "artboardId": board.artboard }),
        )
        .await;
    let subscription = watched["subscriptionId"].as_str().unwrap().to_string();

    let big = "x".repeat(256 * 1024);
    let mut slowest = Duration::ZERO;
    for i in 0..64 {
        let started = Instant::now();
        write_text(&mut mcp, &mut board, &format!("big-{i}"), &big).await;
        slowest = slowest.max(started.elapsed());
    }
    assert!(
        slowest < Duration::from_secs(2),
        "a save took {slowest:?} while a viewer was stalled"
    );

    // When the viewer reads again it's told to resync instead of getting everything.
    let mut saw_resync = false;
    for _ in 0..10_000 {
        let message = stalled.next().await;
        if message["type"] == "resyncRequired" {
            assert_eq!(message["subscriptionId"], subscription.as_str());
            assert_eq!(message["reason"], "behind");
            saw_resync = true;
            break;
        }
    }
    assert!(
        saw_resync,
        "a viewer that fell behind should be told to resync"
    );
    stalled
        .send(json!({ "type": "resync", "subscriptionId": subscription }))
        .await;
    let fresh = stalled.next_of("subscribed").await;
    assert_eq!(fresh["snapshot"]["artboard"]["revision"], board.revision);
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn pairs_and_revokes_agents_from_the_editor() {
    let server = TestServer::start().await;
    let paired = post_json(server.addr, "/api/agents", &[], &json!({ "name": "Codex" })).await;
    assert_eq!(paired.status, 201, "{}", paired.text());
    let body = paired.json();
    let token = body["token"].as_str().unwrap().to_string();
    let id = body["agent"]["id"].as_str().unwrap().to_string();
    assert!(
        !body["connect"].to_string().contains(&token),
        "examples must not hold the token"
    );

    Mcp::connect(server.addr, &token, "codex").await;
    let runtime = server.get("/api/runtime").await.json();
    assert!(!runtime.to_string().contains(&token));
    let connected = &runtime["agents"]["connected"][0];
    assert_eq!(connected["client"]["name"], "codex");

    let revoked = request(
        server.addr,
        "DELETE",
        &format!("/api/agents/{id}"),
        &[],
        None,
    )
    .await;
    assert_eq!(revoked.status, 200);
    let auth = bearer(&token);
    let refused = post_json(
        server.addr,
        "/mcp",
        &[("Authorization", auth.as_str())],
        &initialize(1, "codex", "1"),
    )
    .await;
    assert_eq!(refused.status, 401);
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn remote_access_needs_a_signin_link() {
    let server = TestServer::with(|config| {
        config.remote = true;
        config.public_url = Some("http://delight.test".into());
    })
    .await;
    let host = [("Host", "delight.test")];
    let blocked = request(server.addr, "GET", "/api/runtime", &host, None).await;
    assert_eq!(blocked.status, 401);
    let session = request(server.addr, "GET", "/api/session", &host, None)
        .await
        .json();
    assert_eq!(session["signedIn"], false);

    let link = delight_server::access::create_signin_link(&server.state.config).unwrap();
    let path = link.strip_prefix("http://delight.test").unwrap();
    let token = path.split("token=").nth(1).unwrap().to_string();
    let page = request(server.addr, "GET", path, &host, None).await;
    assert_eq!(page.status, 200);
    assert!(page.text().contains(&token));

    let form = format!("token={token}");
    let redeem = |body: String| async move {
        request(
            server.addr,
            "POST",
            "/auth/redeem",
            &[
                ("Host", "delight.test"),
                ("Content-Type", "application/x-www-form-urlencoded"),
            ],
            Some(body.as_bytes()),
        )
        .await
    };
    let signed = redeem(form.clone()).await;
    assert_eq!(signed.status, 303, "{}", signed.text());
    let cookie = signed.header("set-cookie").unwrap().to_string();
    assert!(cookie.contains("HttpOnly") && cookie.contains("SameSite=Lax"));
    let pair = cookie.split(';').next().unwrap().to_string();
    let allowed = request(
        server.addr,
        "GET",
        "/api/runtime",
        &[("Host", "delight.test"), ("Cookie", pair.as_str())],
        None,
    )
    .await;
    assert_eq!(allowed.status, 200);

    let reused = redeem(form).await;
    assert_eq!(reused.status, 401, "a link works once");
    let other_host = request(
        server.addr,
        "GET",
        "/health",
        &[("Host", "elsewhere.test")],
        None,
    )
    .await;
    assert_eq!(other_host.status, 403);

    // An open editor tab loses access as soon as its sign-in ends.
    let signed_in = [("Host", "delight.test"), ("Cookie", pair.as_str())];
    let mut tab = Ws::connect_with(server.addr, &signed_in).await;
    let out = request(server.addr, "POST", "/auth/signout", &signed_in, None).await;
    assert_eq!(out.status, 200);
    let ended = tab.next_of("error").await;
    assert_eq!(ended["error"]["code"], "unauthorized", "{ended}");
    assert!(next(&mut tab.socket).await.is_none(), "the tab is closed");
    let after = request(server.addr, "GET", "/api/runtime", &signed_in, None).await;
    assert_eq!(after.status, 401);
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn keeps_projects_inside_the_folder() {
    let server = TestServer::start().await;
    let token = server.pair("Claude Code");
    let mut mcp = Mcp::connect(server.addr, &token, "claude-code").await;
    for bad in ["../outside.delight", "/etc/passwd.delight", "a/b.delight"] {
        let code = mcp
            .fails("project", json!({ "action": "open", "fileName": bad }))
            .await;
        assert_eq!(code, "invalid_request", "{bad}");
    }
    assert_eq!(
        mcp.fails(
            "read",
            json!({ "projectId": "prj_missing", "format": "outline" })
        )
        .await,
        "not_found"
    );

    #[cfg(unix)]
    {
        // A link that leads out of the folder is never opened.
        let outside = server.dir.path().join("outside.delight.json");
        std::fs::write(&outside, "{}").unwrap();
        let link = server.dir.path().join("projects").join("link.delight.json");
        std::os::unix::fs::symlink(&outside, &link).unwrap();
        assert_eq!(
            mcp.fails(
                "project",
                json!({ "action": "open", "fileName": "link.delight" })
            )
            .await,
            "not_found"
        );
    }

    // A token limited to one project can't reach others or create new ones.
    let allowed = project_with_artboard(&mut mcp, "Allowed").await;
    let other = project_with_artboard(&mut mcp, "Other").await;
    let listed = mcp.ok("project", json!({ "action": "list" })).await;
    let file = listed["projects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["project"]["id"] == allowed.project.as_str())
        .unwrap()["fileName"]
        .as_str()
        .unwrap()
        .to_string();
    let limited = server
        .state
        .agents
        .pair("Limited", vec![file.trim_end_matches(".json").to_string()])
        .unwrap()
        .token;
    let mut limited = Mcp::connect(server.addr, &limited, "claude-code").await;
    limited
        .ok(
            "read",
            json!({ "projectId": allowed.project, "format": "outline" }),
        )
        .await;
    assert_eq!(
        limited
            .fails(
                "read",
                json!({ "projectId": other.project, "format": "outline" })
            )
            .await,
        "permission_denied"
    );
    assert_eq!(
        limited
            .fails("project", json!({ "action": "create", "name": "New" }))
            .await,
        "permission_denied"
    );
    let listed = limited.ok("project", json!({ "action": "list" })).await;
    assert_eq!(listed["projects"].as_array().unwrap().len(), 1);
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn closes_idle_projects_and_reopens_them() {
    let server = TestServer::with(|config| {
        config.limits.idle_timeout = Duration::ZERO;
        config.limits.max_result_bytes = 64 * 1024;
    })
    .await;
    let token = server.pair("Claude Code");
    let mut mcp = Mcp::connect(server.addr, &token, "claude-code").await;
    let mut boards = Vec::new();
    for i in 0..4 {
        let mut board = project_with_artboard(&mut mcp, &format!("P{i}")).await;
        write_text(&mut mcp, &mut board, &format!("text-{i}"), "Kept").await;
        boards.push(board);
    }
    let open = |server: &TestServer| {
        server.state.lifecycle.stats()["openProjects"]
            .as_array()
            .map_or(0, Vec::len)
    };
    assert_eq!(open(&server), 4);
    server.state.lifecycle.tick();
    assert_eq!(open(&server), 0, "idle projects close");

    // Reopening waits for the close to save, so nothing is lost.
    let board = &boards[0];
    let read = mcp
        .ok(
            "read",
            json!({ "projectId": board.project, "artboardId": board.artboard, "format": "nodes" }),
        )
        .await;
    assert_eq!(read["artboardRevision"], board.revision);
    assert_eq!(read["nodes"].as_array().unwrap().len(), 1);

    // Results over the limit are refused with a hint.
    let mut board = board.clone();
    let big = "y".repeat(80 * 1024);
    write_text(&mut mcp, &mut board, "big", &big).await;
    let error = mcp
        .error(
            "read",
            json!({ "projectId": board.project, "artboardId": board.artboard, "format": "nodes" }),
        )
        .await;
    assert_eq!(error["code"], "payload_too_large");
    assert!(error["nextAction"].is_string());

    // A batch shares one result budget: two reads that each fit don't both.
    let mut half = project_with_artboard(&mut mcp, "Half").await;
    write_text(&mut mcp, &mut half, "half", &"z".repeat(40 * 1024)).await;
    let read = |id: i64| {
        json!({
            "jsonrpc": "2.0",
            "id": id,
            "method": "tools/call",
            "params": {
                "name": "read",
                "arguments": {
                    "projectId": half.project,
                    "artboardId": half.artboard,
                    "format": "nodes",
                },
            },
        })
    };
    let reply = mcp.send(&json!([read(901), read(902)])).await;
    assert_eq!(reply.status, 200, "{}", reply.text());
    let answers = reply.json();
    let answers = answers.as_array().unwrap();
    assert_eq!(answers.len(), 2);
    assert_eq!(answers[0]["result"]["isError"], false);
    assert_eq!(answers[1]["result"]["isError"], true);
    let text = answers[1]["result"]["content"][0]["text"].as_str().unwrap();
    assert!(text.contains("payload_too_large"), "{text}");

    // And a batch holds a bounded number of messages.
    let pings: Vec<Value> = (0..33)
        .map(|id| json!({ "jsonrpc": "2.0", "id": id, "method": "ping" }))
        .collect();
    let reply = mcp.send(&Value::Array(pings)).await;
    assert_eq!(reply.status, 400);

    let metrics = server.get("/api/metrics").await.json();
    assert!(metrics["latency"]["mcp_call"]["count"].as_u64().unwrap() >= 5);
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn saves_on_shutdown_and_finds_projects_again() {
    let dir = tempfile::tempdir().unwrap();
    let projects = dir.path().join("projects");
    let data = dir.path().join("data");
    let paths = (projects.clone(), data.clone());
    let place = move |config: &mut delight_server::config::Config| {
        config.projects_dir = paths.0.clone();
        config.data_dir = paths.1.clone();
    };

    let server = TestServer::with(place.clone()).await;
    let token = server.pair("Claude Code");
    let mut mcp = Mcp::connect(server.addr, &token, "claude-code").await;
    let mut board = project_with_artboard(&mut mcp, "Saved").await;
    write_text(&mut mcp, &mut board, "saved-1", "Still here").await;
    server.stop().await;
    let saved = std::fs::read_to_string(projects.join("saved.delight.json")).unwrap();
    assert!(saved.contains("Still here"));

    let server = TestServer::with(place).await;
    let mut mcp = Mcp::connect(server.addr, &token, "claude-code").await;
    let listed = mcp.ok("project", json!({ "action": "list" })).await;
    assert_eq!(
        listed["projects"][0]["project"]["id"],
        board.project.as_str()
    );
    let found = mcp
        .ok(
            "find",
            json!({ "projectId": board.project, "query": "still" }),
        )
        .await;
    assert_eq!(found["results"].as_array().unwrap().len(), 1);
    server.stop().await;
}
