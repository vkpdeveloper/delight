//! The TSX boundary: compiling markup into node drafts and printing nodes
//! back as markup.
//!
//! Parsing the TSX subset belongs to `delight-tsx` (W1-04) and mapping
//! classes to properties to `delight-tailwind` (W1-05). The engine only
//! needs the result, so it takes a [`Tsx`] implementation. W2-01 wires the
//! real one in; until then [`NoTsx`] refuses TSX ops and prints a plain
//! outline.

use crate::read::{DocumentRead, sorted_children};
use delight_protocol::{
    ErrorCode, InstanceData, Interaction, NodeId, NodeKind, PropKey, PropValue, ProtocolError,
};
use std::collections::BTreeMap;
use std::fmt::Write as _;

/// Longest markup snippet put in an error.
const MAX_SNIPPET_BYTES: usize = 4096;

/// One element of compiled TSX, with its classes already mapped to
/// properties. `id` is the element's `data-id`, when it has one.
#[derive(Clone, Debug, PartialEq)]
pub struct TsxDraft {
    pub id: Option<NodeId>,
    pub kind: NodeKind,
    /// The `data-name`, or a name derived from the element.
    pub name: String,
    pub props: BTreeMap<PropKey, PropValue>,
    pub instance: Option<InstanceData>,
    /// The slot this element fills when its parent is an instance.
    pub slot: Option<String>,
    pub children: Vec<TsxDraft>,
    /// The element's `<Interaction>`s, in order.
    pub interactions: Vec<TsxInteraction>,
}

/// One `<Interaction>` from markup.
#[derive(Clone, Debug, PartialEq)]
pub struct TsxInteraction {
    pub interaction: Interaction,
    /// The screen's name when the markup named it instead of giving its ID.
    /// The interaction's screen is a placeholder until the engine resolves
    /// the name, preferring an artboard on the page being written.
    pub screen_name: Option<String>,
    /// 1-based line and column of the `<Interaction>`, or 0 when unknown.
    pub line: u32,
    pub column: u32,
}

/// Compiles and prints the TSX subset.
pub trait Tsx: Send + Sync {
    /// Compiles markup into top-level drafts. Errors carry `line`, `column`
    /// and `snippet` (`invalid_tsx`, `unknown_component`, `unknown_class`).
    /// `view` gives the component catalog and the project theme.
    fn compile(
        &self,
        source: &str,
        view: &dyn DocumentRead,
    ) -> Result<Vec<TsxDraft>, ProtocolError>;

    /// Prints a node and its descendants to `depth` levels, with `data-id`
    /// on every element. Used for the current markup in `stale_revision`
    /// errors.
    fn print(&self, view: &dyn DocumentRead, root: &NodeId, depth: u32) -> String {
        outline_markup(view, root, depth)
    }
}

/// The stand-in used until TSX support is wired in: TSX ops are refused,
/// and printing uses [`outline_markup`].
#[derive(Clone, Copy, Debug, Default)]
pub struct NoTsx;

impl Tsx for NoTsx {
    fn compile(
        &self,
        _source: &str,
        _view: &dyn DocumentRead,
    ) -> Result<Vec<TsxDraft>, ProtocolError> {
        Err(ProtocolError::new(
            ErrorCode::InvalidTsx,
            "This runtime cannot read TSX yet, so insertTsx and replaceTsx are not available.",
        )
        .with_next_action("Send the same layers with insertNodes and patchNode."))
    }
}

/// A simple markup outline of a node: the element (component name or tag),
/// `data-id`, `data-name` and text, nested to `depth` levels, cut to 4 KiB.
pub fn outline_markup(view: &dyn DocumentRead, root: &NodeId, depth: u32) -> String {
    let mut out = String::new();
    if let Some(node) = view.node(root) {
        write_node(view, &node, depth, 0, &mut out);
    }
    while out.ends_with('\n') {
        out.pop();
    }
    if out.len() > MAX_SNIPPET_BYTES {
        let mut cut = MAX_SNIPPET_BYTES;
        while !out.is_char_boundary(cut) {
            cut -= 1;
        }
        out.truncate(cut);
        out.push('…');
    }
    out
}

fn element_name(view: &dyn DocumentRead, node: &delight_protocol::Node) -> String {
    if node.kind == NodeKind::Instance {
        return node
            .instance
            .as_ref()
            .and_then(|instance| view.component(&instance.component_id))
            .map_or_else(|| "Instance".to_owned(), |component| component.name);
    }
    match node.props.get(&PropKey::new("tag")) {
        Some(PropValue::String(tag)) => tag.value.clone(),
        _ => match node.kind {
            NodeKind::Text => "p".to_owned(),
            NodeKind::Image => "img".to_owned(),
            _ => "div".to_owned(),
        },
    }
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

fn write_node(
    view: &dyn DocumentRead,
    node: &delight_protocol::Node,
    depth: u32,
    indent: usize,
    out: &mut String,
) {
    if out.len() > MAX_SNIPPET_BYTES {
        return;
    }
    let name = element_name(view, node);
    let pad = "  ".repeat(indent);
    let _ = write!(
        out,
        "{pad}<{name} data-id=\"{}\" data-name=\"{}\"",
        node.id,
        escape(&node.name)
    );
    let children = sorted_children(view, &node.artboard_id, Some(&node.id));
    let text = match node.props.get(&PropKey::new("content")) {
        Some(PropValue::String(content)) => Some(escape(&content.value)),
        _ => None,
    };
    if children.is_empty() {
        match text {
            Some(text) => {
                let _ = writeln!(out, ">{text}</{name}>");
            }
            None => out.push_str(" />\n"),
        }
        return;
    }
    out.push_str(">\n");
    if let Some(text) = text {
        let _ = writeln!(out, "{pad}  {text}");
    }
    if depth == 0 {
        let _ = writeln!(out, "{pad}  …");
    } else {
        for child in &children {
            write_node(view, child, depth - 1, indent + 1, out);
        }
    }
    let _ = writeln!(out, "{pad}</{name}>");
}
