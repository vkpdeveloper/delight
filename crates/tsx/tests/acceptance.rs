//! The acceptance tests from the W1-04 spec: the Billing snippet, the four
//! rejections and an identity-preserving round trip of a 3-level subtree.

mod common;

use common::{
    assert_golden_json, assert_golden_text, catalog, instance, node, node_id, with_slot,
    with_string,
};
use delight_protocol::{ErrorCode, Node, NodeKind, ScalarValue};
use delight_tsx::{RawClassNames, Tree, adopt_text_ids, parse, print, read};

fn golden_source(name: &str) -> String {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("golden")
        .join(name);
    std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("read {}: {error}", path.display()))
}

#[test]
fn billing_snippet_parses_into_the_expected_drafts() {
    let drafts = parse(&golden_source("billing.tsx"), &catalog()).expect("Billing parses");
    let value = serde_json::to_value(&drafts).expect("drafts serialize");
    assert_golden_json("billing.json", &value);

    let button = &drafts[0].children[1].children[1];
    assert_eq!(button.kind, NodeKind::Instance);
    assert_eq!(button.component.as_deref(), Some("Button"));
    let data = button.instance.as_ref().expect("Button is an instance");
    assert_eq!(
        data.variants.get("variant").map(String::as_str),
        Some("primary")
    );
    assert_eq!(data.variants.get("size").map(String::as_str), Some("lg"));
    assert_eq!(
        data.props.get("label"),
        Some(&ScalarValue::String("Upgrade plan".to_owned()))
    );
}

/// Asserts the markup is rejected with `code` at `line`:`column`, with a
/// snippet and a correction.
fn assert_rejected(source: &str, code: ErrorCode, line: u32, column: u32) -> String {
    let error = parse(source, &catalog()).expect_err("markup is rejected");
    assert_eq!(error.code, code, "{source}: {}", error.message);
    assert_eq!(
        (error.details.line, error.details.column),
        (Some(line), Some(column)),
        "{source}: {}",
        error.message
    );
    assert!(error.details.snippet.is_some(), "{source}: no snippet");
    assert!(
        error.details.next_action.is_some(),
        "{source}: no correction"
    );
    error.message
}

#[test]
fn rejects_a_script() {
    let message = assert_rejected(
        "<div>\n  <script>alert(1)</script>\n</div>",
        ErrorCode::InvalidTsx,
        2,
        3,
    );
    assert!(message.contains("Scripts"), "{message}");
    let error = parse("<div><script>alert(1)</script></div>", &catalog()).unwrap_err();
    assert_eq!(error.details.snippet.as_deref(), Some("<script>"));
}

#[test]
fn rejects_an_event_handler() {
    let message = assert_rejected(
        "<div className=\"flex\" onClick={() => alert(1)} />",
        ErrorCode::InvalidTsx,
        1,
        23,
    );
    assert!(message.contains("onClick"), "{message}");
    assert_rejected(
        "<Button label=\"Save\" onClick={save} />",
        ErrorCode::InvalidTsx,
        1,
        22,
    );
}

#[test]
fn rejects_a_dynamic_import() {
    let message = assert_rejected(
        "<div>{import(\"./evil\")}</div>",
        ErrorCode::InvalidTsx,
        1,
        7,
    );
    assert!(message.contains("import()"), "{message}");
    assert_rejected("import(\"./evil\")", ErrorCode::InvalidTsx, 1, 1);
    assert_rejected(
        "import { Button } from \"./ui\";\n<Button />",
        ErrorCode::InvalidTsx,
        1,
        1,
    );
}

#[test]
fn rejects_an_unknown_component() {
    let message = assert_rejected(
        "<Card>\n  <Foo />\n</Card>",
        ErrorCode::UnknownComponent,
        2,
        3,
    );
    assert!(message.contains("Foo"), "{message}");
    let error = parse("<Buton label=\"Save\" />", &catalog()).unwrap_err();
    assert_eq!(error.code, ErrorCode::UnknownComponent);
    assert!(
        error
            .details
            .next_action
            .as_deref()
            .is_some_and(|next| next.contains("`Button`")),
        "{:?}",
        error.details.next_action
    );
}

/// A stored Plan card four levels deep, with classes for some nodes.
fn plan_card() -> (Vec<Node>, RawClassNames) {
    use NodeKind::{Frame, Image, Instance, Text};
    let nodes = vec![
        instance(
            node("n_0193f2a4c1d27601", None, "a0", Instance, "Plan"),
            "Card",
            &[],
            &[],
        ),
        with_slot(
            instance(
                node(
                    "n_0193f2a4c1d27602",
                    Some("n_0193f2a4c1d27601"),
                    "a0",
                    Instance,
                    "CardHeader",
                ),
                "CardHeader",
                &[],
                &[],
            ),
            "children",
        ),
        with_slot(
            instance(
                node(
                    "n_0193f2a4c1d27603",
                    Some("n_0193f2a4c1d27602"),
                    "a0",
                    Instance,
                    "CardTitle",
                ),
                "CardTitle",
                &[],
                &[],
            ),
            "children",
        ),
        with_slot(
            with_string(
                node(
                    "n_0193f2a4c1d27604",
                    Some("n_0193f2a4c1d27603"),
                    "a0",
                    Text,
                    "Title",
                ),
                "content",
                "Current plan",
            ),
            "children",
        ),
        with_slot(
            node(
                "n_0193f2a4c1d27610",
                Some("n_0193f2a4c1d27601"),
                "a1",
                Frame,
                "Plan summary",
            ),
            "children",
        ),
        instance(
            node(
                "n_0193f2a4c1d27632",
                Some("n_0193f2a4c1d27610"),
                "a0",
                Instance,
                "Badge",
            ),
            "Badge",
            &[("variant", "secondary")],
            &[],
        ),
        with_string(
            node(
                "n_0193f2a4c1d27633",
                Some("n_0193f2a4c1d27632"),
                "a0",
                Text,
                "Pro",
            ),
            "content",
            "Pro",
        ),
        with_string(
            with_string(
                with_string(
                    node(
                        "n_0193f2a4c1d27635",
                        Some("n_0193f2a4c1d27610"),
                        "a1",
                        Text,
                        "Paid badge",
                    ),
                    "tag",
                    "span",
                ),
                "ariaLabel",
                "Paid",
            ),
            "content",
            "Paid",
        ),
        with_string(
            node(
                "n_0193f2a4c1d27650",
                Some("n_0193f2a4c1d27610"),
                "a2",
                Frame,
                "P",
            ),
            "tag",
            "p",
        ),
        with_string(
            node(
                "n_0193f2a4c1d27651",
                Some("n_0193f2a4c1d27650"),
                "a0",
                Text,
                "Renews on",
            ),
            "content",
            "Renews on ",
        ),
        with_string(
            with_string(
                node(
                    "n_0193f2a4c1d27652",
                    Some("n_0193f2a4c1d27650"),
                    "a1",
                    Text,
                    "Jan 1",
                ),
                "tag",
                "strong",
            ),
            "content",
            "Jan 1",
        ),
        node(
            "n_0193f2a4c1d27640",
            Some("n_0193f2a4c1d27610"),
            "a3",
            Frame,
            "Actions",
        ),
        instance(
            node(
                "n_0193f2a4c1d27620",
                Some("n_0193f2a4c1d27640"),
                "a0",
                Instance,
                "Upgrade button",
            ),
            "Button",
            &[("variant", "default"), ("size", "lg")],
            &[("label", ScalarValue::String("Upgrade plan".to_owned()))],
        ),
        with_slot(
            with_string(
                with_string(
                    node(
                        "n_0193f2a4c1d27621",
                        Some("n_0193f2a4c1d27620"),
                        "a0",
                        Image,
                        "Image",
                    ),
                    "assetId",
                    "ast_0193f2a4c1d27801",
                ),
                "alt",
                "",
            ),
            "icon",
        ),
    ];
    let classes = RawClassNames(
        [
            ("n_0193f2a4c1d27601", "w-full md:w-160"),
            ("n_0193f2a4c1d27610", "flex flex-col gap-6"),
            ("n_0193f2a4c1d27635", "rounded-full px-2"),
            ("n_0193f2a4c1d27620", "w-full md:w-auto"),
        ]
        .into_iter()
        .map(|(id, classes)| (node_id(id), classes.to_owned()))
        .collect(),
    );
    (nodes, classes)
}

#[test]
fn print_then_parse_of_a_three_level_subtree_preserves_identity() {
    let (nodes, classes) = plan_card();
    let tree = Tree::new(&nodes);
    let catalog = catalog();
    let root = node_id("n_0193f2a4c1d27601");

    let printed =
        read(&tree, std::slice::from_ref(&root), 3, &catalog, &classes).expect("the subtree reads");
    assert_golden_text("plan-card-depth-3.tsx", &printed.tsx);
    assert!(printed.truncated);
    assert_eq!(printed.cut, vec![node_id("n_0193f2a4c1d27620")]);

    let stored = tree
        .to_drafts(std::slice::from_ref(&root), 3, &catalog, &classes)
        .expect("the subtree has drafts");
    let mut parsed = parse(&printed.tsx, &catalog).expect("printed markup parses");
    adopt_text_ids(&mut parsed, &stored.drafts);
    assert_eq!(parsed, stored.drafts);

    // Every stored node in the printed levels keeps its ID.
    let mut ids: Vec<String> = parsed[0].ids().iter().map(ToString::to_string).collect();
    ids.sort();
    let mut expected: Vec<String> = nodes
        .iter()
        .filter(|node| node.id.as_str() != "n_0193f2a4c1d27621")
        .map(|node| node.id.to_string())
        .collect();
    expected.sort();
    assert_eq!(ids, expected);

    // Printing the parsed drafts gives the same markup.
    assert_eq!(print(&parsed, &catalog), printed.tsx);
}

#[test]
fn a_full_read_round_trips_named_slots_and_images() {
    let (nodes, classes) = plan_card();
    let tree = Tree::new(&nodes);
    let catalog = catalog();
    let root = node_id("n_0193f2a4c1d27601");

    let printed = read(&tree, std::slice::from_ref(&root), 10, &catalog, &classes)
        .expect("the subtree reads");
    assert!(!printed.truncated);
    assert_golden_text("plan-card-full.tsx", &printed.tsx);

    let stored = tree
        .to_drafts(std::slice::from_ref(&root), 10, &catalog, &classes)
        .expect("the subtree has drafts");
    let mut parsed = parse(&printed.tsx, &catalog).expect("printed markup parses");
    adopt_text_ids(&mut parsed, &stored.drafts);
    assert_eq!(parsed, stored.drafts);
}

#[test]
fn the_contract_read_example_prints_back_unchanged() {
    let fixture: serde_json::Value =
        serde_json::from_str(include_str!("../../protocol/fixtures/read-output-tsx.json"))
            .expect("fixture is JSON");
    let tsx = fixture["value"]["tsx"]
        .as_str()
        .expect("fixture has markup");
    let catalog = catalog();
    let drafts = parse(tsx, &catalog).expect("the contract's example parses");
    assert_eq!(print(&drafts, &catalog), tsx);
}
