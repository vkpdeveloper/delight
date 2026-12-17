//! Node drafts: what markup says a node should be, before the write engine
//! turns it into stored nodes.

use delight_protocol::{AssetId, InstanceData, NodeId, NodeKind};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Where an element or text starts in the markup.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Location {
    /// 1-based line.
    pub line: u32,
    /// 1-based column, counted in characters.
    pub column: u32,
    /// Byte offset of the start.
    pub start: u32,
    /// Byte offset just past the end.
    pub end: u32,
}

/// One node as markup describes it.
///
/// Equality ignores [`NodeDraft::location`], so drafts parsed from markup
/// compare equal to drafts built from stored nodes when the markup changes
/// nothing.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NodeDraft {
    /// From `data-id`. `None` for a new node, and for text written straight
    /// inside an element until [`crate::adopt_text_ids`] gives it one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<NodeId>,
    pub kind: NodeKind,
    /// From `data-name`. `None` means the default name, see [`default_name`].
    /// Text written straight inside an element cannot carry `data-name`,
    /// a class or attributes; for it, `None` keeps what is stored.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// The element tag, such as `section` or `h2`. `None` for instances and
    /// for text written straight inside an element.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tag: Option<String>,
    /// For an instance, the component's JSX name.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub component: Option<String>,
    /// For an instance, the component, chosen variants and property values.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instance: Option<InstanceData>,
    /// The `className` string, unparsed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub class_name: Option<String>,
    /// For a text node, its text.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
    /// Static element attributes by property key: `alt` and `ariaLabel`.
    #[serde(default)]
    pub attributes: BTreeMap<String, String>,
    /// For an image, the asset from `src="asset:ast_…"`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset_id: Option<AssetId>,
    /// When the parent is an instance, the slot this node fills.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot: Option<String>,
    #[serde(default)]
    pub children: Vec<NodeDraft>,
    /// Where the node starts in the markup. Default for drafts built from
    /// stored nodes.
    #[serde(skip)]
    pub location: Location,
}

impl PartialEq for NodeDraft {
    fn eq(&self, other: &Self) -> bool {
        self.id == other.id
            && self.kind == other.kind
            && self.name == other.name
            && self.tag == other.tag
            && self.component == other.component
            && self.instance == other.instance
            && self.class_name == other.class_name
            && self.text == other.text
            && self.attributes == other.attributes
            && self.asset_id == other.asset_id
            && self.slot == other.slot
            && self.children == other.children
    }
}

impl NodeDraft {
    /// An empty draft of a kind.
    pub fn new(kind: NodeKind) -> Self {
        Self {
            id: None,
            kind,
            name: None,
            tag: None,
            component: None,
            instance: None,
            class_name: None,
            text: None,
            attributes: BTreeMap::new(),
            asset_id: None,
            slot: None,
            children: Vec::new(),
            location: Location::default(),
        }
    }

    /// Text written straight inside an element, with no tag of its own.
    pub fn is_bare_text(&self) -> bool {
        self.kind == NodeKind::Text && self.tag.is_none() && self.component.is_none()
    }

    /// The layer name this draft gets: its `data-name`, or the default.
    pub fn layer_name(&self) -> String {
        self.name.clone().unwrap_or_else(|| {
            default_name(
                self.kind,
                self.tag.as_deref(),
                self.component.as_deref(),
                self.text.as_deref(),
            )
        })
    }

    /// Every `data-id` in this draft and its descendants, in document order.
    pub fn ids(&self) -> Vec<&NodeId> {
        let mut ids = Vec::new();
        collect_ids(self, &mut ids);
        ids
    }
}

fn collect_ids<'a>(draft: &'a NodeDraft, ids: &mut Vec<&'a NodeId>) {
    if let Some(id) = &draft.id {
        ids.push(id);
    }
    for child in &draft.children {
        collect_ids(child, ids);
    }
}

/// Longest default name taken from a text node's text, in characters.
const TEXT_NAME_CHARS: usize = 40;

/// The layer name a node gets when markup gives no `data-name`.
///
/// An instance is named after its component, a text node after the start of
/// its text, an image `Image`, a `div` frame `Frame` and any other element
/// after its tag (`Section`, `H2`). `read` leaves `data-name` out when a
/// node's name equals this, so names survive a round trip.
pub fn default_name(
    kind: NodeKind,
    tag: Option<&str>,
    component: Option<&str>,
    text: Option<&str>,
) -> String {
    match kind {
        NodeKind::Instance => component.unwrap_or("Instance").to_owned(),
        NodeKind::Image => "Image".to_owned(),
        NodeKind::Group => "Group".to_owned(),
        NodeKind::Shape => "Shape".to_owned(),
        NodeKind::Text => {
            let first_line = text
                .unwrap_or_default()
                .lines()
                .next()
                .unwrap_or_default()
                .trim();
            if first_line.is_empty() {
                "Text".to_owned()
            } else {
                first_line.chars().take(TEXT_NAME_CHARS).collect()
            }
        }
        NodeKind::Frame => match tag {
            None | Some("div") => "Frame".to_owned(),
            Some(tag) => capitalize(tag),
        },
    }
}

fn capitalize(word: &str) -> String {
    let mut chars = word.chars();
    match chars.next() {
        Some(first) => first.to_uppercase().chain(chars).collect(),
        None => String::new(),
    }
}
