//! Parsing and printing agree: text, whitespace, props, slots and identity.

mod common;

use common::{asset_id, catalog, node, node_id, with_string};
use delight_protocol::{ComponentDefinition, ComponentPropType, NodeKind, ScalarValue};
use delight_tsx::{
    Catalog, ComponentInfo, ContentSource, NodeDraft, Tree, adopt_text_ids, default_name, parse,
    print,
};

/// Parses, prints and parses again, checking both parses agree and the
/// second print equals the first.
fn round_trip(source: &str) -> Vec<NodeDraft> {
    let catalog = catalog();
    let first = parse(source, &catalog).unwrap_or_else(|error| panic!("{source}: {error}"));
    let printed = print(&first, &catalog);
    let second = parse(&printed, &catalog).unwrap_or_else(|error| panic!("{printed}: {error}"));
    assert_eq!(first, second, "{printed}");
    assert_eq!(print(&second, &catalog), printed);
    first
}

#[test]
fn jsx_whitespace_rules_apply_to_text() {
    let drafts = round_trip("<p>\n  Ending in 4242,\n  expires 08/28\n</p>");
    assert_eq!(drafts[0].kind, NodeKind::Text);
    assert_eq!(drafts[0].tag.as_deref(), Some("p"));
    assert_eq!(
        drafts[0].text.as_deref(),
        Some("Ending in 4242, expires 08/28")
    );

    let drafts = round_trip("<p>Hello <strong>world</strong>!</p>");
    let p = &drafts[0];
    assert_eq!(p.kind, NodeKind::Frame);
    let texts: Vec<Option<&str>> = p
        .children
        .iter()
        .map(|child| child.text.as_deref())
        .collect();
    assert_eq!(texts, [Some("Hello "), Some("world"), Some("!")]);
    assert!(p.children[0].is_bare_text());
    assert!(!p.children[1].is_bare_text());
}

#[test]
fn special_characters_survive() {
    for text in [
        "a < b & c > d",
        "{braces}",
        "  padded  ",
        "two\nlines",
        "quote \" and backslash \\",
        "",
        "emoji 🎉 and accents é",
    ] {
        let source = format!("<p>{{{}}}</p>", serde_json::to_string(text).unwrap());
        let drafts = round_trip(&source);
        assert_eq!(drafts[0].kind, NodeKind::Text, "{source}");
        assert_eq!(drafts[0].text.as_deref(), Some(text), "{source}");
    }
    for value in ["Say \"hi\"", "a & b", "tab\there", "line\nbreak"] {
        let source = format!(
            "<Button label={{{}}} aria-label={{{}}} />",
            serde_json::to_string(value).unwrap(),
            serde_json::to_string(value).unwrap()
        );
        let drafts = round_trip(&source);
        let data = drafts[0].instance.as_ref().unwrap();
        assert_eq!(
            data.props.get("label"),
            Some(&ScalarValue::String(value.to_owned()))
        );
        assert_eq!(
            drafts[0].attributes.get("ariaLabel").map(String::as_str),
            Some(value)
        );
    }
}

#[test]
fn literal_props_of_every_type() {
    let drafts = round_trip(
        "<>\n  <Button label=\"Pay\" disabled type=\"submit\" size=\"sm\" />\n  <Button disabled={false} label={'Later'} />\n  <Stat value={-12.5} />\n  <Stat value={3} />\n</>",
    );
    assert_eq!(drafts.len(), 4);
    let props = |index: usize| drafts[index].instance.as_ref().unwrap().props.clone();
    assert_eq!(props(0).get("disabled"), Some(&ScalarValue::Bool(true)));
    assert_eq!(
        props(0).get("type"),
        Some(&ScalarValue::String("submit".to_owned()))
    );
    assert_eq!(props(1).get("disabled"), Some(&ScalarValue::Bool(false)));
    assert_eq!(
        props(1).get("label"),
        Some(&ScalarValue::String("Later".to_owned()))
    );
    assert_eq!(props(2).get("value"), Some(&ScalarValue::Number(-12.5)));
    assert_eq!(props(3).get("value"), Some(&ScalarValue::Number(3.0)));

    let printed = print(&drafts, &catalog());
    assert!(
        printed.contains("<Button size=\"sm\" label=\"Pay\" disabled type=\"submit\" />"),
        "{printed}"
    );
    assert!(printed.contains("<Stat value={-12.5} />"), "{printed}");
    assert!(printed.contains("<Stat value={3} />"), "{printed}");
}

#[test]
fn named_slots_and_images() {
    let drafts = round_trip(
        "<Button size=\"icon\" aria-label=\"Settings\">\n  <Slot name=\"icon\">\n    <img src=\"asset:ast_0193f2a4c1d27801\" alt=\"\" />\n  </Slot>\n</Button>",
    );
    let image = &drafts[0].children[0];
    assert_eq!(image.kind, NodeKind::Image);
    assert_eq!(image.slot.as_deref(), Some("icon"));
    assert_eq!(image.asset_id, Some(asset_id("ast_0193f2a4c1d27801")));
    assert_eq!(image.attributes.get("alt").map(String::as_str), Some(""));

    // Default-slot children around a named slot keep their slots.
    let drafts = round_trip(
        "<Button>\n  Save\n  <Slot name=\"icon\">\n    <span>+</span>\n  </Slot>\n</Button>",
    );
    let slots: Vec<Option<&str>> = drafts[0]
        .children
        .iter()
        .map(|child| child.slot.as_deref())
        .collect();
    assert_eq!(slots, [Some("children"), Some("icon")]);
}

#[test]
fn comments_and_fragments_leave_no_trace() {
    let drafts = round_trip(
        "<div className=\"flex\">\n  {/* the title */}\n  <>\n    <h2>Billing</h2>\n    <p>Plans</p>\n  </>\n</div>",
    );
    let tags: Vec<Option<&str>> = drafts[0]
        .children
        .iter()
        .map(|child| child.tag.as_deref())
        .collect();
    assert_eq!(tags, [Some("h2"), Some("p")]);
}

#[test]
fn text_identity_is_adopted_by_position_without_reuse() {
    let catalog = catalog();
    let source = "<CardTitle data-id=\"n_0193f2a4c1d27603\">Current plan</CardTitle>";
    let mut existing = parse(source, &catalog).unwrap();
    existing[0].children[0].id = Some(node_id("n_0193f2a4c1d27604"));

    let mut edited = parse(
        "<CardTitle data-id=\"n_0193f2a4c1d27603\">Your plan</CardTitle>",
        &catalog,
    )
    .unwrap();
    adopt_text_ids(&mut edited, &existing);
    assert_eq!(
        edited[0].children[0].id,
        Some(node_id("n_0193f2a4c1d27604"))
    );
    assert_eq!(edited[0].children[0].text.as_deref(), Some("Your plan"));

    // A parent without its ID is a new node: its text is new too.
    let mut fresh = parse("<CardTitle>Current plan</CardTitle>", &catalog).unwrap();
    adopt_text_ids(&mut fresh, &existing);
    assert_eq!(fresh[0].children[0].id, None);

    // A parent copied twice gives its text ID to the first copy only; the
    // duplicate data-id itself is refused by the parser.
    let mut twice = parse(
        "<>\n  <CardTitle data-id=\"n_0193f2a4c1d27603\">A</CardTitle>\n  <CardTitle>B</CardTitle>\n</>",
        &catalog,
    )
    .unwrap();
    adopt_text_ids(&mut twice, &existing);
    assert_eq!(twice[0].children[0].id, Some(node_id("n_0193f2a4c1d27604")));
    assert_eq!(twice[1].children[0].id, None);
}

#[test]
fn stored_groups_shapes_and_empty_text_print_and_parse_back() {
    let nodes = vec![
        node("n_0193f2a4c1d27701", None, "a0", NodeKind::Group, "Group"),
        with_string(
            node(
                "n_0193f2a4c1d27702",
                Some("n_0193f2a4c1d27701"),
                "a0",
                NodeKind::Shape,
                "Divider",
            ),
            "shapeType",
            "rectangle",
        ),
        with_string(
            node(
                "n_0193f2a4c1d27703",
                Some("n_0193f2a4c1d27701"),
                "a1",
                NodeKind::Text,
                "Text",
            ),
            "tag",
            "h3",
        ),
    ];
    let tree = Tree::new(&nodes);
    let catalog = catalog();
    let roots = tree.roots();
    let snapshot = tree.to_drafts(&roots, 3, &catalog, &ContentSource).unwrap();
    let printed = print(&snapshot.drafts, &catalog);
    assert_eq!(
        printed,
        "<div data-id=\"n_0193f2a4c1d27701\" data-name=\"Group\">\n  <div data-id=\"n_0193f2a4c1d27702\" data-name=\"Divider\" />\n  <h3 data-id=\"n_0193f2a4c1d27703\">{\"\"}</h3>\n</div>"
    );
    let parsed = parse(&printed, &catalog).unwrap();
    assert_eq!(parsed, snapshot.drafts);
}

#[test]
fn missing_nodes_and_components_are_reported() {
    let nodes = vec![node(
        "n_0193f2a4c1d27801",
        None,
        "a0",
        NodeKind::Frame,
        "Frame",
    )];
    let tree = Tree::new(&nodes);
    let error = tree
        .to_drafts(
            &[node_id("n_0193f2a4c1d27899")],
            3,
            &catalog(),
            &ContentSource,
        )
        .unwrap_err();
    assert_eq!(error.code, delight_protocol::ErrorCode::NotFound);
}

#[test]
fn the_catalog_reads_component_definitions() {
    let fixture: serde_json::Value = serde_json::from_str(include_str!(
        "../../protocol/fixtures/component-button.json"
    ))
    .unwrap();
    let definition: ComponentDefinition = serde_json::from_value(fixture["value"].clone()).unwrap();
    let catalog = Catalog::from_components([&definition]);
    let button = catalog.get("Button").expect("Button is in the catalog");
    assert_eq!(catalog.by_id(&definition.id), Some(button));
    assert_eq!(button.variant("size").map(<[String]>::len), Some(4));
    assert_eq!(
        button.property("type").map(|property| property.prop_type),
        Some(ComponentPropType::Enum)
    );
    assert!(button.has_slot("icon"));
    assert!(button.has_slot("children"));

    let drafts = parse(
        "<Button variant=\"outline\" size=\"sm\" label=\"Update\" type=\"button\" />",
        &catalog,
    )
    .unwrap();
    assert_eq!(
        drafts[0].instance.as_ref().unwrap().component_id,
        definition.id
    );

    // Renaming a component keeps one entry per ID.
    let catalog = catalog.with(ComponentInfo::new(definition.id.clone(), "Action"));
    assert_eq!(catalog.len(), 1);
    assert!(catalog.get("Button").is_none());
    assert_eq!(
        catalog.by_id(&definition.id).map(|info| info.name.as_str()),
        Some("Action")
    );
}

#[test]
fn default_names_follow_the_markup() {
    assert_eq!(
        default_name(NodeKind::Frame, Some("div"), None, None),
        "Frame"
    );
    assert_eq!(
        default_name(NodeKind::Frame, Some("section"), None, None),
        "Section"
    );
    assert_eq!(default_name(NodeKind::Frame, Some("h2"), None, None), "H2");
    assert_eq!(
        default_name(NodeKind::Instance, None, Some("Button"), None),
        "Button"
    );
    assert_eq!(
        default_name(NodeKind::Text, Some("p"), None, Some("\n  Hello\nworld")),
        "Text"
    );
    assert_eq!(
        default_name(NodeKind::Text, Some("p"), None, Some("Hello\nworld")),
        "Hello"
    );
    assert_eq!(
        default_name(NodeKind::Image, Some("img"), None, None),
        "Image"
    );
}

#[test]
fn interactions_print_and_parse_back_with_defaults_left_out() {
    use delight_protocol::{Action, Animation, Easing, Edge, OverlayPosition, Trigger};
    use delight_tsx::UNRESOLVED_SCREEN;

    let source = r#"<Button data-id="n_0193f2a4c1d27601" label="Pay">
  <Interaction on="click" navigate="ab_0193f2a4c1d27202" transition="push" />
  <Interaction on="whileHovering" set="variant" value="secondary" />
  <Interaction on="keyDown" shortcut="Escape" closeOverlay transition="dissolve" duration={200} />
  <Interaction on="afterDelay" delay={1500} openOverlay="Receipt" position="bottom" backdrop closeOnOutsideClick={false} transition="moveIn" from="bottom" easing="spring" />
  <Interaction on="click" openUrl="https://example.com/terms" intent="Read the terms" />
  <Interaction on="click" toggle="disabled" target="n_0193f2a4c1d27602" />
  <Interaction on="pointerEnter" show="n_0193f2a4c1d27602" />
  <Interaction on="click" back />
</Button>"#;
    let catalog = catalog();
    let drafts = round_trip(source);
    assert_eq!(print(&drafts, &catalog), source);
    let list = &drafts[0].interactions;
    assert_eq!(list.len(), 8);

    let Action::Navigate(go) = &list[0].interaction.action else {
        panic!("navigate first");
    };
    let transition = go.transition.as_ref().unwrap();
    assert_eq!(transition.animation, Animation::Push);
    assert_eq!(transition.from, Some(Edge::Right));
    assert_eq!(transition.duration_ms, 300);
    assert_eq!(transition.easing, Easing::EaseOut);
    assert_eq!(list[0].screen_name, None);

    let Action::OpenOverlay(overlay) = &list[3].interaction.action else {
        panic!("an overlay fourth");
    };
    assert_eq!(overlay.artboard_id.as_str(), UNRESOLVED_SCREEN);
    assert_eq!(list[3].screen_name.as_deref(), Some("Receipt"));
    assert_eq!(overlay.position, OverlayPosition::Bottom);
    assert_eq!(overlay.backdrop, Some(true));
    assert_eq!(overlay.close_on_outside_click, Some(false));
    assert!(matches!(
        list[3].interaction.trigger,
        Trigger::AfterDelay(ref delay) if delay.delay_ms == 1500
    ));
    assert_eq!(
        list[4].interaction.intent.as_deref(),
        Some("Read the terms")
    );

    // Text keeps its words on their own line, then what it does.
    let source = r#"<p data-id="n_0193f2a4c1d27603">
  Forgot your password?
  <Interaction on="click" navigate="Reset password" />
</p>"#;
    let drafts = round_trip(source);
    assert_eq!(print(&drafts, &catalog), source);
    assert_eq!(drafts[0].kind, NodeKind::Text);
    assert_eq!(drafts[0].text.as_deref(), Some("Forgot your password?"));
    assert_eq!(drafts[0].interactions.len(), 1);

    // An element with children lists its interactions first.
    let drafts = round_trip(
        "<div>\n  <h2>Plans</h2>\n  <Interaction on=\"click\" scrollTo=\"n_0193f2a4c1d27604\" />\n</div>",
    );
    assert_eq!(drafts[0].children.len(), 1);
    assert_eq!(drafts[0].interactions.len(), 1);
    assert!(print(&drafts, &catalog).starts_with("<div>\n  <Interaction"));
}

#[test]
fn stored_interactions_print_as_markup() {
    use delight_protocol::{Action, Interaction, Navigate, TargetNode, Trigger};

    let mut frame = node("n_0193f2a4c1d27711", None, "a0", NodeKind::Frame, "Card");
    frame.interactions = vec![Interaction {
        trigger: Trigger::Click,
        action: Action::Navigate(Navigate {
            artboard_id: delight_protocol::ArtboardId::parse("ab_0193f2a4c1d27202").unwrap(),
            transition: None,
        }),
        intent: Some("Open the plan".into()),
    }];
    let mut title = with_string(
        with_string(
            node(
                "n_0193f2a4c1d27712",
                Some("n_0193f2a4c1d27711"),
                "a0",
                NodeKind::Text,
                "Pro",
            ),
            "tag",
            "h3",
        ),
        "content",
        "Pro",
    );
    title.interactions = vec![Interaction {
        trigger: Trigger::WhileHovering,
        action: Action::Show(TargetNode {
            node_id: node_id("n_0193f2a4c1d27711"),
        }),
        intent: None,
    }];
    let nodes = vec![frame, title];
    let tree = Tree::new(&nodes);
    let catalog = catalog();
    let snapshot = tree
        .to_drafts(&tree.roots(), 3, &catalog, &ContentSource)
        .unwrap();
    let printed = print(&snapshot.drafts, &catalog);
    assert_eq!(
        printed,
        "<div data-id=\"n_0193f2a4c1d27711\" data-name=\"Card\">\n  <Interaction on=\"click\" navigate=\"ab_0193f2a4c1d27202\" intent=\"Open the plan\" />\n  <h3 data-id=\"n_0193f2a4c1d27712\">\n    Pro\n    <Interaction on=\"whileHovering\" show=\"n_0193f2a4c1d27711\" />\n  </h3>\n</div>"
    );
    let parsed = parse(&printed, &catalog).unwrap();
    assert_eq!(parsed, snapshot.drafts);
}
