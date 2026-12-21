//! Drafts back to TSX.

use crate::SLOT_ELEMENT;
use crate::catalog::Catalog;
use crate::draft::{InteractionDraft, NodeDraft};
use crate::text::{attribute_value, is_plain_text, number, string_literal, text_child};
use delight_protocol::{
    Action, DEFAULT_DURATION_MS, DEFAULT_SLOT, Easing, Edge, INTERACTION_ELEMENT, NodeKind,
    OverlayPosition, ScalarValue, Transition, Trigger,
};
use std::fmt::Write as _;

const INDENT: &str = "  ";

/// Prints drafts as TSX in the accepted subset, two spaces per level, with
/// `data-id` on every element and instance that has one. One root prints as
/// itself; none or several print inside a fragment, `<>…</>`.
///
/// Attributes come in a fixed order: `data-id`, `data-name`, variant axes
/// and component properties in the definition's order, `src`, `alt`,
/// `aria-label`, then `className`. A layer's interactions print as
/// `<Interaction>` elements: after the text of a text element, and before
/// the children of any other element. Parsing the result gives the same
/// drafts.
pub fn print(drafts: &[NodeDraft], catalog: &Catalog) -> String {
    let mut out = String::new();
    match drafts {
        [single] if !single.is_bare_text() => write_node(&mut out, single, 0, catalog),
        _ => {
            out.push_str("<>");
            write_children(&mut out, drafts, 1, catalog);
            out.push_str("\n</>");
        }
    }
    out
}

/// The element name a draft prints as.
fn element_name(draft: &NodeDraft) -> &str {
    match draft.kind {
        NodeKind::Instance => draft.component.as_deref().unwrap_or("Instance"),
        NodeKind::Image => "img",
        _ => draft.tag.as_deref().unwrap_or("div"),
    }
}

fn write_node(out: &mut String, draft: &NodeDraft, depth: usize, catalog: &Catalog) {
    let name = element_name(draft);
    out.push_str(&INDENT.repeat(depth));
    out.push('<');
    out.push_str(name);
    write_attributes(out, draft, catalog);

    if draft.kind == NodeKind::Text {
        out.push('>');
        let text = draft.text.as_deref().unwrap_or_default();
        if draft.interactions.is_empty() {
            out.push_str(&text_child(text));
        } else {
            // The text on its own line, then what the element does.
            out.push('\n');
            out.push_str(&INDENT.repeat(depth + 1));
            if is_plain_text(text) {
                out.push_str(text);
            } else {
                let _ = write!(out, "{{{}}}", string_literal(text));
            }
            write_interactions(out, &draft.interactions, depth + 1);
            out.push('\n');
            out.push_str(&INDENT.repeat(depth));
        }
        let _ = write!(out, "</{name}>");
        return;
    }
    if !draft.interactions.is_empty() {
        out.push('>');
        write_interactions(out, &draft.interactions, depth + 1);
        if draft.kind == NodeKind::Instance {
            write_slotted_children(out, &draft.children, depth + 1, catalog);
        } else {
            write_children(out, &draft.children, depth + 1, catalog);
        }
        out.push('\n');
        out.push_str(&INDENT.repeat(depth));
        let _ = write!(out, "</{name}>");
        return;
    }
    match draft.children.as_slice() {
        [] => out.push_str(" />"),
        // An instance holding only text in its default slot keeps the text on
        // the same line: `<CardTitle data-id="…">Current plan</CardTitle>`.
        [only]
            if draft.kind == NodeKind::Instance
                && only.is_bare_text()
                && only.slot.as_deref().is_none_or(|slot| slot == DEFAULT_SLOT) =>
        {
            out.push('>');
            out.push_str(&text_child(only.text.as_deref().unwrap_or_default()));
            let _ = write!(out, "</{name}>");
        }
        children => {
            out.push('>');
            if draft.kind == NodeKind::Instance {
                write_slotted_children(out, children, depth + 1, catalog);
            } else {
                write_children(out, children, depth + 1, catalog);
            }
            out.push('\n');
            out.push_str(&INDENT.repeat(depth));
            let _ = write!(out, "</{name}>");
        }
    }
}

/// Children of an instance: runs in the default slot print as they are,
/// runs in a named slot inside `<Slot name="…">`.
fn write_slotted_children(
    out: &mut String,
    children: &[NodeDraft],
    depth: usize,
    catalog: &Catalog,
) {
    let slot_of = |draft: &NodeDraft| {
        draft
            .slot
            .clone()
            .unwrap_or_else(|| DEFAULT_SLOT.to_owned())
    };
    let mut start = 0;
    while start < children.len() {
        let slot = slot_of(&children[start]);
        let end = children[start..]
            .iter()
            .position(|child| slot_of(child) != slot)
            .map_or(children.len(), |offset| start + offset);
        let run = &children[start..end];
        if slot == DEFAULT_SLOT {
            write_children(out, run, depth, catalog);
        } else {
            out.push('\n');
            out.push_str(&INDENT.repeat(depth));
            let _ = write!(out, "<{SLOT_ELEMENT} name={}>", attribute_value(&slot));
            write_children(out, run, depth + 1, catalog);
            out.push('\n');
            out.push_str(&INDENT.repeat(depth));
            let _ = write!(out, "</{SLOT_ELEMENT}>");
        }
        start = end;
    }
}

/// Children one per line, each after a line break.
fn write_children(out: &mut String, children: &[NodeDraft], depth: usize, catalog: &Catalog) {
    for (index, child) in children.iter().enumerate() {
        out.push('\n');
        if child.is_bare_text() {
            let text = child.text.as_deref().unwrap_or_default();
            // Text next to other text would merge with it when read back, so
            // it is written as a literal.
            let beside_text = (index > 0 && children[index - 1].is_bare_text())
                || children.get(index + 1).is_some_and(NodeDraft::is_bare_text);
            out.push_str(&INDENT.repeat(depth));
            if is_plain_text(text) && !beside_text {
                out.push_str(text);
            } else {
                let _ = write!(out, "{{{}}}", string_literal(text));
            }
        } else {
            write_node(out, child, depth, catalog);
        }
    }
}

fn write_attributes(out: &mut String, draft: &NodeDraft, catalog: &Catalog) {
    if let Some(id) = &draft.id {
        let _ = write!(out, " data-id=\"{id}\"");
    }
    if let Some(name) = &draft.name {
        let _ = write!(out, " data-name={}", attribute_value(name));
    }
    if let Some(instance) = &draft.instance {
        let component = draft
            .component
            .as_deref()
            .and_then(|name| catalog.get(name));
        let axis_order: Vec<&str> = component
            .map(|info| {
                info.variants
                    .iter()
                    .map(|(axis, _)| axis.as_str())
                    .collect()
            })
            .unwrap_or_default();
        for (axis, option) in in_order(&instance.variants, &axis_order) {
            let _ = write!(out, " {axis}={}", attribute_value(option));
        }
        let property_order: Vec<&str> = component
            .map(|info| info.properties.iter().map(|p| p.name.as_str()).collect())
            .unwrap_or_default();
        for (name, value) in in_order(&instance.props, &property_order) {
            match value {
                ScalarValue::Bool(true) => {
                    let _ = write!(out, " {name}");
                }
                ScalarValue::Bool(false) => {
                    let _ = write!(out, " {name}={{false}}");
                }
                ScalarValue::Number(value) => {
                    let _ = write!(out, " {name}={{{}}}", number(*value));
                }
                ScalarValue::String(value) => {
                    let _ = write!(out, " {name}={}", attribute_value(value));
                }
            }
        }
    }
    if let Some(asset) = &draft.asset_id {
        let _ = write!(out, " src=\"asset:{asset}\"");
    }
    for (key, value) in &draft.attributes {
        let _ = write!(out, " {}={}", attribute_name(key), attribute_value(value));
    }
    if let Some(classes) = draft
        .class_name
        .as_deref()
        .filter(|classes| !classes.is_empty())
    {
        let _ = write!(out, " className={}", attribute_value(classes));
    }
}

/// Map entries with the listed keys first, in that order, then the rest in
/// key order.
fn in_order<'m, V>(
    map: &'m std::collections::BTreeMap<String, V>,
    order: &[&str],
) -> Vec<(&'m String, &'m V)> {
    let mut entries: Vec<(&String, &V)> = order
        .iter()
        .filter_map(|key| map.get_key_value(*key))
        .collect();
    entries.extend(map.iter().filter(|(key, _)| !order.contains(&key.as_str())));
    entries
}

/// The JSX attribute for an element attribute's property key.
pub(crate) fn attribute_name(key: &str) -> &str {
    match key {
        "ariaLabel" => "aria-label",
        other => other,
    }
}

/// Interactions one per line, each after a line break.
fn write_interactions(out: &mut String, interactions: &[InteractionDraft], depth: usize) {
    for draft in interactions {
        out.push('\n');
        out.push_str(&INDENT.repeat(depth));
        out.push('<');
        out.push_str(INTERACTION_ELEMENT);
        write_interaction_attributes(out, draft);
        out.push_str(" />");
    }
}

/// An `<Interaction>`'s attributes in a fixed order: `on` and its detail,
/// the action and its details, the overlay settings, the transition, then
/// `intent`. Defaults are left out, so parsing gives the same interaction.
fn write_interaction_attributes(out: &mut String, draft: &InteractionDraft) {
    let interaction = &draft.interaction;
    let _ = write!(out, " on=\"{}\"", interaction.trigger.name());
    match &interaction.trigger {
        Trigger::KeyDown(key) => {
            let _ = write!(out, " shortcut={}", attribute_value(&key.shortcut));
        }
        Trigger::AfterDelay(delay) => {
            let _ = write!(out, " delay={{{}}}", delay.delay_ms);
        }
        _ => {}
    }
    let screen = |id: &delight_protocol::ArtboardId| {
        attribute_value(draft.screen_name.as_deref().unwrap_or(id.as_str()))
    };
    let kind = interaction.action.name();
    let mut transition: Option<&Transition> = None;
    match &interaction.action {
        Action::Navigate(action) => {
            let _ = write!(out, " {kind}={}", screen(&action.artboard_id));
            transition = action.transition.as_ref();
        }
        Action::SwapOverlay(action) => {
            let _ = write!(out, " {kind}={}", screen(&action.artboard_id));
            transition = action.transition.as_ref();
        }
        Action::OpenOverlay(action) => {
            let _ = write!(out, " {kind}={}", screen(&action.artboard_id));
            if action.position != OverlayPosition::default() {
                let _ = write!(out, " position=\"{}\"", action.position.as_str());
            }
            if let Some(backdrop) = action.backdrop {
                write_bool(out, "backdrop", backdrop);
            }
            if let Some(close) = action.close_on_outside_click {
                write_bool(out, "closeOnOutsideClick", close);
            }
            transition = action.transition.as_ref();
        }
        Action::Back(action) => {
            let _ = write!(out, " {kind}");
            transition = action.transition.as_ref();
        }
        Action::CloseOverlay(action) => {
            let _ = write!(out, " {kind}");
            transition = action.transition.as_ref();
        }
        Action::ScrollTo(target)
        | Action::Show(target)
        | Action::Hide(target)
        | Action::ToggleVisibility(target) => {
            let _ = write!(out, " {kind}=\"{}\"", target.node_id);
        }
        Action::OpenUrl(action) => {
            let _ = write!(out, " {kind}={}", attribute_value(&action.url));
        }
        Action::Set(action) => {
            let _ = write!(out, " {kind}={}", attribute_value(&action.name));
            match &action.value {
                ScalarValue::String(value) => {
                    let _ = write!(out, " value={}", attribute_value(value));
                }
                ScalarValue::Number(value) => {
                    let _ = write!(out, " value={{{}}}", number(*value));
                }
                ScalarValue::Bool(value) => {
                    let _ = write!(out, " value={{{value}}}");
                }
            }
            if let Some(target) = &action.node_id {
                let _ = write!(out, " target=\"{target}\"");
            }
        }
        Action::Toggle(action) => {
            let _ = write!(out, " {kind}={}", attribute_value(&action.name));
            if let Some(target) = &action.node_id {
                let _ = write!(out, " target=\"{target}\"");
            }
        }
    }
    if let Some(transition) = transition {
        let _ = write!(out, " transition=\"{}\"", transition.animation.as_str());
        if transition.animation.is_directional()
            && let Some(from) = transition.from
            && from != Edge::Right
        {
            let _ = write!(out, " from=\"{}\"", from.as_str());
        }
        if transition.duration_ms != DEFAULT_DURATION_MS {
            let _ = write!(out, " duration={{{}}}", transition.duration_ms);
        }
        if transition.easing != Easing::default() {
            let _ = write!(out, " easing=\"{}\"", transition.easing.as_str());
        }
    }
    if let Some(intent) = &interaction.intent {
        let _ = write!(out, " intent={}", attribute_value(intent));
    }
}

fn write_bool(out: &mut String, name: &str, value: bool) {
    if value {
        let _ = write!(out, " {name}");
    } else {
        let _ = write!(out, " {name}={{false}}");
    }
}
