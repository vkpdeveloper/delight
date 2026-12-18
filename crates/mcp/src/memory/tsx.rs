//! A small TSX printer for the stand-in, so `read` and `export` have
//! something to show before the engine's printer (W1-03) is wired in.
//!
//! It prints the structure only: the element for each node, `data-id` and
//! `data-name`, instance variants and properties, and text content. Styles
//! are left out; the real printer emits the Tailwind classes.

use delight_protocol::{Library, Node, NodeId, NodeKind, PropKey, PropValue, ScalarValue};
use std::collections::BTreeMap;
use std::fmt::Write as _;

fn string_prop<'a>(node: &'a Node, key: &str) -> Option<&'a str> {
    match node.props.get(&PropKey::new(key)) {
        Some(PropValue::String(value)) => Some(value.value.as_str()),
        _ => None,
    }
}

fn quote(text: &str) -> String {
    serde_json::to_string(text).unwrap_or_else(|_| "\"\"".into())
}

fn element(node: &Node, library: &Library) -> String {
    match node.kind {
        NodeKind::Instance => node
            .instance
            .as_ref()
            .and_then(|instance| {
                library
                    .components
                    .iter()
                    .find(|component| component.id == instance.component_id)
            })
            .map(|component| {
                component
                    .name
                    .replace(|c: char| !c.is_ascii_alphanumeric(), "")
            })
            .filter(|name| !name.is_empty())
            .unwrap_or_else(|| "div".into()),
        NodeKind::Text => string_prop(node, "tag").unwrap_or("p").to_owned(),
        NodeKind::Image => "img".into(),
        _ => string_prop(node, "tag").unwrap_or("div").to_owned(),
    }
}

fn attributes(node: &Node) -> String {
    let mut out = format!(" data-id={}", quote(node.id.as_str()));
    if !node.name.is_empty() {
        let _ = write!(out, " data-name={}", quote(&node.name));
    }
    if let Some(instance) = &node.instance {
        for (axis, option) in &instance.variants {
            let _ = write!(out, " {axis}={}", quote(option));
        }
        for (name, value) in &instance.props {
            let _ = match value {
                ScalarValue::String(text) => write!(out, " {name}={}", quote(text)),
                ScalarValue::Number(number) => write!(out, " {name}={{{number}}}"),
                ScalarValue::Bool(true) => write!(out, " {name}"),
                ScalarValue::Bool(false) => write!(out, " {name}={{false}}"),
            };
        }
    }
    if node.kind == NodeKind::Image {
        if let Some(asset) = string_prop(node, "assetId") {
            let _ = write!(out, " src={}", quote(&format!("asset:{asset}")));
        }
        let _ = write!(
            out,
            " alt={}",
            quote(string_prop(node, "alt").unwrap_or(""))
        );
    }
    if !node.visible {
        out.push_str(" hidden");
    }
    out
}

/// Prints the subtrees under `roots`, using only the nodes in `nodes`.
pub fn print(nodes: &[Node], roots: &[NodeId], library: &Library) -> String {
    let mut children: BTreeMap<&NodeId, Vec<&Node>> = BTreeMap::new();
    let by_id: BTreeMap<&NodeId, &Node> = nodes.iter().map(|node| (&node.id, node)).collect();
    for node in nodes {
        if let Some(parent) = &node.parent_id {
            children.entry(parent).or_default().push(node);
        }
    }
    for list in children.values_mut() {
        list.sort_by(|a, b| a.order.cmp(&b.order));
    }
    let mut out = String::new();
    for root in roots {
        if let Some(node) = by_id.get(root) {
            print_node(node, &children, library, 0, &mut out);
        }
    }
    out
}

fn print_node(
    node: &Node,
    children: &BTreeMap<&NodeId, Vec<&Node>>,
    library: &Library,
    depth: usize,
    out: &mut String,
) {
    let indent = "  ".repeat(depth);
    let tag = element(node, library);
    let attrs = attributes(node);
    let text = string_prop(node, "content").filter(|text| !text.is_empty());
    let kids = children
        .get(&node.id)
        .map(Vec::as_slice)
        .unwrap_or_default();
    match (text, kids.is_empty()) {
        (None, true) => {
            let _ = writeln!(out, "{indent}<{tag}{attrs} />");
        }
        (Some(text), true) => {
            let _ = writeln!(out, "{indent}<{tag}{attrs}>{}</{tag}>", escape_text(text));
        }
        (text, false) => {
            let _ = writeln!(out, "{indent}<{tag}{attrs}>");
            if let Some(text) = text {
                let _ = writeln!(out, "{indent}  {}", escape_text(text));
            }
            for child in kids {
                print_node(child, children, library, depth + 1, out);
            }
            let _ = writeln!(out, "{indent}</{tag}>");
        }
    }
}

fn escape_text(text: &str) -> String {
    text.replace('{', "{'{'}")
        .replace('}', "{'}'}")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

#[cfg(test)]
mod tests {
    use super::super::seed;
    use super::*;

    #[test]
    fn prints_profile_with_ids_and_instances() {
        let state = seed::atom();
        let artboard = delight_protocol::ArtboardId(seed::ARTBOARD_PROFILE.into());
        let nodes: Vec<Node> = state
            .nodes
            .iter()
            .filter(|node| node.artboard_id == artboard)
            .cloned()
            .collect();
        let tsx = print(&nodes, &[NodeId(seed::NODE_ROOT.into())], &state.library);
        assert!(tsx.contains(&format!("data-id=\"{}\"", seed::NODE_UPGRADE)));
        assert!(tsx.contains("<Button"));
        assert!(tsx.contains("label=\"Upgrade plan\""));
    }
}
