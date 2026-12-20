//! Reading what lint needs from a project at one revision.

use delight_engine::DocumentRead;
use delight_lint::PrototypeTargets;
use delight_protocol::{Artboard, ArtboardId, Library, Node, NodeId};

/// The project's screens and layers as lint's prototype rules look them up,
/// so a link to a deleted screen or layer is reported.
#[derive(Clone, Copy)]
pub struct ViewTargets<'v> {
    pub view: &'v dyn DocumentRead,
}

impl PrototypeTargets for ViewTargets<'_> {
    fn screen_exists(&self, id: &ArtboardId) -> bool {
        self.view.artboard(id).is_some()
    }

    fn node(&self, id: &NodeId) -> Option<Node> {
        self.view.node(id)
    }
}

/// The project library as lint reads it, at the view's library revision.
pub fn library_of(view: &dyn DocumentRead) -> Library {
    let mut collections = view.collections();
    collections.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));
    let mut variables = view.variables();
    variables.sort_by(|a, b| a.id.cmp(&b.id));
    let mut components = view.components();
    components.sort_by(|a, b| a.id.cmp(&b.id));
    let mut assets = view.assets();
    assets.sort_by(|a, b| a.id.cmp(&b.id));
    Library {
        revision: view.project().library_revision,
        collections,
        variables,
        components,
        assets,
    }
}

/// Every node on an artboard, parents before children, siblings in order.
pub fn artboard_nodes(view: &dyn DocumentRead, artboard_id: &ArtboardId) -> Vec<Node> {
    let mut out = Vec::new();
    let mut stack: Vec<Node> = delight_engine::sorted_children(view, artboard_id, None);
    stack.reverse();
    while let Some(node) = stack.pop() {
        let mut children = delight_engine::sorted_children(view, artboard_id, Some(&node.id));
        children.reverse();
        out.push(node);
        stack.extend(children);
    }
    out
}

/// Every artboard in the project, in page then artboard order.
pub fn all_artboards(view: &dyn DocumentRead) -> Vec<Artboard> {
    let mut pages = view.pages();
    pages.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));
    let mut out = Vec::new();
    for page in pages {
        let mut artboards = view.artboards_on_page(&page.id);
        artboards.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));
        out.extend(artboards);
    }
    out
}

/// Who last changed a node, else who last changed its artboard.
pub fn author_of(
    view: &dyn DocumentRead,
    artboard: &Artboard,
    node_id: Option<&NodeId>,
) -> Option<delight_protocol::ActorId> {
    node_id
        .and_then(|id| view.node(id))
        .and_then(|node| node.last_edited_by)
        .or_else(|| artboard.last_edited_by.clone())
}
