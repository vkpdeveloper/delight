//! Stored nodes to drafts, for printing.

use crate::catalog::Catalog;
use crate::draft::{InteractionDraft, NodeDraft, default_name};
use delight_protocol::{
    AssetId, DEFAULT_SLOT, ErrorCode, Node, NodeId, NodeKind, PropKey, PropValue, ProtocolError,
};
use std::collections::{BTreeMap, HashMap};

/// What printing needs beyond the stored node: its class string and its
/// text. The runtime implements this with the Tailwind mapping, which turns
/// a node's properties back into classes and resolves bound text.
pub trait MarkupSource {
    /// The `className` to print for a node, or `None` for none.
    fn class_name(&self, node: &Node) -> Option<String>;

    /// The text of a text node. By default, its literal `content`.
    fn text(&self, node: &Node) -> Option<String> {
        ContentSource.text(node)
    }
}

/// Text from a node's literal `content` property, and no classes.
#[derive(Clone, Copy, Debug, Default)]
pub struct ContentSource;

impl MarkupSource for ContentSource {
    fn class_name(&self, _node: &Node) -> Option<String> {
        None
    }

    fn text(&self, node: &Node) -> Option<String> {
        match node.props.get(&PropKey::new("content")) {
            Some(PropValue::String(value)) => Some(value.value.clone()),
            _ => None,
        }
    }
}

/// No classes at all. Same as [`ContentSource`].
pub type NoClassNames = ContentSource;

/// A stand-in for the Tailwind mapping: class strings kept per node.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct RawClassNames(pub BTreeMap<NodeId, String>);

impl MarkupSource for RawClassNames {
    fn class_name(&self, node: &Node) -> Option<String> {
        self.0
            .get(&node.id)
            .filter(|classes| !classes.is_empty())
            .cloned()
    }
}

/// Stored nodes indexed for walking: by ID, and children by parent in
/// sibling order.
#[derive(Clone, Debug)]
pub struct Tree<'a> {
    nodes: HashMap<&'a NodeId, &'a Node>,
    children: HashMap<Option<&'a NodeId>, Vec<&'a Node>>,
}

/// Drafts of a stored subtree, and the nodes whose children the depth limit
/// left out.
#[derive(Clone, Debug, PartialEq)]
pub struct Snapshot {
    pub drafts: Vec<NodeDraft>,
    pub cut: Vec<NodeId>,
}

impl<'a> Tree<'a> {
    /// Indexes the nodes of one artboard. Siblings sort by `order` compared
    /// as byte strings, then by ID.
    pub fn new(nodes: &'a [Node]) -> Self {
        let mut by_id = HashMap::with_capacity(nodes.len());
        let mut children: HashMap<Option<&'a NodeId>, Vec<&'a Node>> = HashMap::new();
        for node in nodes {
            by_id.insert(&node.id, node);
            children
                .entry(node.parent_id.as_ref())
                .or_default()
                .push(node);
        }
        for siblings in children.values_mut() {
            siblings.sort_by(|a, b| {
                a.order
                    .as_bytes()
                    .cmp(b.order.as_bytes())
                    .then_with(|| a.id.cmp(&b.id))
            });
        }
        Self {
            nodes: by_id,
            children,
        }
    }

    pub fn node(&self, id: &NodeId) -> Option<&'a Node> {
        self.nodes.get(id).copied()
    }

    /// Children of a node, or the artboard's top-level nodes for `None`, in
    /// sibling order.
    pub fn children(&self, parent: Option<&NodeId>) -> &[&'a Node] {
        let key: Option<&'a NodeId> = match parent {
            None => None,
            Some(id) => match self.nodes.get_key_value(id) {
                Some((key, _)) => Some(*key),
                None => return &[],
            },
        };
        self.children.get(&key).map_or(&[][..], Vec::as_slice)
    }

    /// The artboard's top-level nodes, in order.
    pub fn roots(&self) -> Vec<NodeId> {
        self.children(None)
            .iter()
            .map(|node| node.id.clone())
            .collect()
    }

    /// Drafts of each root and `depth` levels below it, as printing and
    /// parsing back would give them. Children past the depth limit are left
    /// out and their parent listed in [`Snapshot::cut`]; text that is a
    /// node's only child is kept, since it adds no depth to the markup.
    pub fn to_drafts(
        &self,
        roots: &[NodeId],
        depth: u32,
        catalog: &Catalog,
        source: &dyn MarkupSource,
    ) -> Result<Snapshot, ProtocolError> {
        let mut cut = Vec::new();
        let mut drafts = Vec::with_capacity(roots.len());
        for root in roots {
            let node = self.node(root).ok_or_else(|| {
                ProtocolError::new(
                    ErrorCode::NotFound,
                    format!("Node `{root}` is not on this artboard."),
                )
            })?;
            let parent_is_instance = node
                .parent_id
                .as_ref()
                .and_then(|parent| self.node(parent))
                .is_some_and(|parent| parent.kind == NodeKind::Instance);
            drafts.push(self.draft(node, parent_is_instance, depth, catalog, source, &mut cut)?);
        }
        Ok(Snapshot { drafts, cut })
    }

    fn draft(
        &self,
        node: &Node,
        parent_is_instance: bool,
        depth_left: u32,
        catalog: &Catalog,
        source: &dyn MarkupSource,
        cut: &mut Vec<NodeId>,
    ) -> Result<NodeDraft, ProtocolError> {
        let tag = string_prop(node, "tag");
        // Groups and shapes have no markup of their own and print as frames.
        let mut draft = NodeDraft::new(match node.kind {
            NodeKind::Group | NodeKind::Shape => NodeKind::Frame,
            kind => kind,
        });
        draft.id = Some(node.id.clone());
        draft.class_name = source
            .class_name(node)
            .filter(|classes| !classes.is_empty());
        if parent_is_instance {
            draft.slot = Some(node.slot.clone().unwrap_or_else(|| DEFAULT_SLOT.to_owned()));
        }
        match node.kind {
            NodeKind::Instance => {
                let instance = node.instance.clone().ok_or_else(|| {
                    ProtocolError::new(
                        ErrorCode::Internal,
                        format!("Instance `{}` has no component.", node.id),
                    )
                })?;
                let component = catalog.by_id(&instance.component_id).ok_or_else(|| {
                    ProtocolError::new(
                        ErrorCode::NotFound,
                        format!(
                            "Component `{}` used by `{}` is not in the library.",
                            instance.component_id, node.id
                        ),
                    )
                })?;
                draft.component = Some(component.name.clone());
                draft.instance = Some(instance);
            }
            NodeKind::Image => {
                draft.tag = Some("img".to_owned());
                draft.asset_id =
                    string_prop(node, "assetId").and_then(|id| AssetId::parse(&id).ok());
            }
            NodeKind::Text => {
                draft.tag = tag;
                draft.text = Some(source.text(node).unwrap_or_default());
            }
            NodeKind::Frame | NodeKind::Group | NodeKind::Shape => {
                draft.tag = Some(tag.unwrap_or_else(|| "div".to_owned()));
            }
        }
        // Text written straight inside an element has no tag to carry a
        // class, a layer name, attributes or interactions, so markup leaves
        // the stored ones as they are.
        if draft.is_bare_text() {
            draft.class_name = None;
            return Ok(draft);
        }
        draft.interactions = node
            .interactions
            .iter()
            .cloned()
            .map(InteractionDraft::stored)
            .collect();
        let attributes: &[&str] = if node.kind == NodeKind::Image {
            &["alt", "ariaLabel"]
        } else {
            &["ariaLabel"]
        };
        for key in attributes {
            if let Some(value) = string_prop(node, key) {
                draft.attributes.insert((*key).to_owned(), value);
            }
        }
        let default = default_name(
            draft.kind,
            draft.tag.as_deref(),
            draft.component.as_deref(),
            draft.text.as_deref(),
        );
        if node.name != default {
            draft.name = Some(node.name.clone());
        }

        // A text node's text is its content; it has no child nodes in markup.
        if draft.kind == NodeKind::Text {
            return Ok(draft);
        }
        let children = self.children(Some(&node.id));
        if children.is_empty() {
            return Ok(draft);
        }
        let only_text = children.len() == 1
            && children[0].kind == NodeKind::Text
            && string_prop(children[0], "tag").is_none()
            && self.children(Some(&children[0].id)).is_empty();
        if depth_left == 0 && !only_text {
            cut.push(node.id.clone());
            return Ok(draft);
        }
        let is_instance = node.kind == NodeKind::Instance;
        let ordered: Vec<&Node> = if is_instance {
            slot_order(children)
        } else {
            children.to_vec()
        };
        for child in ordered {
            draft.children.push(self.draft(
                child,
                is_instance,
                depth_left.saturating_sub(1),
                catalog,
                source,
                cut,
            )?);
        }
        Ok(draft)
    }
}

/// An instance's children as markup writes them: the default slot first,
/// then each named slot in order of its first child.
fn slot_order<'n>(children: &[&'n Node]) -> Vec<&'n Node> {
    let mut ordered: Vec<&Node> = children
        .iter()
        .copied()
        .filter(|child| slot_of(child) == DEFAULT_SLOT)
        .collect();
    let mut named: Vec<String> = Vec::new();
    for child in children {
        let slot = slot_of(child);
        if slot != DEFAULT_SLOT && !named.contains(&slot) {
            named.push(slot);
        }
    }
    for slot in named {
        ordered.extend(
            children
                .iter()
                .copied()
                .filter(|child| slot_of(child) == slot),
        );
    }
    ordered
}

fn slot_of(node: &Node) -> String {
    node.slot.clone().unwrap_or_else(|| DEFAULT_SLOT.to_owned())
}

fn string_prop(node: &Node, key: &str) -> Option<String> {
    match node.props.get(&PropKey::new(key)) {
        Some(PropValue::String(value)) => Some(value.value.clone()),
        _ => None,
    }
}
