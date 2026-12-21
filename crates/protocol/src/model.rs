//! The document model: project, pages, artboards and nodes.
//!
//! The tree is stored flat. Each node names its artboard and its parent
//! (`None` for a direct child of the artboard) and carries an `order` key.
//! Siblings sort by `order` compared as byte strings. Order keys are
//! fractional indexes (base 62, as in the `fractional-indexing` package): the
//! runtime picks a key between two neighbours on insert or move, so siblings
//! never need renumbering and patches stay small. Clients never invent order
//! keys; they say where to insert with an [`crate::ops::Position`].

use crate::ids::{
    ActorId, ArtboardId, CollectionId, ComponentId, Generation, ModeId, NodeId, PageId, ProjectId,
    Revision,
};
use crate::props::{PropKey, PropValue};
use crate::prototype::{Flow, Interaction};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Project metadata. One project is one `.delight` file.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Project {
    pub id: ProjectId,
    pub name: String,
    pub format_version: u32,
    /// Advances when a checkpoint is restored.
    pub generation: Generation,
    /// Revision of pages, artboard placement and project settings.
    pub document_revision: Revision,
    /// Revision of variables, components, assets and rules.
    pub library_revision: Revision,
    pub created_at: String,
    pub updated_at: String,
}

/// A named canvas.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Page {
    pub id: PageId,
    pub name: String,
    pub order: String,
}

/// A bounded design on a page. Has its own revision, separate from the
/// document and library revisions.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Artboard {
    pub id: ArtboardId,
    pub page_id: PageId,
    pub name: String,
    pub order: String,
    /// Position on the page canvas, in canvas pixels. Never exported.
    pub x: f64,
    pub y: f64,
    /// Saved size. Previewing at another width never changes it.
    pub width: f64,
    pub height: f64,
    pub revision: Revision,
    /// Mode chosen per collection. A collection not listed uses its default
    /// mode, so Dark (color) and Compact (density) can be set independently.
    #[serde(default)]
    pub modes: BTreeMap<CollectionId, ModeId>,
    #[serde(default)]
    pub locked: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_edited_by: Option<ActorId>,
    /// Present when the artboard starts a prototype flow.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flow: Option<Flow>,
}

/// What a node is.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum NodeKind {
    /// A box with layout and appearance. Most layers are frames.
    Frame,
    /// A container with no layout or appearance of its own.
    Group,
    Text,
    /// A rectangle, ellipse or line (`shapeType`).
    Shape,
    /// An image asset (`assetId`).
    Image,
    /// A linked instance of a library component.
    Instance,
}

/// A layer.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Node {
    pub id: NodeId,
    pub artboard_id: ArtboardId,
    /// `None` for a direct child of the artboard.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<NodeId>,
    pub order: String,
    pub kind: NodeKind,
    pub name: String,
    #[serde(default = "default_true")]
    pub visible: bool,
    #[serde(default)]
    pub locked: bool,
    /// Visual properties. On an instance these are local overrides of the
    /// definition and may only use keys the definition allows.
    #[serde(default)]
    pub props: BTreeMap<PropKey, PropValue>,
    /// Present exactly when `kind` is `instance`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instance: Option<InstanceData>,
    /// When the parent is an instance, the slot this node fills.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot: Option<String>,
    /// The actor whose committed write last changed this node.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_edited_by: Option<ActorId>,
    /// The artboard revision of that write.
    #[serde(default)]
    pub last_edited_revision: Revision,
    /// How the layer responds in a prototype, in order. Left out when there
    /// are none, so designs without prototypes serialize as they always
    /// have.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub interactions: Vec<Interaction>,
}

fn default_true() -> bool {
    true
}

/// A scalar component property value.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(untagged)]
pub enum ScalarValue {
    Bool(bool),
    Number(f64),
    String(String),
}

/// What makes a node a linked instance.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct InstanceData {
    pub component_id: ComponentId,
    /// Chosen option per variant axis, for example `variant: primary`,
    /// `size: lg`. Axes not listed use the definition's default.
    #[serde(default)]
    pub variants: BTreeMap<String, String>,
    /// Values for declared component properties, such as `label` or
    /// `disabled`. Properties not listed use the definition's default.
    #[serde(default)]
    pub props: BTreeMap<String, ScalarValue>,
}

/// A two-dimensional point in artboard coordinates.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Point {
    pub x: f64,
    pub y: f64,
}

/// A rectangle in artboard coordinates.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
}
