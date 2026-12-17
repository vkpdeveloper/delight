//! The W1-06 acceptance walkthrough, run against the seeded Atom project in
//! the in-memory backend.

use delight_mcp::memory::seed;
use delight_mcp::{AgentSession, CallToolResult, McpTools, MemoryBackend};
use delight_protocol::mcp::{
    CanvasOutput, CheckpointOutput, ContextOutput, FindOutput, HistoryOutput, InspectOutput,
    ReadOutput, SelectionOutput,
};
use delight_protocol::{
    AgentSessionId, CheckStatus, ClientInfo, ClientKind, EntityKind, ErrorCode, Node, PropValue,
    WriteResult,
};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

const PROJECT: &str = seed::PROJECT;

fn session(id: &str, client: &str) -> AgentSession {
    AgentSession::new(
        AgentSessionId(id.into()),
        ClientInfo {
            name: client.into(),
            version: "1.0.0".into(),
        },
    )
}

fn call(
    tools: &McpTools<MemoryBackend>,
    session: &mut AgentSession,
    name: &str,
    arguments: Value,
) -> CallToolResult {
    tools
        .call_tool(name, arguments, session)
        .unwrap_or_else(|unknown| panic!("{unknown}"))
}

fn ok<T: DeserializeOwned>(result: CallToolResult) -> T {
    assert!(
        !result.is_error,
        "tool call failed: {}",
        result
            .content
            .first()
            .map_or("", |content| content.text.as_str())
    );
    serde_json::from_value(result.structured_content.clone()).unwrap_or_else(|err| {
        panic!(
            "unexpected output shape: {err}\n{}",
            result.structured_content
        )
    })
}

fn codex_context(
    tools: &McpTools<MemoryBackend>,
    session: &mut AgentSession,
    effort: &str,
) -> ContextOutput {
    ok(call(
        tools,
        session,
        "context",
        json!({
            "projectId": PROJECT,
            "agent": { "model": "gpt-6.3-astra", "reasoningEffort": effort },
        }),
    ))
}

fn read_nodes(
    tools: &McpTools<MemoryBackend>,
    session: &mut AgentSession,
    artboard: &str,
    depth: u32,
) -> ReadOutput {
    ok(call(
        tools,
        session,
        "read",
        json!({ "projectId": PROJECT, "artboardId": artboard, "format": "nodes", "depth": depth }),
    ))
}

fn node<'a>(nodes: &'a [Node], id: &str) -> &'a Node {
    nodes
        .iter()
        .find(|node| node.id.as_str() == id)
        .unwrap_or_else(|| panic!("node {id} missing"))
}

#[test]
fn agent_walkthrough_on_atom() {
    let tools = McpTools::new(MemoryBackend::new());
    let mut codex = session("ses_codex000001", "codex-mcp-client");

    // A write before `context` is refused until the agent declares itself.
    let refused = call(
        &tools,
        &mut codex,
        "write",
        json!({
            "projectId": PROJECT,
            "operationId": "op_too_early",
            "expect": { "generation": 0, "artboards": { (seed::ARTBOARD_PROFILE): 3 } },
            "ops": [{ "op": "patchNode", "nodeId": seed::NODE_UPGRADE, "name": "Early" }],
        }),
    );
    assert_eq!(
        refused.error().map(|error| error.code),
        Some(ErrorCode::AgentIdentityRequired)
    );

    // context: the project map and the declared identity.
    let context = codex_context(&tools, &mut codex, "high");
    let agent = context.actor.agent.clone().expect("agent info");
    assert_eq!(agent.client_kind, ClientKind::Codex);
    assert_eq!(agent.model, "gpt-6.3-astra");
    assert_eq!(agent.reasoning_effort, "high");
    assert!(!context.actor.display_name.is_empty());
    assert!(
        context
            .pages
            .iter()
            .flat_map(|page| &page.artboards)
            .any(|artboard| artboard.name == "Profile")
    );
    assert!(context.link.starts_with("/p/prj_atom0000001"));

    // find locates the Profile artboard.
    let found: FindOutput = ok(call(
        &tools,
        &mut codex,
        "find",
        json!({ "projectId": PROJECT, "query": "Profile", "kinds": ["artboard"] }),
    ));
    let first = found.results.first().expect("a result");
    assert_eq!(first.id, seed::ARTBOARD_PROFILE);
    assert!(first.link.contains("artboard=ab_profile0001"));

    // read three levels: the fourth level is left out and says so.
    let profile = read_nodes(&tools, &mut codex, seed::ARTBOARD_PROFILE, 3);
    assert!(profile.truncated);
    assert_eq!(profile.artboard_revision, Some(3));
    assert!(
        profile
            .nodes
            .iter()
            .all(|node| node.id.as_str() != seed::NODE_CARD_NOTE)
    );
    let tsx: ReadOutput = ok(call(
        &tools,
        &mut codex,
        "read",
        json!({ "projectId": PROJECT, "artboardId": seed::ARTBOARD_PROFILE, "format": "tsx" }),
    ));
    let printed = tsx.tsx.expect("tsx");
    assert!(printed.contains("data-id=\"n_button000001\""));

    // canvas duplicates Profile into the Billing page.
    let duplicated: CanvasOutput = ok(call(
        &tools,
        &mut codex,
        "canvas",
        json!({
            "projectId": PROJECT,
            "ops": [{
                "op": "duplicateArtboard",
                "artboardId": seed::ARTBOARD_PROFILE,
                "pageId": seed::PAGE_BILLING,
                "name": "Billing",
            }],
            "operationId": "op_dup_profile",
            "expect": { "generation": 0, "document": 4 },
        }),
    ));
    let result = duplicated.result.expect("write result");
    let billing = result
        .created
        .iter()
        .find(|created| created.kind == EntityKind::Artboard)
        .map(|created| created.id.clone())
        .expect("new artboard");
    assert!(duplicated.pages.iter().any(|page| {
        page.page.id.as_str() == seed::PAGE_BILLING
            && page
                .artboards
                .iter()
                .any(|artboard| artboard.id.as_str() == billing)
    }));

    // write: insert into the copy with artboard and library revisions and
    // an operation ID; the result has created IDs, checks and a link.
    let copy = read_nodes(&tools, &mut codex, &billing, 10);
    let revision = copy.artboard_revision.expect("revision");
    let library = copy.library_revision;
    let request = json!({
        "projectId": PROJECT,
        "operationId": "op_billing_plan",
        "expect": { "generation": 0, "artboards": { (billing.clone()): revision }, "library": library },
        "ops": [{
            "op": "insertNodes",
            "parent": { "artboardId": billing },
            "position": { "kind": "end" },
            "nodes": [{
                "kind": "text",
                "name": "Plan",
                "props": { "content": { "kind": "string", "value": "Pro plan" } },
            }],
        }],
        "label": "Add the plan name",
    });
    let written: WriteResult = ok(call(&tools, &mut codex, "write", request.clone()));
    let inserted = written
        .created
        .iter()
        .find(|created| created.kind == EntityKind::Node)
        .map(|created| created.id.clone())
        .expect("created node");
    assert!(written.link.contains("node="));
    assert!(written.link.contains(&inserted));
    assert_eq!(written.checks.structure, CheckStatus::Passed);
    assert!(matches!(written.checks.visual, CheckStatus::Unavailable(_)));
    assert!(!written.replayed);
    assert_eq!(
        written
            .artboards
            .iter()
            .find(|(id, _)| id.as_str() == billing)
            .map(|(_, revision)| *revision),
        Some(revision + 1)
    );

    // The same operation again replays instead of writing twice.
    let replayed: WriteResult = ok(call(&tools, &mut codex, "write", request));
    assert!(replayed.replayed);
    assert_eq!(replayed.created, written.created);

    // A stale revision is refused with the current ones.
    let stale = call(
        &tools,
        &mut codex,
        "write",
        json!({
            "projectId": PROJECT,
            "operationId": "op_stale_write",
            "expect": { "generation": 0, "artboards": { (billing.clone()): revision } },
            "ops": [{ "op": "patchNode", "nodeId": inserted, "name": "Plan name" }],
        }),
    );
    let stale = stale.error().expect("stale error");
    assert_eq!(stale.code, ErrorCode::StaleRevision);
    assert!(stale.details.current.is_some());

    // inspect at 390 and 1440 in Light and Dark: no renderer here, so every
    // render says unavailable rather than passing.
    let inspected: InspectOutput = ok(call(
        &tools,
        &mut codex,
        "inspect",
        json!({
            "projectId": PROJECT,
            "artboardId": billing,
            "widths": [390, 1440],
            "modes": [
                { (seed::COLLECTION_THEME): seed::MODE_LIGHT },
                { (seed::COLLECTION_THEME): seed::MODE_DARK },
            ],
        }),
    ));
    assert_eq!(inspected.renders.len(), 4);
    assert!(
        inspected
            .renders
            .iter()
            .all(|render| matches!(render.result, CheckStatus::Unavailable(_)))
    );

    // selection: the instance a person selected.
    let selection: SelectionOutput = ok(call(
        &tools,
        &mut codex,
        "selection",
        json!({ "projectId": PROJECT }),
    ));
    let selected = selection.selections.first().expect("a selection");
    assert_eq!(selected.node_ids[0].as_str(), seed::NODE_UPGRADE);

    // A targeted write changes only that instance.
    let copy_before = read_nodes(&tools, &mut codex, &billing, 10);
    let before = read_nodes(&tools, &mut codex, seed::ARTBOARD_PROFILE, 10);
    let patched: WriteResult = ok(call(
        &tools,
        &mut codex,
        "write",
        json!({
            "projectId": PROJECT,
            "operationId": "op_7f3a",
            "expect": {
                "generation": 0,
                "artboards": { (seed::ARTBOARD_PROFILE): before.artboard_revision },
            },
            "ops": [{
                "op": "patchNode",
                "nodeId": seed::NODE_UPGRADE,
                "set": { "fill": { "kind": "token", "variableId": seed::VAR_PRIMARY } },
            }],
        }),
    ));
    assert_eq!(patched.artboards.len(), 1);
    let after = read_nodes(&tools, &mut codex, seed::ARTBOARD_PROFILE, 10);
    for old in &before.nodes {
        let new = node(&after.nodes, old.id.as_str());
        if old.id.as_str() == seed::NODE_UPGRADE {
            assert!(matches!(
                new.props.get(&delight_protocol::PropKey::new("fill")),
                Some(PropValue::Token(token)) if token.variable_id.as_str() == seed::VAR_PRIMARY
            ));
        } else {
            assert_eq!(new.props, old.props, "{} changed", old.id);
        }
    }
    let copy_after = read_nodes(&tools, &mut codex, &billing, 10);
    assert_eq!(copy_after.nodes, copy_before.nodes);

    // The committed write is attributed to the declared model and effort.
    let history: HistoryOutput = ok(call(
        &tools,
        &mut codex,
        "history",
        json!({ "action": "list", "projectId": PROJECT, "limit": 20 }),
    ));
    let latest = history.entries.first().expect("history entry");
    assert_eq!(latest.operation_id.as_str(), "op_7f3a");
    let attributed = latest.actor.agent.as_ref().expect("agent attribution");
    assert_eq!(attributed.model, "gpt-6.3-astra");
    assert_eq!(attributed.reasoning_effort, "high");
    assert_eq!(latest.actor.id, patched.actor_id);

    // checkpoint "Billing approved": an immutable ID and a viewer link.
    let checkpoint_call = json!({
        "action": "create",
        "projectId": PROJECT,
        "name": "Billing approved",
        "operationId": "op_cp_billing",
    });
    let saved: CheckpointOutput = ok(call(
        &tools,
        &mut codex,
        "checkpoint",
        checkpoint_call.clone(),
    ));
    let checkpoint = saved.checkpoints.first().expect("checkpoint").clone();
    assert_eq!(checkpoint.name, "Billing approved");
    let link = saved.link.expect("link");
    assert!(link.contains(&format!("checkpoint={}", checkpoint.id)));
    let again: CheckpointOutput = ok(call(&tools, &mut codex, "checkpoint", checkpoint_call));
    assert_eq!(again.checkpoints[0].id, checkpoint.id);

    // export TSX of the copy, with open issues attached.
    let exported: delight_protocol::mcp::ExportOutput = ok(call(
        &tools,
        &mut codex,
        "export",
        json!({ "projectId": PROJECT, "kind": "tsx", "artboardId": billing }),
    ));
    assert_eq!(exported.files.len(), 1);
    assert!(
        exported.files[0]
            .contents
            .as_deref()
            .is_some_and(|tsx| tsx.contains("Pro plan"))
    );
    assert!(!exported.manifest.unverified.is_empty());
    let plan = exported
        .manifest
        .node_refs
        .iter()
        .find(|reference| reference.node_id.as_str() == inserted)
        .expect("a source position for the inserted node");
    assert_eq!(plan.file, exported.files[0].path);
    assert!(plan.line >= 1 && plan.column >= 1);
}

#[test]
fn identity_comes_from_the_declaration_and_the_client() {
    let tools = McpTools::new(MemoryBackend::new());

    // No declared kind: the client name decides.
    let mut codex = session("ses_codex000002", "codex-mcp-client");
    let first = codex_context(&tools, &mut codex, "high");
    assert_eq!(
        first.actor.agent.as_ref().map(|agent| agent.client_kind),
        Some(ClientKind::Codex)
    );

    // A declared kind wins over the client name.
    let mut claude = session("ses_claude000001", "generic-mcp-client");
    let other: ContextOutput = ok(call(
        &tools,
        &mut claude,
        "context",
        json!({
            "projectId": PROJECT,
            "agent": {
                "model": "claude-sonnet-4-5",
                "reasoningEffort": "medium",
                "clientKind": "claudeCode",
            },
        }),
    ));
    let agent = other.actor.agent.as_ref().expect("agent");
    assert_eq!(agent.client_kind, ClientKind::ClaudeCode);
    assert_eq!(agent.model, "claude-sonnet-4-5");
    assert_eq!(agent.reasoning_effort, "medium");

    // Two agents get different names and colors.
    assert_ne!(first.actor.display_name, other.actor.display_name);
    assert_ne!(first.actor.color, other.actor.color);
    assert_ne!(first.actor.id, other.actor.id);

    // Declaring again with a different effort makes a new actor with the
    // same name and color.
    let redeclared = codex_context(&tools, &mut codex, "low");
    assert_ne!(redeclared.actor.id, first.actor.id);
    assert_eq!(redeclared.actor.display_name, first.actor.display_name);
    assert_eq!(redeclared.actor.color, first.actor.color);
    assert_eq!(
        redeclared
            .actor
            .agent
            .as_ref()
            .map(|agent| agent.reasoning_effort.as_str()),
        Some("low")
    );

    // A missing model is refused.
    let mut anonymous = session("ses_anon00000001", "codex-mcp-client");
    let refused = call(
        &tools,
        &mut anonymous,
        "context",
        json!({ "projectId": PROJECT, "agent": { "model": "", "reasoningEffort": "high" } }),
    );
    assert!(refused.is_error);
}

#[test]
fn unknown_tools_and_bad_arguments() {
    let tools = McpTools::new(MemoryBackend::new());
    let mut agent = session("ses_codex000003", "codex-mcp-client");
    assert!(tools.call_tool("paint", json!({}), &mut agent).is_err());
    let bad = call(&tools, &mut agent, "find", json!({ "projectId": PROJECT }));
    assert_eq!(
        bad.error().map(|error| error.code),
        Some(ErrorCode::InvalidRequest)
    );
    assert_eq!(tools.list_tools().len(), 15);
}
