//! Drafts back to TSX.

use crate::SLOT_ELEMENT;
use crate::catalog::Catalog;
use crate::draft::NodeDraft;
use crate::text::{attribute_value, is_plain_text, number, string_literal, text_child};
use delight_protocol::{DEFAULT_SLOT, NodeKind, ScalarValue};
use std::fmt::Write as _;

const INDENT: &str = "  ";

/// Prints drafts as TSX in the accepted subset, two spaces per level, with
/// `data-id` on every element and instance that has one. One root prints as
/// itself; none or several print inside a fragment, `<>…</>`.
///
/// Attributes come in a fixed order: `data-id`, `data-name`, variant axes
/// and component properties in the definition's order, `src`, `alt`,
/// `aria-label`, then `className`. Parsing the result gives the same drafts.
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
        out.push_str(&text_child(draft.text.as_deref().unwrap_or_default()));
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
