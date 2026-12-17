//! End-to-end checks of the runtime over real sockets.

mod common;

use common::*;
use serde_json::{Value, json};
use std::time::{Duration, Instant};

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
    assert_eq!(rebind.json()["error"]["code"], "forbidden");

    let body = json!({ "name": "Site" });
    let cross = post_json(
        server.addr,
        "/api/projects",
        &[("Origin", "https://evil.example")],
        &body,
    )
    .await;
    assert_eq!(cross.status, 403);
    let origin = format!("http://{}", server.host());
    let same = post_json(
        server.addr,
        "/api/projects",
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
    let init = json!({
        "jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": { "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "claude-code", "version": "1" } }
    });
    let anonymous = post_json(server.addr, "/mcp", &[], &init).await;
    assert_eq!(anonymous.status, 401);
    assert!(
        anonymous
            .header("www-authenticate")
            .unwrap_or_default()
            .starts_with("Bearer")
    );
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
    let mut mcp = Mcp::connect(server.addr, &token, "claude-code", json!({})).await;
    let pong = mcp.rpc("ping", json!({})).await;
    assert_eq!(pong["result"], json!({}));

    // No session header.
    let auth = bearer(&token);
    let ping = json!({ "jsonrpc": "2.0", "id": 9, "method": "ping" });
    let missing = post_json(
        server.addr,
        "/mcp",
        &[("Authorization", auth.as_str())],
        &ping,
    )
    .await;
    assert_eq!(missing.status, 400);
    // Unknown session.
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
    assert_eq!(unknown.status, 404);
    // Another agent's session.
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
    assert_eq!(stolen.status, 404);
    // Unsupported protocol version.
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
    assert_eq!(old.status, 400);
    // Unknown tool is a protocol error.
    let bad = mcp
        .rpc("tools/call", json!({ "name": "teleport", "arguments": {} }))
        .await;
    assert_eq!(bad["error"]["code"], -32602);
    // Ending the session.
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
async fn lists_fifteen_tools() {
    let server = TestServer::start().await;
    let token = server.pair("Claude Code");
    let mut mcp = Mcp::connect(server.addr, &token, "claude-code", json!({})).await;
    let tools = mcp.rpc("tools/list", json!({})).await;
    let tools = tools["result"]["tools"].as_array().unwrap();
    let names: Vec<&str> = tools.iter().map(|t| t["name"].as_str().unwrap()).collect();
    assert_eq!(
        names,
        [
            "project",
            "context",
            "selection",
            "find",
            "read",
            "canvas",
            "write",
            "tokens",
            "components",
            "assets",
            "inspect",
            "lint",
            "history",
            "checkpoint",
            "export"
        ]
    );
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn writes_check_revision_scope_and_operation_ids() {
    let server = TestServer::start().await;
    let token = server.pair("Claude Code");
    let mut mcp = Mcp::connect(server.addr, &token, "claude-code", json!({})).await;
    let (project, revision) = project_with_artboard(&mut mcp, "Landing", "ab_home").await;

    let insert = json!({
        "project": project,
        "scope": "artboard:ab_home",
        "revision": revision,
        "operationId": "op-hero",
        "ops": [{ "op": "insert", "parent": "ab_home", "node": { "id": "hero", "kind": "text", "name": "Hero title", "props": { "text": "Hello" } } }],
    });
    let done = mcp.ok("write", insert.clone()).await;
    assert_eq!(done["revision"], revision + 1);
    assert_eq!(done["checks"]["structure"], "passed");
    assert!(
        done["editorUrl"]
            .as_str()
            .unwrap()
            .contains("artboard=ab_home")
    );

    // The same operation again returns the first result.
    let again = mcp.ok("write", insert.clone()).await;
    assert_eq!(again["replayed"], true);
    assert_eq!(again["revision"], revision + 1);

    // The same ID with a different change is refused.
    let mut reused = insert.clone();
    reused["ops"][0]["node"]["id"] = json!("other");
    reused["revision"] = json!(revision + 1);
    assert_eq!(mcp.fails("write", reused).await, "operation_id_reused");

    // A stale revision changes nothing.
    let stale = json!({
        "project": project, "scope": "artboard:ab_home", "revision": revision, "operationId": "op-stale",
        "ops": [{ "op": "patch", "id": "hero", "props": { "text": "Stale" } }],
    });
    assert_eq!(mcp.fails("write", stale).await, "stale_revision");

    // Changes need the full envelope.
    let missing = json!({ "project": project, "ops": [{ "op": "delete", "id": "hero" }] });
    assert_eq!(mcp.fails("write", missing).await, "invalid_params");

    let read = mcp
        .ok("read", json!({ "project": project, "artboard": "ab_home" }))
        .await;
    assert_eq!(read["nodes"][0]["children"][0]["props"]["text"], "Hello");
    assert_eq!(read["revision"], revision + 1);
    let found = mcp
        .ok("find", json!({ "project": project, "query": "hero" }))
        .await;
    assert_eq!(found["results"][0]["id"], "hero");

    // Tools the stand-in engine doesn't have say so clearly.
    assert_eq!(
        mcp.fails("lint", json!({ "project": project })).await,
        "not_implemented"
    );
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn editors_see_agents_apart_and_get_patches() {
    let server = TestServer::start().await;
    let token = server.pair("Agents");
    let mut codex = Mcp::connect(
        server.addr,
        &token,
        "codex-mcp-client",
        json!({ "model": "gpt-test", "reasoningEffort": "low" }),
    )
    .await;
    let mut claude = Mcp::connect(server.addr, &token, "claude-code", json!({})).await;
    let (project, revision) = project_with_artboard(&mut codex, "Shared", "ab_1").await;
    claude
        .ok(
            "context",
            json!({ "project": project, "agent": { "model": "claude-test", "reasoning": "high" } }),
        )
        .await;

    let mut viewer = Ws::connect(server.addr, &format!("?project={project}")).await;
    let opened = viewer.next_of("opened").await;
    assert_eq!(opened["project"]["id"], project.as_str());

    codex
        .ok(
            "write",
            json!({
                "project": project, "scope": "artboard:ab_1", "revision": revision, "operationId": "codex-1",
                "ops": [{ "op": "insert", "parent": "ab_1", "node": { "id": "card", "kind": "frame" } }],
            }),
        )
        .await;
    let patch = viewer.next_of("patch").await;
    assert_eq!(patch["operationId"], "codex-1");
    assert_eq!(patch["scope"], "artboard:ab_1");
    assert_eq!(patch["author"]["client"], "codex");
    assert_eq!(patch["author"]["model"], "gpt-test");
    assert_eq!(patch["author"]["reasoning"], "low");

    claude
        .ok(
            "write",
            json!({
                "project": project, "scope": "artboard:ab_1", "revision": revision + 1, "operationId": "claude-1",
                "ops": [{ "op": "patch", "id": "card", "props": { "gap": 8 } }],
            }),
        )
        .await;
    // Claude's "writing" presence is published before its change reaches the
    // queue, so it arrives ahead of the patch.
    let mut writing = None;
    let patch = loop {
        let message = viewer.next().await;
        if message["type"] == "presence"
            && message["state"]["agent"]["client"] == "claude"
            && message["state"]["phase"] == "writing"
        {
            writing = Some(message["state"].clone());
        }
        if message["type"] == "patch" && message["operationId"] == "claude-1" {
            break message;
        }
    };
    assert_eq!(patch["author"]["client"], "claude");
    assert_eq!(patch["author"]["model"], "claude-test");
    assert_eq!(patch["author"]["reasoning"], "high");
    let writing = writing.expect("the editor should see Claude start writing");
    assert!(
        writing["targets"]
            .as_array()
            .unwrap()
            .contains(&json!("card")),
        "{writing}"
    );
    assert_eq!(writing["scope"], "artboard:ab_1");

    // A late viewer gets both agents in its first snapshot, told apart.
    let mut late = Ws::connect(server.addr, &format!("?project={project}")).await;
    let snapshot = late.next_of("opened").await;
    let agents: std::collections::HashMap<String, Value> = snapshot["presence"]
        .as_array()
        .unwrap()
        .iter()
        .filter(|p| p["state"]["kind"] == "agent")
        .map(|p| {
            (
                p["state"]["agent"]["client"].as_str().unwrap().to_string(),
                p["state"].clone(),
            )
        })
        .collect();
    let (codex_state, claude_state) = (&agents["codex"], &agents["claude"]);
    assert_eq!(codex_state["agent"]["clientLabel"], "Codex");
    assert_eq!(claude_state["agent"]["clientLabel"], "Claude");
    assert_eq!(claude_state["agent"]["model"], "claude-test");
    assert_eq!(claude_state["phase"], "done");
    assert_ne!(
        codex_state["agent"]["label"],
        claude_state["agent"]["label"]
    );
    assert_ne!(
        codex_state["agent"]["color"],
        claude_state["agent"]["color"]
    );
    assert_ne!(
        codex_state["agent"]["session"],
        claude_state["agent"]["session"]
    );
    assert_eq!(
        claude_state["agent"]["label"]
            .as_str()
            .unwrap()
            .split(' ')
            .count(),
        2
    );
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn people_write_and_share_selection_over_the_socket() {
    let server = TestServer::start().await;
    let token = server.pair("Claude Code");
    let mut mcp = Mcp::connect(server.addr, &token, "claude-code", json!({})).await;
    let (project, revision) = project_with_artboard(&mut mcp, "People", "ab_p").await;

    let mut alice = Ws::connect(server.addr, "").await;
    alice
        .send(json!({ "type": "open", "project": project }))
        .await;
    alice.next_of("opened").await;
    let mut bob = Ws::connect(server.addr, &format!("?project={project}")).await;
    bob.next_of("opened").await;

    let result = alice
        .call(
            1,
            "write",
            json!({
                "scope": "artboard:ab_p", "revision": revision, "operationId": "person-1",
                "ops": [{ "op": "insert", "parent": "ab_p", "node": { "id": "btn", "kind": "frame" } }],
            }),
        )
        .await;
    assert_eq!(result["ok"], true, "{result}");
    let patch = bob.next_of("patch").await;
    assert_eq!(patch["operationId"], "person-1");
    assert_eq!(patch["author"]["kind"], "person");

    alice
        .send(json!({ "type": "presence", "state": { "selection": ["btn"], "artboard": "ab_p", "cursor": { "x": 10, "y": 20 } } }))
        .await;
    let seen = bob.next_of("presence").await;
    assert_eq!(seen["state"]["cursor"]["x"], 10);
    let selection = mcp.ok("selection", json!({ "project": project })).await;
    assert_eq!(selection["people"][0]["selection"], json!(["btn"]));

    // Narrow subscriptions get a short notice for other artboards.
    bob.send(
        json!({ "type": "subscribe", "all": false, "outline": true, "artboards": ["ab_other"] }),
    )
    .await;
    bob.next_of("subscribed").await;
    mcp.ok(
        "write",
        json!({
            "project": project, "scope": "artboard:ab_p", "revision": revision + 1, "operationId": "agent-2",
            "ops": [{ "op": "patch", "id": "btn", "props": { "radius": 4 } }],
        }),
    )
    .await;
    let stale = bob.next_of("stale").await;
    assert_eq!(stale["scope"], "artboard:ab_p");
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
    let mut mcp = Mcp::connect(server.addr, &token, "claude-code", json!({})).await;
    let (project, mut revision) = project_with_artboard(&mut mcp, "Load", "ab_l").await;

    // This viewer opens the project and then stops reading, so its socket
    // buffers fill up well before the writes end.
    let mut stalled = Ws::connect(server.addr, &format!("?project={project}")).await;
    stalled.next_of("opened").await;

    let big = "x".repeat(256 * 1024);
    let mut slowest = Duration::ZERO;
    for i in 0..64 {
        let started = Instant::now();
        let out = mcp
            .ok(
                "write",
                json!({
                    "project": project, "scope": "artboard:ab_l", "revision": revision,
                    "operationId": format!("big-{i}"),
                    "ops": [{ "op": "insert", "parent": "ab_l", "node": { "kind": "text", "props": { "text": big } } }],
                }),
            )
            .await;
        slowest = slowest.max(started.elapsed());
        revision = out["revision"].as_u64().unwrap();
    }
    assert!(
        slowest < Duration::from_secs(2),
        "a save took {slowest:?} while a viewer was stalled"
    );

    // When the viewer reads again it's told to resync instead of getting everything.
    let mut saw_resync = false;
    for _ in 0..10_000 {
        let message = stalled.next().await;
        if message["type"] == "resync" {
            assert!(message["missed"].as_u64().unwrap() > 0);
            saw_resync = true;
            break;
        }
    }
    assert!(
        saw_resync,
        "a viewer that fell behind should be told to resync"
    );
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

    let runtime = server.get("/api/runtime").await.json();
    assert!(!runtime.to_string().contains("dlt_"));
    assert_eq!(runtime["mcpUrl"], format!("http://{}/mcp", server.host()));
    assert_eq!(runtime["editorUrl"], format!("http://{}/", server.host()));

    Mcp::connect(server.addr, &token, "codex", json!({})).await;
    let revoked = request(
        server.addr,
        "DELETE",
        &format!("/api/agents/{id}"),
        &[],
        None,
    )
    .await;
    assert_eq!(revoked.status, 200);
    let init = json!({ "jsonrpc": "2.0", "id": 1, "method": "initialize", "params": { "protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": { "name": "codex", "version": "1" } } });
    let auth = bearer(&token);
    let refused = post_json(
        server.addr,
        "/mcp",
        &[("Authorization", auth.as_str())],
        &init,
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
    let blocked = request(server.addr, "GET", "/api/projects", &host, None).await;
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
    assert!(cookie.contains("HttpOnly") && cookie.contains("SameSite=Strict"));
    let pair = cookie.split(';').next().unwrap().to_string();
    let allowed = request(
        server.addr,
        "GET",
        "/api/projects",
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
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn keeps_projects_inside_the_folder() {
    let server = TestServer::start().await;
    let token = server.pair("Claude Code");
    let mut mcp = Mcp::connect(server.addr, &token, "claude-code", json!({})).await;
    for bad in ["../outside.delight", "/etc/passwd.delight", "a/b.delight"] {
        let code = mcp.fails("read", json!({ "project": bad })).await;
        assert_eq!(code, "invalid_params", "{bad}");
    }
    assert_eq!(
        mcp.fails("read", json!({ "project": "prj_missing" })).await,
        "project_not_found"
    );

    #[cfg(unix)]
    {
        let outside = server.dir.path().join("outside.delight");
        std::fs::write(&outside, "{}").unwrap();
        let link = server.dir.path().join("projects").join("link.delight");
        std::os::unix::fs::symlink(&outside, &link).unwrap();
        assert_eq!(
            mcp.fails("read", json!({ "project": "link.delight" }))
                .await,
            "forbidden"
        );
    }

    // A token limited to one project can't reach others or create new ones.
    let (allowed, _) = project_with_artboard(&mut mcp, "Allowed", "ab_a").await;
    let (other, _) = project_with_artboard(&mut mcp, "Other", "ab_o").await;
    let files = mcp.ok("project", json!({ "action": "list" })).await;
    let file = files["projects"]
        .as_array()
        .unwrap()
        .iter()
        .find(|p| p["id"] == allowed.as_str())
        .unwrap()["file"]
        .as_str()
        .unwrap()
        .to_string();
    let limited = server
        .state
        .agents
        .pair("Limited", vec![file])
        .unwrap()
        .token;
    let mut limited = Mcp::connect(server.addr, &limited, "claude-code", json!({})).await;
    limited.ok("read", json!({ "project": allowed })).await;
    assert_eq!(
        limited.fails("read", json!({ "project": other })).await,
        "forbidden"
    );
    assert_eq!(
        limited
            .fails("project", json!({ "action": "create", "name": "New" }))
            .await,
        "forbidden"
    );
    let listed = limited.ok("project", json!({ "action": "list" })).await;
    assert_eq!(listed["projects"].as_array().unwrap().len(), 1);
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn closes_idle_projects_and_reopens_them() {
    let server = TestServer::with(|config| {
        config.limits.idle_timeout = Duration::ZERO;
        // Agent presence keeps a project open; let it lapse at once here.
        config.limits.agent_presence_ttl = Duration::ZERO;
        config.limits.max_result_bytes = 64 * 1024;
    })
    .await;
    let token = server.pair("Claude Code");
    let mut mcp = Mcp::connect(server.addr, &token, "claude-code", json!({})).await;
    let mut projects = Vec::new();
    for i in 0..4 {
        projects.push(project_with_artboard(&mut mcp, &format!("P{i}"), "ab").await);
    }
    assert_eq!(server.state.projects.open_handles().len(), 4);
    let closed = server.state.projects.reap();
    assert_eq!(closed, 4);
    // Closing waits for the worker; give it a moment.
    tokio::time::sleep(Duration::from_millis(100)).await;
    assert!(server.state.projects.open_handles().is_empty());

    let (project, revision) = &projects[0];
    let read = mcp
        .ok("read", json!({ "project": project, "artboard": "ab" }))
        .await;
    assert_eq!(read["revision"], *revision, "reopening keeps the content");

    // Results over the limit are refused with a hint.
    let big = "y".repeat(80 * 1024);
    mcp.ok(
        "write",
        json!({
            "project": project, "scope": "artboard:ab", "revision": revision, "operationId": "big",
            "ops": [{ "op": "insert", "parent": "ab", "node": { "kind": "text", "props": { "text": big } } }],
        }),
    )
    .await;
    assert_eq!(
        mcp.fails("read", json!({ "project": project, "artboard": "ab" }))
            .await,
        "result_too_large"
    );

    let metrics = server.get("/api/metrics").await.json();
    assert!(metrics["latency"]["call.write"]["count"].as_u64().unwrap() >= 5);
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn identity_headers_name_the_model() {
    let server = TestServer::start().await;
    let token = server.pair("T3");
    let mut mcp = Mcp::new(server.addr, &token);
    mcp.extra_headers = vec![
        ("X-Delight-Agent-Model".into(), "model-from-header".into()),
        ("X-Delight-Agent-Reasoning".into(), "medium".into()),
    ];
    let reply = mcp
        .send(&json!({
            "jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": { "protocolVersion": "2025-11-25", "capabilities": {}, "clientInfo": { "name": "t3code", "version": "0.9" } }
        }))
        .await;
    assert_eq!(reply.status, 200);
    let body: Value = reply.json();
    assert_eq!(body["result"]["protocolVersion"], "2025-11-25");
    assert_eq!(
        body["result"]["capabilities"]["tools"]["listChanged"],
        false
    );
    let connected = server.get("/api/runtime").await.json();
    let agent = &connected["agents"]["connected"][0];
    assert_eq!(agent["client"], "t3code");
    assert_eq!(agent["clientLabel"], "T3 Code");
    assert_eq!(agent["model"], "model-from-header");
    assert_eq!(agent["reasoning"], "medium");
    server.stop().await;
}
