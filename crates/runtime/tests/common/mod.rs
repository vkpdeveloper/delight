//! Shared helpers for the runtime's acceptance tests: a seeded Atom project,
//! scripted agents calling the real MCP tools, and a hub connection that
//! stands in for an editor tab.

#![allow(dead_code)]

use delight_mcp::{AgentSession, McpTools};
use delight_protocol::sync::{ServerMessage, Subscription};
use delight_protocol::{
    Actor, ActorId, ActorKind, AgentSessionId, ClientInfo, ProjectId, ProtocolError, WriteResult,
};
use delight_runtime::seed::{atom, seed_atom};
use delight_runtime::{Runtime, RuntimeConfig};
use delight_sync::Connection;
use serde_json::{Value, json};
use std::path::Path;
use tempfile::TempDir;

pub struct Env {
    pub dir: TempDir,
    pub runtime: Runtime,
    pub tools: McpTools<Runtime>,
}

/// A fresh folder with the Atom project and a runtime over it.
pub fn env() -> Env {
    let dir = tempfile::tempdir().expect("temp dir");
    seed_atom(dir.path()).expect("seed the Atom project");
    let (runtime, tools) = start(dir.path());
    Env {
        dir,
        runtime,
        tools,
    }
}

/// A runtime over an existing folder, as after a server restart.
pub fn start(dir: &Path) -> (Runtime, McpTools<Runtime>) {
    let runtime = Runtime::new(RuntimeConfig::new(dir)).expect("start the runtime");
    let tools = McpTools::new(runtime.clone());
    (runtime, tools)
}

pub fn project() -> ProjectId {
    ProjectId(atom::PROJECT.into())
}

/// A new MCP session for a client, like an agent's `initialize`.
pub fn session(client: &str, version: &str) -> AgentSession {
    AgentSession::new(
        AgentSessionId::generate(),
        ClientInfo {
            name: client.into(),
            version: version.into(),
        },
    )
}

/// Runs a tool call that must succeed and returns its structured answer.
pub fn call(
    tools: &McpTools<Runtime>,
    session: &mut AgentSession,
    tool: &str,
    args: Value,
) -> Value {
    let result = tools
        .call_tool(tool, args.clone(), session)
        .unwrap_or_else(|unknown| panic!("unknown tool {unknown:?}"));
    if let Some(error) = result.error() {
        panic!("`{tool}` failed: {error:?}\nargs: {args}");
    }
    result.structured_content
}

/// Runs a tool call that must fail and returns its error.
pub fn call_err(
    tools: &McpTools<Runtime>,
    session: &mut AgentSession,
    tool: &str,
    args: Value,
) -> ProtocolError {
    let result = tools
        .call_tool(tool, args.clone(), session)
        .unwrap_or_else(|unknown| panic!("unknown tool {unknown:?}"));
    result
        .error()
        .unwrap_or_else(|| panic!("`{tool}` should have failed\nargs: {args}"))
}

/// Declares the agent with `context` and returns its actor.
pub fn context(
    tools: &McpTools<Runtime>,
    session: &mut AgentSession,
    model: &str,
    effort: &str,
    client_kind: Option<&str>,
) -> Actor {
    let mut agent = json!({ "model": model, "reasoningEffort": effort });
    if let Some(kind) = client_kind {
        agent["clientKind"] = json!(kind);
    }
    let answer = call(
        tools,
        session,
        "context",
        json!({ "projectId": atom::PROJECT, "agent": agent }),
    );
    serde_json::from_value(answer["actor"].clone()).expect("context returns the actor")
}

/// A `write` batch as the session's agent.
pub fn write_args(
    operation_id: &str,
    generation: u64,
    artboards: Value,
    ops: Value,
    label: &str,
) -> Value {
    json!({
        "projectId": atom::PROJECT,
        "operationId": operation_id,
        "expect": { "generation": generation, "artboards": artboards },
        "ops": ops,
        "label": label,
    })
}

pub fn write(tools: &McpTools<Runtime>, session: &mut AgentSession, args: Value) -> WriteResult {
    let answer = call(tools, session, "write", args);
    serde_json::from_value(answer).expect("write returns a WriteResult")
}

/// A person, as an editor tab connects.
pub fn person(name: &str) -> Actor {
    Actor {
        id: ActorId(format!("act_person{}", name.to_ascii_lowercase())),
        kind: ActorKind::Person,
        display_name: name.into(),
        color: "#2563EB".into(),
        agent: None,
    }
}

/// An editor tab watching an artboard and the project's presence.
pub fn watch(runtime: &Runtime, viewer: Actor, artboard: &str) -> Connection {
    let connection = runtime.hub().connect(viewer);
    connection.subscribe(
        "presence",
        Subscription::Presence(delight_protocol::sync::ProjectScope {
            project_id: project(),
        }),
    );
    connection.subscribe(
        "artboard",
        Subscription::Artboard(delight_protocol::sync::ArtboardScope {
            project_id: project(),
            artboard_id: delight_protocol::ArtboardId(artboard.into()),
        }),
    );
    connection
}

/// Runs a hub frame and returns everything queued for the tab.
pub fn drain(runtime: &Runtime, connection: &Connection) -> Vec<ServerMessage> {
    runtime.hub().tick();
    let mut out = Vec::new();
    while let Some(message) = connection.try_recv() {
        out.push(message);
    }
    out
}

/// The current revision of an artboard.
pub fn revision(runtime: &Runtime, artboard: &str) -> u64 {
    use delight_mcp::Backend;
    runtime
        .artboard(&project(), &delight_protocol::ArtboardId(artboard.into()))
        .expect("artboard")
        .revision
}

/// The project's generation.
pub fn generation(runtime: &Runtime) -> u64 {
    use delight_mcp::Backend;
    runtime.project(&project()).expect("project").generation
}

/// The starter Button's component ID.
pub fn button_component() -> String {
    delight_starter::component("Button")
        .expect("starter Button")
        .id
        .0
        .clone()
}

/// A starter variable's ID.
pub fn variable(name: &str) -> String {
    delight_starter::variable_id(name)
        .expect("starter variable")
        .0
}
