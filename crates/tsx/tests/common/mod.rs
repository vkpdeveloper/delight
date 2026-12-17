//! Shared helpers for the delight-tsx tests: a component catalog, stored
//! nodes and golden files.

#![allow(dead_code)]

use delight_protocol::{
    AssetId, ComponentId, ComponentPropType, InstanceData, Node, NodeId, NodeKind, PropKey,
    PropValue, ScalarValue, StringValue,
};
use delight_tsx::{Catalog, ComponentInfo};
use std::collections::BTreeMap;
use std::path::PathBuf;

pub const ARTBOARD: &str = "ab_0193f2a4c1d27201";

pub fn component_id(name: &str) -> ComponentId {
    let body = format!("{:0>12}", name.to_lowercase());
    ComponentId::parse(&format!("cmp_{body}")).expect("test component ID")
}

pub fn node_id(value: &str) -> NodeId {
    NodeId::parse(value).expect("test node ID")
}

pub fn asset_id(value: &str) -> AssetId {
    AssetId::parse(value).expect("test asset ID")
}

/// The components the spec's examples use.
pub fn catalog() -> Catalog {
    let info = |name: &str| ComponentInfo::new(component_id(name), name);
    Catalog::new()
        .with(info("Card"))
        .with(info("CardHeader"))
        .with(info("CardTitle"))
        .with(info("CardDescription"))
        .with(info("CardContent"))
        .with(info("CardFooter"))
        .with(info("Badge").with_variant(
            "variant",
            &["default", "secondary", "outline", "destructive"],
        ))
        .with(
            info("Button")
                .with_variant(
                    "variant",
                    &[
                        "default",
                        "primary",
                        "secondary",
                        "outline",
                        "ghost",
                        "destructive",
                    ],
                )
                .with_variant("size", &["sm", "default", "lg", "icon"])
                .with_property("label", ComponentPropType::String, &[])
                .with_property("disabled", ComponentPropType::Boolean, &[])
                .with_property(
                    "type",
                    ComponentPropType::Enum,
                    &["button", "submit", "reset"],
                )
                .with_slot("icon"),
        )
        .with(info("Stat").with_property("value", ComponentPropType::Number, &[]))
}

/// A stored node, as the store would hand it over.
pub fn node(id: &str, parent: Option<&str>, order: &str, kind: NodeKind, name: &str) -> Node {
    let value = serde_json::json!({
        "id": id,
        "artboardId": ARTBOARD,
        "order": order,
        "kind": kind,
        "name": name,
    });
    let mut node: Node = serde_json::from_value(value).expect("test node");
    node.parent_id = parent.map(node_id);
    node
}

pub fn with_string(mut node: Node, key: &str, value: &str) -> Node {
    node.props.insert(
        PropKey::new(key),
        PropValue::String(StringValue {
            value: value.to_owned(),
        }),
    );
    node
}

pub fn with_slot(mut node: Node, slot: &str) -> Node {
    node.slot = Some(slot.to_owned());
    node
}

pub fn instance(
    mut node: Node,
    component: &str,
    variants: &[(&str, &str)],
    props: &[(&str, ScalarValue)],
) -> Node {
    node.instance = Some(InstanceData {
        component_id: component_id(component),
        variants: variants
            .iter()
            .map(|(axis, option)| ((*axis).to_owned(), (*option).to_owned()))
            .collect(),
        props: props
            .iter()
            .map(|(name, value)| ((*name).to_owned(), value.clone()))
            .collect::<BTreeMap<_, _>>(),
    });
    node
}

fn golden_path(name: &str) -> PathBuf {
    PathBuf::from(env!("CARGO_MANIFEST_DIR"))
        .join("tests")
        .join("golden")
        .join(name)
}

fn update_golden() -> bool {
    std::env::var_os("UPDATE_GOLDEN").is_some()
}

/// Compares text with a golden file. Set `UPDATE_GOLDEN=1` to rewrite it.
pub fn assert_golden_text(name: &str, actual: &str) {
    let path = golden_path(name);
    if update_golden() {
        std::fs::write(&path, format!("{}\n", actual.trim_end())).expect("write golden file");
        return;
    }
    let expected = std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("read {}: {error}", path.display()));
    assert_eq!(
        actual.trim_end(),
        expected.trim_end(),
        "{name} differs; rerun with UPDATE_GOLDEN=1 if the change is intended"
    );
}

/// Compares a value with a golden JSON file. Set `UPDATE_GOLDEN=1` to
/// rewrite it.
pub fn assert_golden_json(name: &str, actual: &serde_json::Value) {
    let path = golden_path(name);
    if update_golden() {
        let text = serde_json::to_string_pretty(actual).expect("golden JSON");
        std::fs::write(&path, format!("{text}\n")).expect("write golden file");
        return;
    }
    let text = std::fs::read_to_string(&path)
        .unwrap_or_else(|error| panic!("read {}: {error}", path.display()));
    let expected: serde_json::Value = serde_json::from_str(&text).expect("golden file is JSON");
    assert_eq!(
        actual,
        &expected,
        "{name} differs; rerun with UPDATE_GOLDEN=1 if the change is intended.\nactual:\n{}",
        serde_json::to_string_pretty(actual).unwrap_or_default()
    );
}
