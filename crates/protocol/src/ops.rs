//! Edit operations.
//!
//! Every change to a project is a list of [`Op`]s inside one
//! [`crate::write::WriteRequest`], applied atomically: all ops commit
//! together with their revisions, or none do. The MCP tools, the editor and
//! the runtime's own jobs all go through this one write path.

use crate::ids::{
    ArtboardId, AssetId, CollectionId, ComponentId, ExceptionId, IssueId, ModeId, NodeId, PageId,
    VariableId,
};
use crate::issues::{ExceptionScope, Policy};
use crate::library::{Asset, ComponentDefinition, VariableTier, VariableValue};
use crate::model::{InstanceData, NodeKind, Point, ScalarValue};
use crate::props::{PropKey, PropValue, VariableType};
use crate::prototype::{Flow, Interaction};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Where to put something among its new siblings.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Position {
    /// After the last sibling.
    End,
    /// Before the first sibling.
    Start,
    /// At a zero-based index among the current siblings.
    Index(IndexPosition),
    /// Directly before the sibling with this ID.
    Before(SiblingPosition),
    /// Directly after the sibling with this ID.
    After(SiblingPosition),
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct IndexPosition {
    pub index: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SiblingPosition {
    /// A node, artboard or page ID, matching what is being placed.
    pub sibling_id: String,
}

/// A parent for nodes: an artboard, or a node inside it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Parent {
    pub artboard_id: ArtboardId,
    /// `None` to place directly in the artboard.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<NodeId>,
}

/// A node to create. A batch lists new nodes parents first; a node whose
/// `parentId` names another new node in the same op nests under it, and
/// siblings keep list order.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NewNode {
    /// Chosen by the client, or generated when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<NodeId>,
    /// Another new node in the same op, or absent for the op's parent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent_id: Option<NodeId>,
    pub kind: NodeKind,
    pub name: String,
    #[serde(default)]
    pub props: BTreeMap<PropKey, PropValue>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub instance: Option<InstanceData>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub slot: Option<String>,
    /// How the layer responds in a prototype. Left out when there are none.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub interactions: Vec<Interaction>,
}

// ---- Node operations ----

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct InsertNodes {
    pub parent: Parent,
    pub position: Position,
    pub nodes: Vec<NewNode>,
}

/// Inserts markup written in the accepted TSX subset (see
/// `docs/contracts.md`). Unknown components, scripts, dynamic imports and
/// arbitrary expressions are rejected with their location.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct InsertTsx {
    pub parent: Parent,
    pub position: Position,
    pub tsx: String,
}

/// Sets and unsets properties and plain fields of one node. A key in both
/// `set` and `unset` is invalid. `interactions` replaces the layer's whole
/// list; an empty list removes them all.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PatchNode {
    pub node_id: NodeId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub visible: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub locked: Option<bool>,
    #[serde(default)]
    pub set: BTreeMap<PropKey, PropValue>,
    #[serde(default)]
    pub unset: Vec<PropKey>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub interactions: Option<Vec<Interaction>>,
}

/// Reparents or reorders nodes, keeping their IDs, bindings and history.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MoveNodes {
    pub node_ids: Vec<NodeId>,
    pub parent: Parent,
    pub position: Position,
}

/// Wraps sibling nodes in a new parent placed where the first of them was.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct WrapNodes {
    pub node_ids: Vec<NodeId>,
    pub wrapper: NewNode,
}

/// Removes a frame or group and moves its children into its place.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct UnwrapNode {
    pub node_id: NodeId,
}

/// Replaces a subtree with TSX. Elements that carry `data-id` keep that
/// node's identity and bindings, so a read followed by an unchanged write
/// changes nothing.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceTsx {
    pub node_id: NodeId,
    pub tsx: String,
}

/// Deletes nodes and their descendants.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeleteNodes {
    pub node_ids: Vec<NodeId>,
}

/// Duplicates nodes with new IDs. Instances stay linked to the same
/// definitions.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateNodes {
    pub node_ids: Vec<NodeId>,
    /// Defaults to the originals' parent, placed after them.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub parent: Option<Parent>,
    /// Offset for absolutely positioned copies.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub offset: Option<Point>,
}

/// Changes an instance: variants, declared properties, a swap to a
/// compatible component, or resetting overrides.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SetInstance {
    pub node_id: NodeId,
    /// Swaps to another compatible component.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub component_id: Option<ComponentId>,
    #[serde(default)]
    pub variants: BTreeMap<String, String>,
    #[serde(default)]
    pub props: BTreeMap<String, ScalarValue>,
    /// Override keys to remove.
    #[serde(default)]
    pub reset: Vec<PropKey>,
    /// Removes every override.
    #[serde(default)]
    pub reset_all: bool,
}

/// Replaces token bindings with their current resolved values, per the
/// node's artboard modes.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct UnbindProps {
    pub node_id: NodeId,
    pub keys: Vec<PropKey>,
}

// ---- Artboard operations ----

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateArtboard {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<ArtboardId>,
    pub page_id: PageId,
    pub name: String,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub modes: BTreeMap<CollectionId, ModeId>,
}

/// Changes artboard fields. Absent fields stay as they are. `flow` makes
/// the artboard the start of a prototype flow, or renames its flow;
/// `removeFlow` makes it an ordinary screen again.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateArtboard {
    pub artboard_id: ArtboardId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<f64>,
    /// Replaces the whole mode selection.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub modes: Option<BTreeMap<CollectionId, ModeId>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub locked: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flow: Option<Flow>,
    /// Left out when false, like every prototype field that is unused.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub remove_flow: bool,
}

/// Moves an artboard to another page or position, keeping its links, nested
/// IDs and history.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MoveArtboard {
    pub artboard_id: ArtboardId,
    pub page_id: PageId,
    pub position: Position,
}

/// Duplicates an artboard with new node IDs. Instances share definitions.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateArtboard {
    pub artboard_id: ArtboardId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<ArtboardId>,
    /// Defaults to the same page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_id: Option<PageId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// Defaults to beside the original.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub x: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub y: Option<f64>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeleteArtboard {
    pub artboard_id: ArtboardId,
}

// ---- Page and project operations ----

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreatePage {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<PageId>,
    pub name: String,
    pub position: Position,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RenamePage {
    pub page_id: PageId,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct MovePage {
    pub page_id: PageId,
    pub position: Position,
}

/// Duplicates a page with new IDs for the page, its artboards and nodes.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DuplicatePage {
    pub page_id: PageId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<PageId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
}

/// Deletes a page and its artboards. Use a dry run first: it lists affected
/// artboards and active editors.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeletePage {
    pub page_id: PageId,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RenameProject {
    pub name: String,
}

// ---- Variable operations ----

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NewMode {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<ModeId>,
    pub name: String,
}

/// Creates a collection. The first mode is the default.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateCollection {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<CollectionId>,
    pub name: String,
    pub modes: Vec<NewMode>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateCollection {
    pub collection_id: CollectionId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_mode_id: Option<ModeId>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeleteCollection {
    pub collection_id: CollectionId,
}

/// Adds a mode. Every variable in the collection gets the default mode's
/// value for it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AddMode {
    pub collection_id: CollectionId,
    pub mode: NewMode,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RenameMode {
    pub collection_id: CollectionId,
    pub mode_id: ModeId,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RemoveMode {
    pub collection_id: CollectionId,
    pub mode_id: ModeId,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateVariable {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<VariableId>,
    pub collection_id: CollectionId,
    pub name: String,
    #[serde(rename = "type")]
    pub value_type: VariableType,
    pub tier: VariableTier,
    pub values: BTreeMap<ModeId, VariableValue>,
    /// Derived from the name when absent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub css_name: Option<String>,
    #[serde(default)]
    pub description: String,
}

/// Renames a variable or sets values per mode. A value of kind `alias`
/// aliases the variable in that mode. Every affected mode is validated
/// before commit: cycles, type or unit mismatches and unresolved aliases are
/// rejected with the offending path, and the last valid definition is kept.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateVariable {
    pub variable_id: VariableId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub css_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    #[serde(default)]
    pub values: BTreeMap<ModeId, VariableValue>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DuplicateVariable {
    pub variable_id: VariableId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<VariableId>,
    pub name: String,
}

/// Deletes a variable. A referenced variable needs a replacement, which
/// takes over every binding and alias.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeleteVariable {
    pub variable_id: VariableId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replacement: Option<VariableId>,
}

/// Moves every binding and alias from one variable to another of the same
/// type, optionally only within some artboards.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReplaceVariable {
    pub from: VariableId,
    pub to: VariableId,
    /// Empty means the whole project.
    #[serde(default)]
    pub artboard_ids: Vec<ArtboardId>,
}

// ---- Component operations ----

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CreateComponent {
    /// `revision` is ignored and set by the runtime.
    pub definition: Box<ComponentDefinition>,
}

/// How existing instances follow a definition change that removes or
/// renames something they use.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ComponentMigration {
    /// Per axis, old option name to new option name.
    #[serde(default)]
    pub variant_options: BTreeMap<String, BTreeMap<String, String>>,
    /// Values for newly required properties.
    #[serde(default)]
    pub property_values: BTreeMap<String, ScalarValue>,
}

/// Replaces a definition. Changing a required property or removing a
/// variant option that instances use needs a migration.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct UpdateComponent {
    pub definition: Box<ComponentDefinition>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub migration: Option<ComponentMigration>,
}

/// Deletes a definition. Protected or referenced definitions need a
/// replacement, which instances are swapped to.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeleteComponent {
    pub component_id: ComponentId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub replacement: Option<ComponentId>,
}

// ---- Asset and policy operations ----

/// Registers an asset whose bytes were already uploaded to the runtime.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AddAsset {
    pub asset: Asset,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RenameAsset {
    pub asset_id: AssetId,
    pub name: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct DeleteAsset {
    pub asset_id: AssetId,
}

/// Replaces the project policy. Maintainers only.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SetPolicy {
    pub policy: Policy,
}

/// Records an exception to a rule with its scope and reason.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RecordException {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub id: Option<ExceptionId>,
    pub rule: String,
    pub scope: ExceptionScope,
    pub reason: String,
    /// The finding that prompted it, if any.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub issue_id: Option<IssueId>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RemoveException {
    pub exception_id: ExceptionId,
}

/// One edit operation, tagged by `op`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "op", rename_all = "camelCase")]
pub enum Op {
    // Nodes.
    InsertNodes(InsertNodes),
    InsertTsx(InsertTsx),
    PatchNode(PatchNode),
    MoveNodes(MoveNodes),
    WrapNodes(WrapNodes),
    UnwrapNode(UnwrapNode),
    ReplaceTsx(ReplaceTsx),
    DeleteNodes(DeleteNodes),
    DuplicateNodes(DuplicateNodes),
    SetInstance(SetInstance),
    UnbindProps(UnbindProps),
    // Artboards.
    CreateArtboard(CreateArtboard),
    UpdateArtboard(UpdateArtboard),
    MoveArtboard(MoveArtboard),
    DuplicateArtboard(DuplicateArtboard),
    DeleteArtboard(DeleteArtboard),
    // Pages and the project.
    CreatePage(CreatePage),
    RenamePage(RenamePage),
    MovePage(MovePage),
    DuplicatePage(DuplicatePage),
    DeletePage(DeletePage),
    RenameProject(RenameProject),
    // Variables.
    CreateCollection(CreateCollection),
    UpdateCollection(UpdateCollection),
    DeleteCollection(DeleteCollection),
    AddMode(AddMode),
    RenameMode(RenameMode),
    RemoveMode(RemoveMode),
    CreateVariable(CreateVariable),
    UpdateVariable(UpdateVariable),
    DuplicateVariable(DuplicateVariable),
    DeleteVariable(DeleteVariable),
    ReplaceVariable(ReplaceVariable),
    // Components.
    CreateComponent(CreateComponent),
    UpdateComponent(UpdateComponent),
    DeleteComponent(DeleteComponent),
    // Assets and policy.
    AddAsset(AddAsset),
    RenameAsset(RenameAsset),
    DeleteAsset(DeleteAsset),
    SetPolicy(SetPolicy),
    RecordException(RecordException),
    RemoveException(RemoveException),
}

/// What part of the project an op changes, which decides the revision it
/// must name in [`crate::write::Expectations`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum OpScope {
    /// Nodes of one artboard: needs that artboard's revision.
    Artboard,
    /// Pages, artboard placement and the project: needs the document
    /// revision.
    Document,
    /// Variables, components, assets and policy: needs the library revision.
    Library,
}

impl Op {
    pub fn scope(&self) -> OpScope {
        match self {
            Self::InsertNodes(_)
            | Self::InsertTsx(_)
            | Self::PatchNode(_)
            | Self::MoveNodes(_)
            | Self::WrapNodes(_)
            | Self::UnwrapNode(_)
            | Self::ReplaceTsx(_)
            | Self::DeleteNodes(_)
            | Self::DuplicateNodes(_)
            | Self::SetInstance(_)
            | Self::UnbindProps(_)
            | Self::UpdateArtboard(_) => OpScope::Artboard,
            Self::CreateArtboard(_)
            | Self::MoveArtboard(_)
            | Self::DuplicateArtboard(_)
            | Self::DeleteArtboard(_)
            | Self::CreatePage(_)
            | Self::RenamePage(_)
            | Self::MovePage(_)
            | Self::DuplicatePage(_)
            | Self::DeletePage(_)
            | Self::RenameProject(_) => OpScope::Document,
            Self::CreateCollection(_)
            | Self::UpdateCollection(_)
            | Self::DeleteCollection(_)
            | Self::AddMode(_)
            | Self::RenameMode(_)
            | Self::RemoveMode(_)
            | Self::CreateVariable(_)
            | Self::UpdateVariable(_)
            | Self::DuplicateVariable(_)
            | Self::DeleteVariable(_)
            | Self::ReplaceVariable(_)
            | Self::CreateComponent(_)
            | Self::UpdateComponent(_)
            | Self::DeleteComponent(_)
            | Self::AddAsset(_)
            | Self::RenameAsset(_)
            | Self::DeleteAsset(_)
            | Self::SetPolicy(_)
            | Self::RecordException(_)
            | Self::RemoveException(_) => OpScope::Library,
        }
    }
}
