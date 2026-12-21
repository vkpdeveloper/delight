//! Prototypes over MCP: flows in `context`, the map `read` returns with
//! format `prototype`, and `<Interaction>` in printed TSX.

use delight_mcp::memory::seed;
use delight_mcp::{AgentSession, CallToolResult, McpTools, MemoryBackend};
use delight_protocol::mcp::{ContextOutput, PrototypeScreen, ReadOutput};
use delight_protocol::{AgentSessionId, ClientInfo, WriteResult};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};

const PROJECT: &str = seed::PROJECT;
const GONE: &str = "ab_gone00000001";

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

fn context(tools: &McpTools<MemoryBackend>, session: &mut AgentSession) -> ContextOutput {
    ok(call(
        tools,
        session,
        "context",
        json!({
            "projectId": PROJECT,
            "agent": { "model": "claude-test", "reasoningEffort": "medium" },
        }),
    ))
}

fn revision(context: &ContextOutput, artboard: &str) -> u64 {
    context
        .pages
        .iter()
        .flat_map(|page| &page.artboards)
        .find(|summary| summary.id.as_str() == artboard)
        .map(|summary| summary.revision)
        .unwrap_or_else(|| panic!("artboard {artboard} missing"))
}

fn screen<'a>(screens: &'a [PrototypeScreen], id: &str) -> &'a PrototypeScreen {
    screens
        .iter()
        .find(|screen| screen.artboard_id.as_str() == id)
        .unwrap_or_else(|| panic!("screen {id} missing from {screens:#?}"))
}

/// Links Profile to Settings, adds a broken overlay link and a way back,
/// and starts a flow at Profile.
fn wire(tools: &McpTools<MemoryBackend>, session: &mut AgentSession) {
    let before = context(tools, session);
    let result: WriteResult = ok(call(
        tools,
        session,
        "write",
        json!({
            "projectId": PROJECT,
            "operationId": "op_wire_prototype",
            "expect": {
                "generation": before.project.generation,
                "artboards": {
                    (seed::ARTBOARD_PROFILE): revision(&before, seed::ARTBOARD_PROFILE),
                    (seed::ARTBOARD_SETTINGS): revision(&before, seed::ARTBOARD_SETTINGS),
                },
            },
            "ops": [
                {
                    "op": "patchNode",
                    "nodeId": seed::NODE_UPGRADE,
                    "interactions": [{
                        "trigger": { "kind": "click" },
                        "action": {
                            "kind": "navigate",
                            "artboardId": seed::ARTBOARD_SETTINGS,
                            "transition": { "animation": "push" }
                        },
                        "intent": "Upgrade the plan"
                    }]
                },
                {
                    "op": "patchNode",
                    "nodeId": seed::NODE_SIGN_OUT,
                    "interactions": [{
                        "trigger": { "kind": "click" },
                        "action": { "kind": "openOverlay", "artboardId": GONE }
                    }]
                },
                {
                    "op": "patchNode",
                    "nodeId": seed::NODE_SETTINGS_SAVE,
                    "interactions": [{
                        "trigger": { "kind": "click" },
                        "action": { "kind": "back" }
                    }]
                },
                {
                    "op": "updateArtboard",
                    "artboardId": seed::ARTBOARD_PROFILE,
                    "flow": { "name": "Upgrade", "description": "From the profile to settings." }
                }
            ],
        }),
    ));
    assert!(!result.replayed);
}

fn session() -> AgentSession {
    AgentSession::new(
        AgentSessionId("ses_proto000001".into()),
        ClientInfo {
            name: "claude-code".into(),
            version: "1.0.0".into(),
        },
    )
}

#[test]
fn context_lists_flows_and_read_maps_the_prototype() {
    let tools = McpTools::new(MemoryBackend::new());
    let mut agent = session();
    let empty = context(&tools, &mut agent);
    assert!(empty.flows.is_empty());

    wire(&tools, &mut agent);

    let after = context(&tools, &mut agent);
    assert_eq!(after.flows.len(), 1, "{:#?}", after.flows);
    let flow = &after.flows[0];
    assert_eq!(flow.artboard_id.as_str(), seed::ARTBOARD_PROFILE);
    assert_eq!(flow.name, "Upgrade");
    assert_eq!(flow.screen_count, 2);
    let profile = after
        .pages
        .iter()
        .flat_map(|page| &page.artboards)
        .find(|summary| summary.id.as_str() == seed::ARTBOARD_PROFILE)
        .expect("profile");
    assert_eq!(
        profile.flow.as_ref().map(|flow| flow.name.as_str()),
        Some("Upgrade")
    );

    let read: ReadOutput = ok(call(
        &tools,
        &mut agent,
        "read",
        json!({ "projectId": PROJECT, "artboardId": seed::ARTBOARD_PROFILE, "format": "prototype" }),
    ));
    let map = read.prototype.expect("a prototype map");
    assert!(!map.truncated);
    assert_eq!(map.flows.len(), 1);
    let order: Vec<&str> = map.screens.iter().map(|s| s.artboard_id.as_str()).collect();
    assert_eq!(order, [seed::ARTBOARD_PROFILE, seed::ARTBOARD_SETTINGS]);

    let profile = screen(&map.screens, seed::ARTBOARD_PROFILE);
    assert!(profile.flow.is_some());
    assert!(profile.reached_from.is_empty());
    let upgrade = profile
        .links
        .iter()
        .find(|link| link.node_id.as_str() == seed::NODE_UPGRADE)
        .expect("upgrade link");
    assert_eq!(upgrade.element, "Button");
    assert!(!upgrade.broken);
    assert!(
        upgrade
            .summary
            .contains("→ go to Settings (push from the right). Means: Upgrade the plan"),
        "{}",
        upgrade.summary
    );
    // Stored transitions are normalized: push comes from the right.
    assert_eq!(
        upgrade.interaction.action,
        serde_json::from_value(json!({
            "kind": "navigate",
            "artboardId": seed::ARTBOARD_SETTINGS,
            "transition": { "animation": "push", "from": "right", "durationMs": 300, "easing": "easeOut" }
        }))
        .unwrap()
    );
    let sign_out = profile
        .links
        .iter()
        .find(|link| link.node_id.as_str() == seed::NODE_SIGN_OUT)
        .expect("sign out link");
    assert!(sign_out.broken);
    assert!(
        sign_out.summary.contains("open a missing screen"),
        "{}",
        sign_out.summary
    );

    let settings = screen(&map.screens, seed::ARTBOARD_SETTINGS);
    assert_eq!(
        settings
            .reached_from
            .iter()
            .map(|id| id.as_str())
            .collect::<Vec<_>>(),
        [seed::ARTBOARD_PROFILE]
    );
    assert!(!settings.overlay);
    assert!(
        settings
            .links
            .iter()
            .any(|link| link.summary.ends_with("→ go back"))
    );

    // With no target, the read walks every flow.
    let flows: ReadOutput = ok(call(
        &tools,
        &mut agent,
        "read",
        json!({ "projectId": PROJECT, "format": "prototype" }),
    ));
    assert_eq!(flows.prototype.expect("map").screens.len(), 2);

    // From a page: its screens and where they lead.
    let page: ReadOutput = ok(call(
        &tools,
        &mut agent,
        "read",
        json!({ "projectId": PROJECT, "pageId": seed::PAGE_SCREENS, "format": "prototype" }),
    ));
    let page = page.prototype.expect("map");
    assert!(
        page.screens
            .iter()
            .any(|s| s.artboard_id.as_str() == seed::ARTBOARD_PROFILE)
    );

    // Printed TSX carries the interactions.
    let tsx: ReadOutput = ok(call(
        &tools,
        &mut agent,
        "read",
        json!({ "projectId": PROJECT, "artboardId": seed::ARTBOARD_PROFILE, "format": "tsx", "depth": 10 }),
    ));
    let tsx = tsx.tsx.expect("tsx");
    assert!(
        tsx.contains(&format!(
            "<Interaction on=\"click\" navigate=\"{}\" transition=\"push\" intent=\"Upgrade the plan\" />",
            seed::ARTBOARD_SETTINGS
        )),
        "{tsx}"
    );

    // A TSX export keeps the interactions as markup and lists each one with
    // its sentence; none becomes a callback.
    let exported: delight_protocol::mcp::ExportOutput = ok(call(
        &tools,
        &mut agent,
        "export",
        json!({ "projectId": PROJECT, "kind": "tsx", "artboardId": seed::ARTBOARD_PROFILE }),
    ));
    let upgrade = exported
        .manifest
        .interactions
        .iter()
        .find(|i| i.node_id.as_str() == seed::NODE_UPGRADE)
        .expect("the upgrade interaction is listed");
    assert!(
        upgrade.summary.contains("go to Settings")
            && upgrade.summary.ends_with("Means: Upgrade the plan"),
        "{}",
        upgrade.summary
    );
    assert!(
        exported
            .manifest
            .interactions
            .iter()
            .all(|i| i.handler.is_none())
    );
    assert!(
        exported
            .manifest
            .interactions
            .iter()
            .any(|i| i.summary.contains("a missing screen")),
        "{:#?}",
        exported.manifest.interactions
    );
}

#[test]
fn reading_a_missing_screen_is_not_found() {
    let tools = McpTools::new(MemoryBackend::new());
    let mut agent = session();
    context(&tools, &mut agent);
    let result = call(
        &tools,
        &mut agent,
        "read",
        json!({ "projectId": PROJECT, "artboardId": GONE, "format": "prototype" }),
    );
    assert!(result.is_error);
}

#[test]
fn long_chains_are_cut_at_fifty_screens() {
    let tools = McpTools::new(MemoryBackend::new());
    let mut agent = session();
    let before = context(&tools, &mut agent);
    let ids: Vec<String> = (0..55).map(|index| format!("ab_chain{index:04}")).collect();
    let mut ops = Vec::new();
    for (index, id) in ids.iter().enumerate() {
        ops.push(json!({
            "op": "createArtboard",
            "id": id,
            "pageId": seed::PAGE_BILLING,
            "name": format!("Step {index}"),
            "x": 0, "y": 0, "width": 390, "height": 844
        }));
    }
    for (index, id) in ids.iter().enumerate() {
        let mut interactions = Vec::new();
        if let Some(next) = ids.get(index + 1) {
            interactions.push(json!({
                "trigger": { "kind": "click" },
                "action": { "kind": "navigate", "artboardId": next }
            }));
        }
        ops.push(json!({
            "op": "insertNodes",
            "parent": { "artboardId": id },
            "position": { "kind": "end" },
            "nodes": [{ "kind": "frame", "name": "Next", "interactions": interactions }]
        }));
    }
    let _: WriteResult = ok(call(
        &tools,
        &mut agent,
        "write",
        json!({
            "projectId": PROJECT,
            "operationId": "op_chain_prototype",
            "expect": {
                "generation": before.project.generation,
                "document": before.project.document_revision,
            },
            "ops": ops,
        }),
    ));
    let read: ReadOutput = ok(call(
        &tools,
        &mut agent,
        "read",
        json!({ "projectId": PROJECT, "artboardId": ids[0], "format": "prototype" }),
    ));
    assert!(read.truncated);
    let map = read.prototype.expect("map");
    assert!(map.truncated);
    assert_eq!(map.screens.len(), 50);
    assert_eq!(map.screens[49].artboard_id.as_str(), ids[49]);
}
