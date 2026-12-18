//! W2-01's acceptance tests, run in process: scripted agents call the real
//! MCP tools on the real store, and an editor tab watches through the hub.
//! The same vertical slice runs over HTTP and WebSocket in
//! `crates/agent-sim/tests/full_stack.rs`.

mod common;

use common::*;
use delight_engine::Role;
use delight_mcp::{Backend, CheckpointRequest};
use delight_protocol::sync::{Activity, CursorTarget, ServerMessage};
use delight_protocol::{
    ActorKind, ArtboardId, ClientKind, ErrorCode, Generation, Node, NodeId, OperationId, PageId,
    PropKey, ScalarValue,
};
use delight_runtime::seed::atom;
use serde_json::json;

fn node(runtime: &delight_runtime::Runtime, id: &str) -> Option<Node> {
    runtime
        .locate_node(&project(), &NodeId(id.into()))
        .expect("locate")
        .map(|artboard| {
            runtime
                .nodes(&project(), &artboard)
                .expect("nodes")
                .into_iter()
                .find(|node| node.id.0 == id)
                .expect("node on its artboard")
        })
}

fn label_of(node: &Node) -> Option<String> {
    match node.instance.as_ref()?.props.get("label")? {
        ScalarValue::String(label) => Some(label.clone()),
        _ => None,
    }
}

fn button_op(id: &str, parent: &str, artboard: &str, label: &str) -> serde_json::Value {
    json!({
        "op": "insertNodes",
        "parent": { "artboardId": artboard, "nodeId": parent },
        "position": { "kind": "end" },
        "nodes": [{
            "id": id,
            "kind": "instance",
            "name": label,
            "instance": {
                "componentId": button_component(),
                "variants": { "variant": "default", "size": "default" },
                "props": { "label": label }
            }
        }]
    })
}

/// The color token a Button instance's fill resolves to: its `variant`
/// option (or the default) in the project's Button definition, read from
/// that option's `bg-<token>` class.
fn button_fill_token(runtime: &delight_runtime::Runtime, button: &Node) -> String {
    let instance = button.instance.as_ref().expect("an instance");
    let library = runtime.library(&project()).expect("library");
    let definition = library
        .components
        .iter()
        .find(|component| component.id == instance.component_id)
        .expect("the Button definition");
    let axis = definition
        .variants
        .iter()
        .find(|axis| axis.name == "variant")
        .expect("the variant axis");
    let chosen = instance
        .variants
        .get("variant")
        .cloned()
        .unwrap_or_else(|| axis.default_option.clone());
    let option = axis
        .options
        .iter()
        .find(|option| option.name == chosen)
        .expect("the chosen variant");
    option
        .classes
        .split_whitespace()
        .find_map(|class| {
            class
                .strip_prefix("bg-")
                .filter(|token| !token.contains('/'))
        })
        .expect("a fill token class")
        .to_string()
}

fn set_label(id: &str, label: &str) -> serde_json::Value {
    json!({ "op": "setInstance", "nodeId": id, "props": { "label": label } })
}

/// Agents' presence must reach a viewer before the patch of the same write,
/// with the same cursor. The hub merges the patches of one frame and keeps
/// the first write's cursor, so the presence to match is any earlier one.
fn assert_presence_before_patch(messages: &[ServerMessage]) {
    for (index, message) in messages.iter().enumerate() {
        let ServerMessage::Patch(patch) = message else {
            continue;
        };
        let Some(actor) = &patch.actor_id else {
            continue;
        };
        let is_agent = messages.iter().any(|m| {
            matches!(m, ServerMessage::PresenceUpserted(p)
                if &p.state.actor.id == actor && p.state.actor.kind == ActorKind::Agent)
        });
        if !is_agent {
            continue;
        }
        let matched = messages[..index].iter().any(|earlier| {
            matches!(earlier, ServerMessage::PresenceUpserted(upserted)
                if &upserted.state.actor.id == actor
                    && upserted.state.activity == Activity::Writing
                    && upserted.state.cursor == patch.cursor)
        });
        assert!(
            matched,
            "patch {index} from {actor} arrived without the agent's writing presence at {:?} first",
            patch.cursor
        );
    }
}

#[test]
fn vertical_slice_agent_and_person_then_restart_and_restore() {
    let env = env();
    let pid = project();
    let viewer = person("Kuru");
    let tab = watch(&env.runtime, viewer.clone(), atom::ARTBOARD_PROFILE);
    let opened = drain(&env.runtime, &tab);
    assert!(
        opened
            .iter()
            .any(|m| matches!(m, ServerMessage::Subscribed(_))),
        "the tab gets its snapshots"
    );

    // An external agent adds a linked Button to Profile.
    let mut codex = session("codex-mcp-client", "0.80.0");
    let agent = context(&env.tools, &mut codex, "gpt-6.3-astra", "high", None);
    assert_eq!(agent.kind, ActorKind::Agent);
    let rev = revision(&env.runtime, atom::ARTBOARD_PROFILE);
    let added = write(
        &env.tools,
        &mut codex,
        write_args(
            "op_slice_add_button",
            0,
            json!({ (atom::ARTBOARD_PROFILE): rev }),
            json!([button_op(
                "n_slicebutton1",
                atom::PROFILE_MAIN,
                atom::ARTBOARD_PROFILE,
                "Start trial"
            )]),
            "Adding a trial button",
        ),
    );
    assert_eq!(added.actor_id, agent.id);
    let after_agent = added.artboards[&ArtboardId(atom::ARTBOARD_PROFILE.into())];
    let seen = drain(&env.runtime, &tab);
    assert_presence_before_patch(&seen);
    let patch_rev = seen
        .iter()
        .find_map(|m| match m {
            ServerMessage::Patch(patch) if patch.actor_id.as_ref() == Some(&agent.id) => {
                Some(patch.revision)
            }
            _ => None,
        })
        .expect("the tab sees the agent's patch");
    assert_eq!(
        patch_rev, after_agent,
        "agent and tab see the same revision"
    );
    let button = node(&env.runtime, "n_slicebutton1").expect("the button exists");
    assert_eq!(button.last_edited_by.as_ref(), Some(&agent.id));
    assert_eq!(
        button.instance.as_ref().map(|i| i.component_id.0.clone()),
        Some(button_component()),
        "the button is linked to the library Button"
    );

    // The person changes the button's fill token while watching, through
    // the variant the Button exposes to instances (an instance can't set
    // `fill` itself).
    assert_eq!(button_fill_token(&env.runtime, &button), "primary");
    let request: delight_protocol::WriteRequest = serde_json::from_value(write_args(
        "op_slice_person_token",
        0,
        json!({ (atom::ARTBOARD_PROFILE): after_agent }),
        json!([{ "op": "setInstance", "nodeId": "n_slicebutton1", "variants": { "variant": "secondary" } }]),
        "Changing the button color",
    ))
    .expect("request");
    let by_person = env
        .runtime
        .write_as(&request, &viewer, Role::Maintainer)
        .expect("the person's write commits");
    let after_person = by_person.artboards[&ArtboardId(atom::ARTBOARD_PROFILE.into())];
    let seen = drain(&env.runtime, &tab);
    assert!(seen.iter().any(|m| matches!(m,
        ServerMessage::Patch(p) if p.revision == after_person && p.actor_id.as_ref() == Some(&viewer.id))));
    assert_eq!(revision(&env.runtime, atom::ARTBOARD_PROFILE), after_person);
    let button = node(&env.runtime, "n_slicebutton1").expect("the button exists");
    assert_eq!(
        button_fill_token(&env.runtime, &button),
        "secondary",
        "the button now fills with the secondary token"
    );
    println!("agent revision {after_agent}, person revision {after_person}: both sides agree");

    // Save this version.
    let saved = env
        .runtime
        .create_checkpoint(
            &CheckpointRequest {
                project_id: &pid,
                name: "Trial button in secondary",
                note: "",
                operation_id: Some(&OperationId("op_slice_checkpoint".into())),
            },
            &agent,
        )
        .expect("checkpoint");

    // The browser closes; the agent keeps editing.
    drop(tab);
    write(
        &env.tools,
        &mut codex,
        write_args(
            "op_slice_after_close",
            0,
            json!({ (atom::ARTBOARD_PROFILE): after_person }),
            json!([set_label("n_slicebutton1", "Buy now")]),
            "Renaming the button",
        ),
    );
    assert_eq!(
        label_of(&node(&env.runtime, "n_slicebutton1").unwrap()).as_deref(),
        Some("Buy now")
    );

    // The server restarts.
    env.runtime.shutdown();
    drop(env.tools);
    drop(env.runtime);
    let (runtime, tools) = start(env.dir.path());
    let button = node(&runtime, "n_slicebutton1").expect("the button survives a restart");
    assert_eq!(label_of(&button).as_deref(), Some("Buy now"));

    // The full earlier version is recovered.
    let mut codex = session("codex-mcp-client", "0.80.0");
    let agent = context(&tools, &mut codex, "gpt-6.3-astra", "high", None);
    let plan = runtime
        .plan_restore(&pid, &saved.id)
        .expect("plan the restore");
    let restored = runtime
        .restore(&pid, &saved.id, plan.expected_generation, &agent)
        .expect("restore");
    assert_eq!(restored.generation, plan.expected_generation + 1);
    let button = node(&runtime, "n_slicebutton1").expect("the button is back");
    assert_eq!(label_of(&button).as_deref(), Some("Start trial"));
    assert_eq!(
        button_fill_token(&runtime, &button),
        "secondary",
        "the person's token change is part of the restored version"
    );
    let stale = call_err(
        &tools,
        &mut codex,
        "write",
        write_args(
            "op_slice_stale_generation",
            0,
            json!({}),
            json!([set_label("n_slicebutton1", "Old generation")]),
            "Writing against the old generation",
        ),
    );
    assert_eq!(stale.code, ErrorCode::StaleGeneration);
    println!(
        "restored checkpoint {} at generation {}",
        saved.id, restored.generation
    );
}

#[test]
fn retry_after_disconnect_and_racing_edits() {
    let env = env();
    let mut first = session("claude-code", "2.1.0");
    context(&env.tools, &mut first, "claude-opus", "medium", None);
    let rev = revision(&env.runtime, atom::ARTBOARD_PROFILE);
    let insert = write_args(
        "op_retry_insert",
        0,
        json!({ (atom::ARTBOARD_PROFILE): rev }),
        json!([button_op(
            "n_retrybutton1",
            atom::PROFILE_MAIN,
            atom::ARTBOARD_PROFILE,
            "Retry me"
        )]),
        "Adding a button",
    );
    let committed = write(&env.tools, &mut first, insert.clone());
    assert!(!committed.replayed);

    // The connection drops after the commit; the agent reconnects and retries.
    drop(first);
    let mut again = session("claude-code", "2.1.0");
    context(&env.tools, &mut again, "claude-opus", "medium", None);
    let replay = write(&env.tools, &mut again, insert);
    assert!(replay.replayed, "the retry returns the stored result");
    assert_eq!(replay.artboards, committed.artboards);

    // Two agents race on that node.
    let mut other = session("codex-mcp-client", "0.80.0");
    context(&env.tools, &mut other, "gpt-6.3-astra", "low", None);
    let rev = revision(&env.runtime, atom::ARTBOARD_PROFILE);
    let tools = &env.tools;
    let (a, b) = std::thread::scope(|scope| {
        let a = scope.spawn(|| {
            tools
                .call_tool(
                    "write",
                    write_args(
                        "op_race_a",
                        0,
                        json!({ (atom::ARTBOARD_PROFILE): rev }),
                        json!([set_label("n_retrybutton1", "Label from A")]),
                        "Relabeling",
                    ),
                    &mut again,
                )
                .expect("known tool")
        });
        let b = scope.spawn(|| {
            tools
                .call_tool(
                    "write",
                    write_args(
                        "op_race_b",
                        0,
                        json!({ (atom::ARTBOARD_PROFILE): rev }),
                        json!([set_label("n_retrybutton1", "Label from B")]),
                        "Relabeling",
                    ),
                    &mut other,
                )
                .expect("known tool")
        });
        (a.join().unwrap(), b.join().unwrap())
    });
    let accepted = [&a, &b].iter().filter(|r| r.error().is_none()).count();
    assert_eq!(accepted, 1, "exactly one change is accepted");
    let refused = [a, b]
        .into_iter()
        .find_map(|r| r.error())
        .expect("one is refused");
    assert!(
        matches!(refused.code, ErrorCode::StaleRevision | ErrorCode::Conflict),
        "refused with {:?}",
        refused.code
    );
    assert!(
        refused.details.next_action.is_some(),
        "the refused actor gets a recoverable explanation"
    );
    println!("refused: {:?}: {}", refused.code, refused.message);

    // Reopen.
    env.runtime.shutdown();
    let (runtime, _tools) = start(env.dir.path());
    let nodes = runtime
        .nodes(&project(), &ArtboardId(atom::ARTBOARD_PROFILE.into()))
        .unwrap();
    assert_eq!(
        nodes.iter().filter(|n| n.id.0 == "n_retrybutton1").count(),
        1,
        "one inserted node"
    );
    let history = runtime.history(&project()).unwrap();
    let relabels = history
        .iter()
        .filter(|entry| entry.operation_id.0.starts_with("op_race_"))
        .count();
    assert_eq!(relabels, 1, "exactly one accepted change in history");
}

#[test]
fn moving_billing_keeps_links_and_duplicates_keep_the_component() {
    let env = env();
    let pid = project();
    let mut mover = session("codex-mcp-client", "0.80.0");
    context(&env.tools, &mut mover, "gpt-6.3-astra", "medium", None);
    let mut editor = session("claude-code", "2.1.0");
    context(&env.tools, &mut editor, "claude-opus", "high", None);

    let profile_rev = revision(&env.runtime, atom::ARTBOARD_PROFILE);
    let document = env.runtime.project(&pid).unwrap().document_revision;
    let mut move_args = write_args(
        "op_move_billing",
        0,
        json!({ (atom::ARTBOARD_BILLING): revision(&env.runtime, atom::ARTBOARD_BILLING) }),
        json!([
            { "op": "createPage", "id": "pg_billingpage1", "name": "Billing", "position": { "kind": "end" } },
            { "op": "moveArtboard", "artboardId": atom::ARTBOARD_BILLING, "pageId": "pg_billingpage1", "position": { "kind": "end" } }
        ]),
        "Moving Billing to its own page",
    );
    move_args["expect"]["document"] = json!(document);
    let tools = &env.tools;
    let (moved, edited) = std::thread::scope(|scope| {
        let moved = scope.spawn(|| {
            tools
                .call_tool("write", move_args, &mut mover)
                .expect("known tool")
        });
        let edited = scope.spawn(|| {
            tools
                .call_tool(
                    "write",
                    write_args(
                        "op_edit_profile",
                        0,
                        json!({ (atom::ARTBOARD_PROFILE): profile_rev }),
                        json!([set_label(atom::PROFILE_BUTTON, "Upgrade now")]),
                        "Relabeling the upgrade button",
                    ),
                    &mut editor,
                )
                .expect("known tool")
        });
        (moved.join().unwrap(), edited.join().unwrap())
    });
    assert!(moved.error().is_none(), "move: {:?}", moved.error());
    assert!(edited.error().is_none(), "edit: {:?}", edited.error());

    let billing = env
        .runtime
        .artboard(&pid, &ArtboardId(atom::ARTBOARD_BILLING.into()))
        .expect("the Billing link still opens Billing");
    assert_eq!(billing.name, "Billing");
    assert_eq!(billing.page_id, PageId("pg_billingpage1".into()));

    // Duplicate the Billing button: the copy keeps the component link and
    // its label changes on its own.
    let rev = revision(&env.runtime, atom::ARTBOARD_BILLING);
    let duplicated = write(
        &env.tools,
        &mut mover,
        write_args(
            "op_duplicate_button",
            0,
            json!({ (atom::ARTBOARD_BILLING): rev }),
            json!([{ "op": "duplicateNodes", "nodeIds": [atom::BILLING_BUTTON] }]),
            "Duplicating the card button",
        ),
    );
    let copy = env
        .runtime
        .nodes(&pid, &ArtboardId(atom::ARTBOARD_BILLING.into()))
        .unwrap()
        .into_iter()
        .find(|n| n.instance.is_some() && n.id.0 != atom::BILLING_BUTTON)
        .expect("the duplicate exists");
    assert_eq!(
        copy.instance.as_ref().unwrap().component_id.0,
        button_component(),
        "the duplicate keeps the Button reference"
    );
    let rev = duplicated.artboards[&ArtboardId(atom::ARTBOARD_BILLING.into())];
    write(
        &env.tools,
        &mut mover,
        write_args(
            "op_relabel_copy",
            0,
            json!({ (atom::ARTBOARD_BILLING): rev }),
            json!([set_label(&copy.id.0, "Remove card")]),
            "Relabeling the copy",
        ),
    );
    let original = node(&env.runtime, atom::BILLING_BUTTON).unwrap();
    let copy = node(&env.runtime, &copy.id.0).unwrap();
    assert_eq!(label_of(&original).as_deref(), Some("Update card"));
    assert_eq!(label_of(&copy).as_deref(), Some("Remove card"));
}

#[test]
fn identity_is_required_and_stamped_everywhere() {
    let env = env();
    let tab = watch(&env.runtime, person("Kuru"), atom::ARTBOARD_SETTINGS);
    drain(&env.runtime, &tab);
    let mut agent = session("codex-mcp-client", "0.80.0");
    let rev = revision(&env.runtime, atom::ARTBOARD_SETTINGS);
    let args = write_args(
        "op_identity_write",
        0,
        json!({ (atom::ARTBOARD_SETTINGS): rev }),
        json!([set_label(atom::SETTINGS_BUTTON, "Save")]),
        "Relabeling save",
    );
    let refused = call_err(&env.tools, &mut agent, "write", args.clone());
    assert_eq!(refused.code, ErrorCode::AgentIdentityRequired);

    let actor = context(&env.tools, &mut agent, "gpt-6.3-astra", "low", None);
    let result = write(&env.tools, &mut agent, args);
    assert_eq!(result.actor_id, actor.id);
    let entry = env
        .runtime
        .history(&project())
        .unwrap()
        .into_iter()
        .find(|entry| entry.operation_id.0 == "op_identity_write")
        .expect("history entry");
    let info = entry.actor.agent.as_ref().expect("agent info in history");
    assert_eq!(info.model, "gpt-6.3-astra");
    assert_eq!(info.reasoning_effort, "low");

    let seen = drain(&env.runtime, &tab);
    let presence = seen
        .iter()
        .find_map(|m| match m {
            ServerMessage::PresenceUpserted(p)
                if p.state.actor.id == actor.id && p.state.activity == Activity::Writing =>
            {
                Some(p)
            }
            _ => None,
        })
        .expect("writing presence");
    let info = presence.state.actor.agent.as_ref().expect("agent info");
    assert_eq!(info.model, "gpt-6.3-astra");
    assert_eq!(info.reasoning_effort, "low");
    assert_eq!(presence.state.label.as_deref(), Some("Relabeling save"));
    assert!(matches!(presence.state.cursor, Some(CursorTarget::Node(_))));
    assert_presence_before_patch(&seen);
}

#[test]
fn two_clients_on_billing_are_told_apart() {
    let env = env();
    let tab = watch(&env.runtime, person("Kuru"), atom::ARTBOARD_BILLING);
    drain(&env.runtime, &tab);
    let mut codex = session("codex-mcp-client", "0.80.0");
    let codex_actor = context(&env.tools, &mut codex, "gpt-6.3-astra", "high", None);
    let mut claude = session("claude-code", "2.1.0");
    let claude_actor = context(&env.tools, &mut claude, "claude-opus", "medium", None);

    let tools = &env.tools;
    let mut results = Vec::new();
    for round in 0..3 {
        let rev = revision(&env.runtime, atom::ARTBOARD_BILLING);
        let (a, b) = std::thread::scope(|scope| {
            let a = scope.spawn(|| {
                tools
                    .call_tool(
                        "write",
                        write_args(
                            &format!("op_codex_billing_{round}"),
                            0,
                            json!({ (atom::ARTBOARD_BILLING): rev }),
                            json!([button_op(
                                &format!("n_codexbill{round:03}"),
                                atom::BILLING_MAIN,
                                atom::ARTBOARD_BILLING,
                                "Codex button"
                            )]),
                            "Codex adds a button",
                        ),
                        &mut codex,
                    )
                    .expect("known tool")
            });
            let b = scope.spawn(|| {
                tools
                    .call_tool(
                        "write",
                        write_args(
                            &format!("op_claude_billing_{round}"),
                            0,
                            json!({ (atom::ARTBOARD_BILLING): rev }),
                            json!([button_op(
                                &format!("n_claudebill{round:03}"),
                                atom::BILLING_MAIN,
                                atom::ARTBOARD_BILLING,
                                "Claude button"
                            )]),
                            "Claude adds a button",
                        ),
                        &mut claude,
                    )
                    .expect("known tool")
            });
            (a.join().unwrap(), b.join().unwrap())
        });
        results.push((round, "codex", a));
        results.push((round, "claude", b));
    }
    let committed = results
        .iter()
        .filter(|(_, _, r)| r.error().is_none())
        .count();
    println!(
        "{committed} of {} concurrent Billing writes committed",
        results.len()
    );
    assert!(committed >= 3, "at least one write per round commits");

    // A write that lost its race is refused with the current revision, and
    // the agent sends it again against that revision, as a real agent does.
    // Under load one agent can lose every race, so without this it might end
    // with nothing committed.
    for (round, who, result) in &results {
        let Some(error) = result.error() else {
            continue;
        };
        assert!(
            matches!(
                error.code,
                ErrorCode::StaleRevision | ErrorCode::StaleGeneration | ErrorCode::Conflict
            ),
            "a lost race is a stale write, not {:?}: {}",
            error.code,
            error.message
        );
        let (session, label) = match *who {
            "codex" => (&mut codex, "Codex button"),
            _ => (&mut claude, "Claude button"),
        };
        let rev = revision(&env.runtime, atom::ARTBOARD_BILLING);
        write(
            tools,
            session,
            write_args(
                &format!("op_{who}_billing_{round}_retry"),
                0,
                json!({ (atom::ARTBOARD_BILLING): rev }),
                json!([button_op(
                    &format!("n_{who}bill{round:03}"),
                    atom::BILLING_MAIN,
                    atom::ARTBOARD_BILLING,
                    label
                )]),
                "Adding a button again",
            ),
        );
    }

    let codex_info = codex_actor.agent.as_ref().unwrap();
    let claude_info = claude_actor.agent.as_ref().unwrap();
    assert_eq!(codex_info.client_kind, ClientKind::Codex);
    assert_eq!(claude_info.client_kind, ClientKind::ClaudeCode);
    assert_ne!(codex_actor.display_name, claude_actor.display_name);
    assert_ne!(codex_actor.color, claude_actor.color);
    assert_eq!(codex_actor.display_name.split(' ').count(), 2);
    assert_eq!(claude_actor.display_name.split(' ').count(), 2);
    assert_eq!(codex_info.model, "gpt-6.3-astra");
    assert_eq!(codex_info.reasoning_effort, "high");
    assert_eq!(claude_info.model, "claude-opus");
    assert_eq!(claude_info.reasoning_effort, "medium");

    let history = env.runtime.history(&project()).unwrap();
    for (actor, kind) in [
        (&codex_actor, ClientKind::Codex),
        (&claude_actor, ClientKind::ClaudeCode),
    ] {
        let entry = history
            .iter()
            .find(|entry| entry.actor.id == actor.id)
            .expect("each agent has history");
        assert_eq!(entry.actor.agent.as_ref().unwrap().client_kind, kind);
    }

    let seen = drain(&env.runtime, &tab);
    assert_presence_before_patch(&seen);
    for actor in [&codex_actor, &claude_actor] {
        let presence = seen
            .iter()
            .find_map(|m| match m {
                ServerMessage::PresenceUpserted(p) if p.state.actor.id == actor.id => Some(p),
                _ => None,
            })
            .expect("presence for each agent");
        assert_eq!(
            presence.state.actor.agent.as_ref().unwrap().client_kind,
            actor.agent.as_ref().unwrap().client_kind
        );
    }
}

#[test]
fn tsx_inserts_map_classes_to_properties() {
    let env = env();
    let mut agent = session("claude-code", "2.1.0");
    context(&env.tools, &mut agent, "claude-opus", "medium", None);
    let rev = revision(&env.runtime, atom::ARTBOARD_SETTINGS);
    let result = write(
        &env.tools,
        &mut agent,
        write_args(
            "op_tsx_insert",
            0,
            json!({ (atom::ARTBOARD_SETTINGS): rev }),
            json!([{
                "op": "insertTsx",
                "parent": { "artboardId": atom::ARTBOARD_SETTINGS, "nodeId": atom::SETTINGS_MAIN },
                "position": { "kind": "end" },
                "tsx": "<section data-name=\"Plan\" className=\"flex flex-col gap-4 p-6\"><h2>Pro plan</h2></section>"
            }]),
            "Adding a plan section",
        ),
    );
    let nodes = env
        .runtime
        .nodes(&project(), &ArtboardId(atom::ARTBOARD_SETTINGS.into()))
        .unwrap();
    let section = nodes
        .iter()
        .find(|n| n.name == "Plan")
        .expect("the section was inserted");
    assert!(
        section.props.contains_key(&PropKey::new("gap")),
        "classes became properties: {:?}",
        section.props
    );
    assert!(
        nodes
            .iter()
            .any(|n| n.parent_id.as_ref() == Some(&section.id))
    );
    println!("TSX insert committed at {:?}", result.artboards);

    let tsx = env
        .runtime
        .print_tsx(
            &project(),
            &env.runtime
                .artboard(&project(), &ArtboardId(atom::ARTBOARD_SETTINGS.into()))
                .unwrap(),
            &nodes,
            std::slice::from_ref(&section.id),
        )
        .unwrap();
    println!("printed: {tsx:?}");
}

#[test]
fn generation_is_zero_after_seeding() {
    let env = env();
    let generation: Generation = generation(&env.runtime);
    assert_eq!(generation, 0);
    let projects = env.runtime.list_projects().unwrap();
    assert_eq!(projects.len(), 1);
    assert_eq!(projects[0].project.name, "Atom");
    assert_eq!(projects[0].file_name, atom::FILE);
}

#[test]
fn agents_declaring_at_once_get_unique_names() {
    // Many agents declare at the same moment, the way agent-sim starts its
    // writers. A person tells them apart by name, so no two may share one.
    const AGENTS: usize = 48;
    let env = env();
    let clients = [
        "codex-mcp-client",
        "claude-code",
        "cursor-vscode",
        "gemini-cli-mcp-client",
    ];
    let start = std::sync::Barrier::new(AGENTS);
    let tools = &env.tools;
    let actors: Vec<_> = std::thread::scope(|scope| {
        let handles: Vec<_> = (0..AGENTS)
            .map(|index| {
                let start = &start;
                scope.spawn(move || {
                    let mut agent = session(clients[index % clients.len()], "1.0.0");
                    start.wait();
                    context(tools, &mut agent, "model", "low", None)
                })
            })
            .collect();
        handles.into_iter().map(|h| h.join().unwrap()).collect()
    });

    let mut names: Vec<&str> = actors.iter().map(|a| a.display_name.as_str()).collect();
    for name in &names {
        assert_eq!(name.split(' ').count(), 2, "two-word name: {name}");
    }
    names.sort_unstable();
    let before = names.len();
    names.dedup();
    assert_eq!(names.len(), before, "every agent has its own name");

    // The first twelve colors are all different too.
    let mut colors: Vec<&str> = actors.iter().map(|a| a.color.as_str()).collect();
    colors.sort_unstable();
    colors.dedup();
    assert_eq!(colors.len(), 12, "the twelve agent colors are all in use");
}
