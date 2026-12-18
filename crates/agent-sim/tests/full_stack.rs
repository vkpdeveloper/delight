//! The vertical slice over the real transport: agent-sim agents on `/mcp`,
//! an editor tab on `/ws`, the runtime over a `.delight` file, and a server
//! restart in the middle.

use delight_agent_sim::{
    mcp::{Identity, McpClient},
    run,
    script::Script,
};
use delight_runtime::seed::{atom, seed_atom};
use delight_server::{AppState, config::Config};
use futures_util::{SinkExt, StreamExt};
use serde_json::{Value, json};
use std::{net::SocketAddr, path::Path, sync::Arc, time::Duration};
use tokio::{net::TcpListener, sync::oneshot, task::JoinHandle};
use tokio_tungstenite::{MaybeTlsStream, WebSocketStream, tungstenite::Message};

const WAIT: Duration = Duration::from_secs(20);

struct Server {
    addr: SocketAddr,
    state: Arc<AppState>,
    stop: oneshot::Sender<()>,
    task: JoinHandle<std::io::Result<()>>,
}

impl Server {
    async fn start(root: &Path) -> Self {
        let mut config = Config::local(root.join("projects"), root.join("data"));
        let listener = TcpListener::bind(config.addr).await.expect("bind");
        config.addr = listener.local_addr().expect("addr");
        let state = delight_server::app::state(config).expect("state");
        let (stop, stopped) = oneshot::channel::<()>();
        let task = tokio::spawn(delight_server::serve(listener, state.clone(), async move {
            let _ = stopped.await;
        }));
        Self {
            addr: state.config.addr,
            state,
            stop,
            task,
        }
    }

    fn token(&self) -> String {
        self.state
            .agents
            .pair("agent-sim", Vec::new())
            .expect("pair")
            .token
    }

    async fn stop(self) {
        let _ = self.stop.send(());
        let _ = tokio::time::timeout(WAIT, self.task).await;
    }
}

type Socket = WebSocketStream<MaybeTlsStream<tokio::net::TcpStream>>;

struct Tab {
    socket: Socket,
    seen: Vec<Value>,
}

impl Tab {
    async fn open(addr: SocketAddr, artboard: &str) -> Self {
        let (socket, _) = tokio_tungstenite::connect_async(format!("ws://{addr}/ws"))
            .await
            .expect("ws connect");
        let mut tab = Self {
            socket,
            seen: Vec::new(),
        };
        tab.send(json!({ "type": "hello", "protocolVersion": 1, "clientId": "tab-1" }))
            .await;
        tab.until(|m| m["type"] == "welcome").await;
        for (id, subscription) in [
            (
                "presence",
                json!({ "kind": "presence", "projectId": atom::PROJECT }),
            ),
            (
                "artboard",
                json!({ "kind": "artboard", "projectId": atom::PROJECT, "artboardId": artboard }),
            ),
        ] {
            tab.send(json!({ "type": "subscribe", "requestId": id, "subscription": subscription }))
                .await;
            let answer = tab.until(|m| m["requestId"] == id).await;
            assert_eq!(answer["type"], "subscribed", "{answer}");
        }
        tab
    }

    async fn send(&mut self, value: Value) {
        self.socket
            .send(Message::Text(value.to_string().into()))
            .await
            .expect("ws send");
    }

    /// Reads until a message matches, keeping everything read.
    async fn until(&mut self, done: impl Fn(&Value) -> bool) -> Value {
        loop {
            let message = tokio::time::timeout(WAIT, self.socket.next())
                .await
                .expect("ws message in time")
                .expect("socket open")
                .expect("ws read");
            if let Message::Text(text) = message {
                let value: Value = serde_json::from_str(text.as_str()).expect("json");
                self.seen.push(value.clone());
                if done(&value) {
                    return value;
                }
            }
        }
    }
}

fn identity(name: &str, model: &str, effort: &str) -> Identity {
    Identity {
        client_name: name.into(),
        client_version: "1.0.0".into(),
        model: model.into(),
        reasoning_effort: effort.into(),
        client_kind: None,
    }
}

async fn ok(client: &mut McpClient, tool: &str, args: Value) -> Value {
    match client.call(tool, args.clone()).await.expect("transport") {
        Ok(output) => output,
        Err(error) => panic!("{tool} failed: {error}\nargs: {args}"),
    }
}

fn set_label(
    op: &str,
    generation: u64,
    artboard: &str,
    revision: u64,
    node: &str,
    label: &str,
) -> Value {
    json!({
        "projectId": atom::PROJECT,
        "operationId": op,
        "expect": { "generation": generation, "artboards": { (artboard): revision } },
        "ops": [{ "op": "setInstance", "nodeId": node, "props": { "label": label } }],
        "label": "Relabeling",
    })
}

async fn revision(client: &mut McpClient, artboard: &str) -> u64 {
    // A write against revision 0 is refused with the current revisions.
    let node = match artboard {
        atom::ARTBOARD_BILLING => atom::BILLING_BUTTON,
        atom::ARTBOARD_SETTINGS => atom::SETTINGS_BUTTON,
        _ => atom::PROFILE_BUTTON,
    };
    match client
        .call(
            "write",
            set_label("op_probe_revision", 0, artboard, 0, node, "x"),
        )
        .await
        .expect("transport")
    {
        Err(error) => error["current"]["artboards"][artboard]
            .as_u64()
            .expect("current revision"),
        Ok(_) => panic!("the probe should have been refused"),
    }
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn vertical_slice_over_mcp_and_ws() {
    let root = tempfile::tempdir().expect("temp dir");
    seed_atom(&root.path().join("projects")).expect("seed");
    let server = Server::start(root.path()).await;
    let token = server.token();
    let mut tab = Tab::open(server.addr, atom::ARTBOARD_PROFILE).await;

    // An agent declares itself and relabels the Profile button.
    let mut agent = McpClient::connect(
        server.addr,
        &token,
        identity("codex-mcp-client", "gpt-6.3-astra", "high"),
    )
    .await
    .expect("connect");
    let context = agent.declare(atom::PROJECT).await.expect("context");
    assert_eq!(context["actor"]["agent"]["clientKind"], "codex");
    let agent_id = context["actor"]["id"].as_str().unwrap().to_string();
    let rev = revision(&mut agent, atom::ARTBOARD_PROFILE).await;
    let written = ok(
        &mut agent,
        "write",
        set_label(
            "op_full_agent_1",
            0,
            atom::ARTBOARD_PROFILE,
            rev,
            atom::PROFILE_BUTTON,
            "Upgrade today",
        ),
    )
    .await;
    let after_agent = written["artboards"][atom::ARTBOARD_PROFILE]
        .as_u64()
        .unwrap();
    let patch = tab
        .until(|m| m["type"] == "patch" && m["actorId"] == agent_id.as_str())
        .await;
    assert_eq!(patch["revision"].as_u64(), Some(after_agent));
    let presence_at = tab.seen.iter().position(|m| {
        m["type"] == "presenceUpserted"
            && m["state"]["actor"]["id"] == agent_id.as_str()
            && m["state"]["activity"] == "writing"
    });
    let patch_at = tab.seen.len() - 1;
    assert!(
        presence_at.is_some_and(|at| at < patch_at),
        "the agent's presence arrives before its patch"
    );

    // The person changes the label from the tab.
    tab.send(json!({
        "type": "write",
        "requestId": "w1",
        "request": set_label("op_full_person_1", 0, atom::ARTBOARD_PROFILE, after_agent, atom::PROFILE_BUTTON, "Upgrade now"),
    }))
    .await;
    let accepted = tab.until(|m| m["requestId"] == "w1").await;
    assert_eq!(accepted["type"], "writeAccepted", "{accepted}");
    let after_person = accepted["result"]["artboards"][atom::ARTBOARD_PROFILE]
        .as_u64()
        .unwrap();
    assert!(after_person > after_agent);

    // Save this version, close the tab, keep editing.
    let saved = ok(
        &mut agent,
        "checkpoint",
        json!({ "action": "create", "projectId": atom::PROJECT, "name": "Upgrade now", "operationId": "op_full_checkpoint" }),
    )
    .await;
    let checkpoint = saved["checkpoints"][0]["id"]
        .as_str()
        .expect("checkpoint id")
        .to_string();
    drop(tab);
    ok(
        &mut agent,
        "write",
        set_label(
            "op_full_agent_2",
            0,
            atom::ARTBOARD_PROFILE,
            after_person,
            atom::PROFILE_BUTTON,
            "Later label",
        ),
    )
    .await;

    // Restart the server; the agent reconnects and restores the version.
    server.stop().await;
    let server = Server::start(root.path()).await;
    let token = server.token();
    let mut agent = McpClient::connect(
        server.addr,
        &token,
        identity("codex-mcp-client", "gpt-6.3-astra", "high"),
    )
    .await
    .expect("reconnect");
    agent.declare(atom::PROJECT).await.expect("context");
    let plan = ok(
        &mut agent,
        "checkpoint",
        json!({ "action": "planRestore", "projectId": atom::PROJECT, "checkpointId": checkpoint }),
    )
    .await;
    let expected = plan["restorePlan"]["expectedGeneration"]
        .as_u64()
        .expect("plan");
    ok(
        &mut agent,
        "checkpoint",
        json!({ "action": "restore", "projectId": atom::PROJECT, "checkpointId": checkpoint, "expectedGeneration": expected }),
    )
    .await;
    println!("after restore: {}", server.state.lifecycle.stats());
    let read = ok(
        &mut agent,
        "read",
        json!({ "projectId": atom::PROJECT, "artboardId": atom::ARTBOARD_PROFILE, "format": "nodes" }),
    )
    .await;
    let text = read.to_string();
    assert!(
        text.contains("Upgrade now"),
        "the saved label is back: {text}"
    );
    assert!(!text.contains("Later label"), "the later label is gone");
    server.stop().await;
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn two_clients_write_billing_and_the_tab_sees_presence_first() {
    let root = tempfile::tempdir().expect("temp dir");
    seed_atom(&root.path().join("projects")).expect("seed");
    let server = Server::start(root.path()).await;
    let token = server.token();
    let mut tab = Tab::open(server.addr, atom::ARTBOARD_BILLING).await;

    let script = Script::parse(&format!(
        r#"
name = "two writers on Billing"
project = "{project}"
duration_secs = 30
max_writes = 3

[[agents]]
client_name = "codex-mcp-client"
model = "gpt-6.3-astra"
reasoning_effort = "high"
artboard = "{artboard}"
parent = "{parent}"

[[agents]]
client_name = "claude-code"
model = "claude-opus"
reasoning_effort = "medium"
artboard = "{artboard}"
parent = "{parent}"
"#,
        project = atom::PROJECT,
        artboard = atom::ARTBOARD_BILLING,
        parent = atom::BILLING_MAIN,
    ))
    .expect("script");
    let report = run::run(server.addr, &token, &script).await.expect("run");
    print!("{}", report.text());
    assert_eq!(report.failures(), 0);
    assert_eq!(report.committed(), 6);

    let codex = &report.agents[0];
    let claude = &report.agents[1];
    assert_eq!(codex.client_kind, "codex");
    assert_eq!(claude.client_kind, "claudeCode");
    assert_ne!(codex.display_name, claude.display_name);
    assert_eq!(codex.display_name.split(' ').count(), 2);
    assert_eq!(claude.display_name.split(' ').count(), 2);
    assert_eq!(
        (codex.model.as_str(), codex.reasoning_effort.as_str()),
        ("gpt-6.3-astra", "high")
    );
    assert_eq!(
        (claude.model.as_str(), claude.reasoning_effort.as_str()),
        ("claude-opus", "medium")
    );

    // The hub merges writes that land in the same frame into one patch, so
    // count revisions, not patches: wait for the patch that reaches the
    // revision Billing ended on.
    let mut probe = McpClient::connect(
        server.addr,
        &token,
        identity("delight-probe", "none", "low"),
    )
    .await
    .expect("connect");
    probe.declare(atom::PROJECT).await.expect("context");
    let last = revision(&mut probe, atom::ARTBOARD_BILLING).await;
    let reached = |m: &Value| m["revision"].as_u64().is_some_and(|r| r >= last);
    if !tab.seen.iter().any(|m| m["type"] == "patch" && reached(m)) {
        let message = tab
            .until(|m| m["type"] == "resyncRequired" || (m["type"] == "patch" && reached(m)))
            .await;
        assert_eq!(message["type"], "patch", "the tab kept up: {message}");
    }
    assert!(
        !tab.seen.iter().any(|m| m["type"] == "resyncRequired"),
        "the tab kept up"
    );

    let mut colors = Vec::new();
    let mut writers = Vec::new();
    for (index, message) in tab.seen.iter().enumerate() {
        if message["type"] != "patch" {
            continue;
        }
        let actor = message["actorId"].as_str().expect("patch actor");
        // A merged patch carries its first write's cursor, so the matching
        // presence is any earlier writing presence with that cursor.
        let presence = tab.seen[..index]
            .iter()
            .find(|m| {
                m["type"] == "presenceUpserted"
                    && m["state"]["actor"]["id"] == actor
                    && m["state"]["activity"] == "writing"
                    && m["state"]["cursor"] == message["cursor"]
            })
            .unwrap_or_else(|| {
                panic!("patch {index} from {actor} without its writing presence first: {message}")
            });
        let agent = &presence["state"]["actor"]["agent"];
        assert!(agent["model"].is_string() && agent["reasoningEffort"].is_string());
        colors.push(presence["state"]["actor"]["color"].clone());
        writers.push(actor.to_string());
    }
    writers.sort();
    writers.dedup();
    assert_eq!(writers.len(), 2, "both agents' writes reached the tab");
    colors.sort_by_key(|c| c.to_string());
    colors.dedup();
    assert_eq!(colors.len(), 2, "two agents, two colors");
    server.stop().await;
}
