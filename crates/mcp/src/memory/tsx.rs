//! A small TSX printer for the stand-in, so `read` and `export` have
//! something to show before the engine's printer (W1-03) is wired in.
//!
//! It prints the structure only: the element for each node, `data-id` and
//! `data-name`, instance variants and properties, text content and
//! prototype interactions. Styles are left out; the real printer emits the
//! Tailwind classes.

use delight_protocol::{
    Action, DEFAULT_DURATION_MS, Easing, Edge, Interaction, Library, Node, NodeId, NodeKind,
    PropKey, PropValue, ScalarValue, Transition, Trigger,
};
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

fn scalar(value: &ScalarValue) -> String {
    match value {
        ScalarValue::String(text) => quote(text),
        ScalarValue::Number(number) => format!("{{{number}}}"),
        ScalarValue::Bool(flag) => format!("{{{flag}}}"),
    }
}

fn transition_attributes(transition: Option<&Transition>, out: &mut String) {
    let Some(transition) = transition else {
        return;
    };
    let transition = transition.normalized();
    let _ = write!(out, " transition={}", quote(transition.animation.as_str()));
    if let Some(from) = transition.from
        && from != Edge::Right
    {
        let _ = write!(out, " from={}", quote(from.as_str()));
    }
    if transition.duration_ms != DEFAULT_DURATION_MS {
        let _ = write!(out, " duration={{{}}}", transition.duration_ms);
    }
    if transition.easing != Easing::default() {
        let _ = write!(out, " easing={}", quote(transition.easing.as_str()));
    }
}

/// One interaction as Delight's `<Interaction>` element.
pub fn interaction_markup(interaction: &Interaction) -> String {
    let mut out = format!("<Interaction on={}", quote(interaction.trigger.name()));
    match &interaction.trigger {
        Trigger::KeyDown(key) => {
            let _ = write!(out, " shortcut={}", quote(&key.shortcut));
        }
        Trigger::AfterDelay(delay) => {
            let _ = write!(out, " delay={{{}}}", delay.delay_ms);
        }
        _ => {}
    }
    match &interaction.action {
        Action::Navigate(action) => {
            let _ = write!(out, " navigate={}", quote(action.artboard_id.as_str()));
            transition_attributes(action.transition.as_ref(), &mut out);
        }
        Action::Back(action) => {
            out.push_str(" back");
            transition_attributes(action.transition.as_ref(), &mut out);
        }
        Action::OpenOverlay(action) => {
            let _ = write!(out, " openOverlay={}", quote(action.artboard_id.as_str()));
            let _ = write!(out, " position={}", quote(action.position.as_str()));
            if let Some(backdrop) = action.backdrop {
                let _ = write!(out, " backdrop={{{backdrop}}}");
            }
            if let Some(close) = action.close_on_outside_click {
                let _ = write!(out, " closeOnOutsideClick={{{close}}}");
            }
            transition_attributes(action.transition.as_ref(), &mut out);
        }
        Action::SwapOverlay(action) => {
            let _ = write!(out, " swapOverlay={}", quote(action.artboard_id.as_str()));
            transition_attributes(action.transition.as_ref(), &mut out);
        }
        Action::CloseOverlay(action) => {
            out.push_str(" closeOverlay");
            transition_attributes(action.transition.as_ref(), &mut out);
        }
        Action::ScrollTo(target) => {
            let _ = write!(out, " scrollTo={}", quote(target.node_id.as_str()));
        }
        Action::OpenUrl(action) => {
            let _ = write!(out, " openUrl={}", quote(&action.url));
        }
        Action::Set(action) => {
            let _ = write!(
                out,
                " set={} value={}",
                quote(&action.name),
                scalar(&action.value)
            );
            if let Some(target) = &action.node_id {
                let _ = write!(out, " target={}", quote(target.as_str()));
            }
        }
        Action::Toggle(action) => {
            let _ = write!(out, " toggle={}", quote(&action.name));
            if let Some(target) = &action.node_id {
                let _ = write!(out, " target={}", quote(target.as_str()));
            }
        }
        Action::Show(target) => {
            let _ = write!(out, " show={}", quote(target.node_id.as_str()));
        }
        Action::Hide(target) => {
            let _ = write!(out, " hide={}", quote(target.node_id.as_str()));
        }
        Action::ToggleVisibility(target) => {
            let _ = write!(out, " toggleVisibility={}", quote(target.node_id.as_str()));
        }
    }
    if let Some(intent) = &interaction.intent {
        let _ = write!(out, " intent={}", quote(intent));
    }
    out.push_str(" />");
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
    if !node.interactions.is_empty() {
        let _ = writeln!(out, "{indent}<{tag}{attrs}>");
        if let Some(text) = text {
            let _ = writeln!(out, "{indent}  {}", escape_text(text));
        }
        for interaction in &node.interactions {
            let _ = writeln!(out, "{indent}  {}", interaction_markup(interaction));
        }
        for child in kids {
            print_node(child, children, library, depth + 1, out);
        }
        let _ = writeln!(out, "{indent}</{tag}>");
        return;
    }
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
