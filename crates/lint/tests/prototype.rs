//! Prototype rules: links to screens and layers that are gone, and clicks a
//! keyboard can't reach.

mod common;

use common::{ARTBOARD, BUTTON, artboard, context, library_with, node};
use delight_lint::{PrototypeTargets, rule};
use delight_protocol::{ArtboardId, Issue, Node, NodeId, Severity};
use serde_json::{Value, json};
use std::collections::BTreeMap;

const CARD: &str = "cmp_card0001";
const SWITCH: &str = "cmp_switch01";

fn card() -> Value {
    json!({
        "id": CARD,
        "name": "Card",
        "description": "A card.",
        "source": { "registryItem": "@shadcn/card", "localRevision": 0 },
        "properties": [],
        "variants": [],
        "slots": [],
        "states": [],
        "baseClasses": "rounded-lg border",
        "tsx": "export function Card() { return null }\n",
        "overrideRules": { "allowed": [], "reserved": [] },
        "protected": false,
        "revision": 1
    })
}

fn switch() -> Value {
    json!({
        "id": SWITCH,
        "name": "Switch",
        "description": "A switch.",
        "source": { "registryItem": "@shadcn/switch", "localRevision": 0 },
        "properties": [
            { "name": "checked", "type": "boolean", "defaultValue": false },
            { "name": "label", "type": "string" }
        ],
        "variants": [
            {
                "name": "tone",
                "options": [
                    { "name": "plain", "classes": "" },
                    { "name": "accent", "classes": "data-checked:bg-primary" }
                ],
                "defaultOption": "plain"
            }
        ],
        "slots": [],
        "states": [],
        "baseClasses": "inline-flex",
        "tsx": "export function Switch() { return null }\n",
        "overrideRules": { "allowed": [], "reserved": [] },
        "protected": false,
        "revision": 1
    })
}

/// The project beyond one artboard: the screens and layers that exist.
#[derive(Default)]
struct Project {
    screens: Vec<String>,
    nodes: BTreeMap<String, Node>,
}

impl PrototypeTargets for Project {
    fn screen_exists(&self, id: &ArtboardId) -> bool {
        self.screens.iter().any(|screen| screen == id.as_str())
    }

    fn node(&self, id: &NodeId) -> Option<Node> {
        self.nodes.get(id.as_str()).cloned()
    }
}

fn with_interactions(id: &str, extra: Value, interactions: Value) -> Node {
    let mut value = extra;
    value["id"] = json!(id);
    value["interactions"] = interactions;
    node(value)
}

fn button(id: &str, interactions: Value) -> Node {
    with_interactions(
        id,
        json!({
            "kind": "instance",
            "name": "Pay now",
            "instance": { "componentId": BUTTON, "variants": {}, "props": {} }
        }),
        interactions,
    )
}

fn of_rule<'a>(issues: &'a [Issue], rule_id: &str) -> Vec<&'a Issue> {
    issues
        .iter()
        .filter(|issue| issue.rule == rule_id)
        .collect()
}

#[test]
fn links_to_missing_screens_are_broken_only_when_the_project_can_tell() {
    let library = library_with(false, Vec::new());
    let board = artboard(ARTBOARD, 7);
    let pay = button(
        "n_pay00001",
        json!([
            { "trigger": { "kind": "click" }, "action": { "kind": "navigate", "artboardId": "ab_receipt01" } },
            { "trigger": { "kind": "click" }, "action": { "kind": "openOverlay", "artboardId": "ab_gone00001", "position": "center" } }
        ]),
    );

    // Without project lookups nothing is guessed.
    let ctx = context(&library);
    let issues = ctx.lint_nodes(ctx.target(&board), std::slice::from_ref(&pay), None);
    assert!(
        of_rule(&issues, rule::PROTOTYPE_BROKEN_LINK).is_empty(),
        "{issues:#?}"
    );

    let ctx = context(&library).with_targets(Project {
        screens: vec![ARTBOARD.to_owned(), "ab_receipt01".to_owned()],
        nodes: BTreeMap::new(),
    });
    let issues = ctx.lint_nodes(ctx.target(&board), &[pay], None);
    let broken = of_rule(&issues, rule::PROTOTYPE_BROKEN_LINK);
    assert_eq!(broken.len(), 1, "{issues:#?}");
    let issue = broken[0];
    assert_eq!(issue.severity, Severity::Warning);
    assert_eq!(
        issue.node_id.as_ref().map(NodeId::as_str),
        Some("n_pay00001")
    );
    assert!(
        issue.message.contains("opens screen ab_gone00001"),
        "{}",
        issue.message
    );
    assert!(issue.message.contains("remove the interaction"));
}

#[test]
fn layer_targets_resolve_on_the_artboard_then_in_the_project() {
    let library = library_with(false, Vec::new());
    let board = artboard(ARTBOARD, 7);
    let details = node(json!({ "id": "n_details01", "name": "Details", "visible": false }));
    let toggle = with_interactions(
        "n_toggle01",
        json!({ "name": "More" }),
        json!([
            { "trigger": { "kind": "whileHovering" }, "action": { "kind": "show", "nodeId": "n_details01" } },
            { "trigger": { "kind": "pointerLeave" }, "action": { "kind": "hide", "nodeId": "n_elsewhere1" } },
            { "trigger": { "kind": "keyDown", "shortcut": "Escape" }, "action": { "kind": "scrollTo", "nodeId": "n_gone00001" } }
        ]),
    );
    let elsewhere = node(json!({ "id": "n_elsewhere1", "artboardId": "ab_other0001" }));
    let ctx = context(&library).with_targets(Project {
        screens: vec![ARTBOARD.to_owned()],
        nodes: BTreeMap::from([("n_elsewhere1".to_owned(), elsewhere)]),
    });
    let issues = ctx.lint_nodes(ctx.target(&board), &[details, toggle], None);
    let broken = of_rule(&issues, rule::PROTOTYPE_BROKEN_LINK);
    assert_eq!(broken.len(), 1, "{issues:#?}");
    assert!(broken[0].message.contains("scrolls to layer n_gone00001"));
    assert!(broken[0].message.contains("pressing Escape"));
}

#[test]
fn set_and_toggle_must_fit_the_instance() {
    let library = library_with(false, vec![switch()]);
    let board = artboard(ARTBOARD, 7);
    let accept = with_interactions(
        "n_accept01",
        json!({
            "kind": "instance",
            "name": "Accept",
            "instance": { "componentId": SWITCH, "variants": {}, "props": {} }
        }),
        json!([
            { "trigger": { "kind": "click" }, "action": { "kind": "toggle", "name": "checked" } },
            { "trigger": { "kind": "click" }, "action": { "kind": "toggle", "name": "tone" } },
            { "trigger": { "kind": "click" }, "action": { "kind": "set", "name": "tone", "value": "accent" } },
            { "trigger": { "kind": "click" }, "action": { "kind": "set", "name": "label", "value": "On" } },
            { "trigger": { "kind": "pointerEnter" }, "action": { "kind": "set", "name": "tone", "value": "loud" } },
            { "trigger": { "kind": "pointerLeave" }, "action": { "kind": "toggle", "name": "label" } },
            { "trigger": { "kind": "afterDelay", "delayMs": 500 }, "action": { "kind": "set", "name": "size", "value": "lg" } }
        ]),
    );
    let pay = button(
        "n_pay00001",
        json!([
            { "trigger": { "kind": "click" }, "action": { "kind": "toggle", "name": "variant" } },
            { "trigger": { "kind": "click" }, "action": { "kind": "set", "nodeId": "n_title0001", "name": "variant", "value": "secondary" } }
        ]),
    );
    let title = node(json!({ "id": "n_title0001", "kind": "text", "name": "Title" }));
    let ctx = context(&library).with_targets(Project {
        screens: vec![ARTBOARD.to_owned()],
        nodes: BTreeMap::new(),
    });
    let issues = ctx.lint_nodes(ctx.target(&board), &[accept, pay, title], None);
    let mut messages: Vec<&str> = of_rule(&issues, rule::PROTOTYPE_BROKEN_LINK)
        .into_iter()
        .map(|issue| issue.message.as_str())
        .collect();
    messages.sort_unstable();
    assert_eq!(messages.len(), 5, "{messages:#?}");
    assert!(
        messages
            .iter()
            .any(|m| m.contains("to “loud”, but Switch has no tone option"))
    );
    assert!(
        messages
            .iter()
            .any(|m| m.contains("Switch's label is not a true-or-false"))
    );
    assert!(
        messages
            .iter()
            .any(|m| m.contains("no variant or property called size"))
    );
    // Button's variant axis has three options, so toggling it has no
    // other one to switch to.
    assert!(
        messages
            .iter()
            .any(|m| m.contains("Button has 3 variant options"))
    );
    assert!(
        messages
            .iter()
            .any(|m| m.contains("“Title”, which is not a component instance"))
    );
}

#[test]
fn clicks_on_plain_elements_are_out_of_keyboard_reach() {
    let library = library_with(false, vec![card()]);
    let board = artboard(ARTBOARD, 7);
    let click = json!([{ "trigger": { "kind": "click" }, "action": { "kind": "back" } }]);
    let row = with_interactions("n_row00001", json!({ "name": "Row" }), click.clone());
    let pay = button("n_pay00001", click.clone());
    let plan = with_interactions(
        "n_plan0001",
        json!({
            "kind": "instance",
            "name": "Plan",
            "instance": { "componentId": CARD, "variants": {}, "props": {} }
        }),
        click,
    );
    let hover = with_interactions(
        "n_hover001",
        json!({ "name": "Hint" }),
        json!([{ "trigger": { "kind": "whileHovering" }, "action": { "kind": "show", "nodeId": "n_row00001" } }]),
    );
    let ctx = context(&library);
    let issues = ctx.lint_nodes(ctx.target(&board), &[row, pay, plan, hover], None);
    let access = of_rule(&issues, rule::PROTOTYPE_KEYBOARD_ACCESS);
    assert_eq!(access.len(), 2, "{issues:#?}");
    let row = access
        .iter()
        .find(|issue| issue.node_id.as_ref().map(NodeId::as_str) == Some("n_row00001"))
        .expect("row finding");
    assert_eq!(row.severity, Severity::Warning);
    assert!(row.message.contains("plain `div`"), "{}", row.message);
    let plan = access
        .iter()
        .find(|issue| issue.node_id.as_ref().map(NodeId::as_str) == Some("n_plan0001"))
        .expect("plan finding");
    assert_eq!(plan.severity, Severity::Suggestion);
}

#[test]
fn only_changed_nodes_are_checked() {
    let library = library_with(false, Vec::new());
    let board = artboard(ARTBOARD, 7);
    let row = with_interactions(
        "n_row00001",
        json!({ "name": "Row" }),
        json!([{ "trigger": { "kind": "click" }, "action": { "kind": "back" } }]),
    );
    let ctx = context(&library);
    let other = NodeId::parse("n_other0001").unwrap();
    let issues = ctx.lint_nodes(
        ctx.target(&board),
        &[row],
        Some(std::slice::from_ref(&other)),
    );
    assert!(issues.is_empty(), "{issues:#?}");
}
