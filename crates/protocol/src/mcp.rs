//! The 15 MCP tools: input and output types, descriptions and JSON Schemas.
//!
//! Delight serves one authenticated Streamable HTTP endpoint at `/mcp`.
//! Every tool input is a JSON object (never a top-level union), because
//! several agent hosts only accept object schemas; tools with several
//! actions take an `action` field. Mutations name the project, carry an
//! operation ID and the revisions they were made against, and are stamped
//! with the calling agent's actor. Results are returned as
//! `structuredContent` matching the output type, plus a short text summary.
//!
//! The first call is always `context`, which requires the agent to declare
//! its model and reasoning effort and returns a compact project map. Until an
//! agent has done that, every mutating tool fails with
//! `agent_identity_required`. Large results are paged with `cursor` /
//! `nextCursor`; definitions expand only on request.

use crate::actor::{Actor, AgentDeclaration, AgentInfo};
use crate::error::{ErrorCode, ProtocolError};
use crate::history::{Checkpoint, Comparison, HistoryEntry, RecoverMode, RestorePlan, VersionRef};
use crate::ids::{
    ActorId, ArtboardId, AssetId, CheckpointId, CollectionId, ComponentId, Generation, IssueId,
    ModeId, NodeId, OperationId, PageId, ProjectId, Revision, VariableId,
};
use crate::issues::{Enforcement, Issue, IssueStatus, RuleConfig, Severity};
use crate::library::{Asset, ComponentDefinition, Variable, VariableCollection, VariableValue};
use crate::link::DesignLink;
use crate::model::{Node, NodeKind, Page, Project};
use crate::ops::Op;
use crate::prototype::{Flow, Interaction};
use crate::write::{CheckStatus, CheckSummary, Expectations, WriteRequest, WriteResult};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Mode selection: chosen mode per collection.
pub type ModeSelection = BTreeMap<CollectionId, ModeId>;

/// Instructions returned in the MCP `initialize` result.
pub const SERVER_INSTRUCTIONS: &str = "Delight is a design canvas shared by people and agents. \
Call `context` first and declare your model and reasoning effort in `agent`; mutating tools \
fail until you do. Never assume the focused browser tab is your target: work from the project \
and the links you are given. Reuse library components and tokens before creating anything: \
use `find` and `components` to discover them, insert linked instances, and bind values to \
tokens instead of raw colors or arbitrary values. Every mutation names the project, a unique \
operation ID and the revisions you read; on `stale_revision`, read again and retry. A save is \
not a verified design: run `inspect` and `lint` and resolve blocking issues before you save a \
checkpoint. To prototype, put `<Interaction on=\"click\" navigate=\"ab_…\" />` inside the layer \
people act on (open overlays, go back, show, hide, set variants the same way), mark a flow's \
first screen with `updateArtboard` `flow`, and read the result with `read` format `prototype`: \
it lists every flow, screen and interaction in plain words, which is what to build in code.";

// ---- project ----

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ProjectAction {
    List,
    Open,
    Create,
    Rename,
    Duplicate,
    ExportCopy,
    Close,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ProjectInput {
    pub action: ProjectAction,
    /// Required for rename, duplicate, exportCopy and close.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<ProjectId>,
    /// For open: a file name in the runtime's project directory.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file_name: Option<String>,
    /// For create, rename, duplicate and exportCopy.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    /// For create: start from the bundled shadcn/ui foundation.
    #[serde(default)]
    pub starter: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ProjectSummary {
    pub project: Project,
    pub file_name: String,
    pub link: String,
    /// The file could not be found; the editor offers Locate.
    #[serde(default)]
    pub missing: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ProjectOutput {
    pub projects: Vec<ProjectSummary>,
}

// ---- context ----

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ContextInput {
    pub project_id: ProjectId,
    /// Required: who you are. Stamped on every write you make.
    pub agent: AgentDeclaration,
    /// Expands this page's artboards first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_id: Option<PageId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ArtboardSummary {
    pub id: ArtboardId,
    pub name: String,
    pub width: f64,
    pub height: f64,
    pub revision: Revision,
    #[serde(default)]
    pub modes: ModeSelection,
    /// Present when the artboard starts a prototype flow.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flow: Option<Flow>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PageOutline {
    pub page: Page,
    pub artboards: Vec<ArtboardSummary>,
}

/// A component in one line: what an agent needs to decide whether to use it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ComponentSummary {
    pub id: ComponentId,
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// One entry per axis, such as `variant: primary | secondary | ghost`.
    #[serde(default)]
    pub variants: Vec<String>,
    /// Declared properties, such as `label: string`.
    #[serde(default)]
    pub properties: Vec<String>,
    pub instance_count: u64,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ContextOutput {
    pub project: Project,
    /// Your actor, as stamped on your writes.
    pub actor: Actor,
    pub pages: Vec<PageOutline>,
    pub enforcement: Enforcement,
    pub rules: Vec<RuleConfig>,
    pub collections: Vec<VariableCollection>,
    /// Components most likely to be useful, most used first.
    pub components: Vec<ComponentSummary>,
    /// Prototype flows, in page and artboard order. Read one with `read`
    /// format `prototype` and its `artboardId`.
    #[serde(default)]
    pub flows: Vec<FlowSummary>,
    pub link: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
}

// ---- selection ----

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SelectionInput {
    pub project_id: ProjectId,
    /// A design link to resolve, such as one a person pasted.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
}

/// What a person has selected and shared.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SharedSelection {
    pub actor: Actor,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_id: Option<PageId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artboard_id: Option<ArtboardId>,
    pub node_ids: Vec<NodeId>,
    pub link: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ResolvedLink {
    pub link: DesignLink,
    pub found: bool,
    /// When the target was deleted: its nearest surviving parent.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback: Option<DesignLink>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub explanation: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SelectionOutput {
    pub selections: Vec<SharedSelection>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub resolved: Option<ResolvedLink>,
}

// ---- find ----

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum FindKind {
    Page,
    Artboard,
    Layer,
    Text,
    Component,
    Variable,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FindInput {
    pub project_id: ProjectId,
    pub query: String,
    /// Empty means every kind.
    #[serde(default)]
    pub kinds: Vec<FindKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_id: Option<PageId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artboard_id: Option<ArtboardId>,
    /// Defaults to 20, at most 100.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FindResult {
    pub kind: FindKind,
    pub id: String,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_id: Option<PageId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artboard_id: Option<ArtboardId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artboard_name: Option<String>,
    /// Matching text, for text results.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snippet: Option<String>,
    pub link: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FindOutput {
    pub results: Vec<FindResult>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
}

// ---- read ----

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ReadFormat {
    /// Declarative TSX of the subtree, with `data-id` on every element.
    Tsx,
    /// Node records with all properties.
    Nodes,
    /// Names and structure only.
    Outline,
    /// The prototype: flows, screens and every interaction with a
    /// plain-English summary. From `artboardId`, the screens it reaches;
    /// from `pageId`, that page's screens and where they lead; with
    /// neither, every flow.
    Prototype,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReadInput {
    pub project_id: ProjectId,
    /// Read a page's outline.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_id: Option<PageId>,
    /// Read an artboard, or the node inside it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artboard_id: Option<ArtboardId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<NodeId>,
    /// Levels below the target. Defaults to 3.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub depth: Option<u32>,
    pub format: ReadFormat,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct OutlineEntry {
    pub id: String,
    /// `page`, `artboard` or a node kind.
    pub kind: String,
    pub name: String,
    pub depth: u32,
    pub child_count: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ReadOutput {
    pub project_id: ProjectId,
    pub generation: Generation,
    pub document_revision: Revision,
    pub library_revision: Revision,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artboard_id: Option<ArtboardId>,
    /// Pass this back in `expect.artboards` when writing.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artboard_revision: Option<Revision>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub tsx: Option<String>,
    #[serde(default)]
    pub nodes: Vec<Node>,
    #[serde(default)]
    pub outline: Vec<OutlineEntry>,
    /// With format `prototype`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub prototype: Option<PrototypeMap>,
    /// Deeper levels were cut; read them by node.
    #[serde(default)]
    pub truncated: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
}

/// A prototype flow in one line.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct FlowSummary {
    /// The flow's first screen.
    pub artboard_id: ArtboardId,
    pub name: String,
    #[serde(default)]
    pub description: String,
    /// Screens reachable from the first one, itself included.
    pub screen_count: u32,
}

/// A prototype as people and agents read it: which flows start where, and
/// for each screen, every interaction on its layers.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PrototypeMap {
    #[serde(default)]
    pub flows: Vec<FlowSummary>,
    /// The screens read, starting points first, then in the order they are
    /// reached.
    #[serde(default)]
    pub screens: Vec<PrototypeScreen>,
    /// More screens are reachable than one read returns.
    #[serde(default)]
    pub truncated: bool,
}

/// One screen of a prototype.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PrototypeScreen {
    pub artboard_id: ArtboardId,
    pub name: String,
    pub page_id: PageId,
    pub width: f64,
    pub height: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub flow: Option<Flow>,
    /// Whether some interaction opens this screen as an overlay.
    #[serde(default)]
    pub overlay: bool,
    /// Screens with an interaction that shows this one.
    #[serde(default)]
    pub reached_from: Vec<ArtboardId>,
    /// Every interaction on this screen's layers, in layer order.
    #[serde(default)]
    pub links: Vec<PrototypeLink>,
}

/// One interaction on one layer, with what it means in words.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct PrototypeLink {
    pub node_id: NodeId,
    pub node_name: String,
    /// The element or component the layer is, such as `Button` or `a`.
    pub element: String,
    pub interaction: Interaction,
    /// The interaction as a sentence, such as `Click “Pay now” → go to
    /// Receipt (push from the right)`.
    pub summary: String,
    /// The screen or layer it names no longer exists.
    #[serde(default)]
    pub broken: bool,
}

// ---- canvas ----

/// Pages and artboards. With no ops it returns the outline; with ops (page
/// and artboard ops only) it writes them as one batch.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CanvasInput {
    pub project_id: ProjectId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_id: Option<PageId>,
    #[serde(default)]
    pub ops: Vec<Op>,
    /// Required with ops.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub operation_id: Option<OperationId>,
    /// Required with ops.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expect: Option<Expectations>,
    #[serde(default)]
    pub dry_run: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub label: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CanvasOutput {
    pub pages: Vec<PageOutline>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<WriteResult>,
}

// ---- tokens ----

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum TokensAction {
    /// Collections and variables, filtered by `collectionId` or `query`.
    List,
    /// One variable.
    Get,
    /// The alias chain and resolved value of a variable for `modes`.
    Resolve,
    /// Where a variable is bound or aliased.
    Usages,
    /// Create, rename, duplicate, alias, delete or replace: variable ops in
    /// `write`.
    Apply,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TokensInput {
    pub action: TokensAction,
    pub project_id: ProjectId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub collection_id: Option<CollectionId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variable_id: Option<VariableId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub query: Option<String>,
    #[serde(default)]
    pub modes: ModeSelection,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub write: Option<WriteRequest>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ResolutionStep {
    pub variable_id: VariableId,
    pub name: String,
    pub mode_id: ModeId,
    pub value: VariableValue,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TokenUsage {
    /// A node property bound to the variable.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<NodeId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artboard_id: Option<ArtboardId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub key: Option<String>,
    /// A variable aliasing it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variable_id: Option<VariableId>,
    /// A component definition referencing it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub component_id: Option<ComponentId>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TokensOutput {
    #[serde(default)]
    pub collections: Vec<VariableCollection>,
    #[serde(default)]
    pub variables: Vec<Variable>,
    /// For resolve: from the variable to its final literal value.
    #[serde(default)]
    pub chain: Vec<ResolutionStep>,
    #[serde(default)]
    pub usages: Vec<TokenUsage>,
    /// Usage counts per artboard, without listing every instance.
    #[serde(default)]
    pub usage_counts: BTreeMap<ArtboardId, u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<WriteResult>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
}

// ---- components ----

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ComponentsAction {
    /// Summaries, filtered by `query`.
    List,
    /// One full definition.
    Get,
    /// Linked instances, dependents and affected artboards.
    Usages,
    /// Create, update or delete definitions: component ops in `write`.
    Apply,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ComponentsInput {
    pub action: ComponentsAction,
    pub project_id: ProjectId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub component_id: Option<ComponentId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub query: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub write: Option<WriteRequest>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct InstanceUsage {
    pub node_id: NodeId,
    pub artboard_id: ArtboardId,
    pub page_id: PageId,
    #[serde(default)]
    pub variants: BTreeMap<String, String>,
    /// Number of local overrides.
    pub overrides: u32,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ComponentsOutput {
    #[serde(default)]
    pub components: Vec<ComponentSummary>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub definition: Option<ComponentDefinition>,
    #[serde(default)]
    pub usages: Vec<InstanceUsage>,
    /// Components whose definitions use this one.
    #[serde(default)]
    pub dependents: Vec<ComponentId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<WriteResult>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
}

// ---- assets ----

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum AssetsAction {
    List,
    Get,
    /// Uploads bytes (base64) and registers the asset. Deduplicated by hash.
    Upload,
    /// Rename or delete: asset ops in `write`.
    Apply,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AssetsInput {
    pub action: AssetsAction,
    pub project_id: ProjectId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub asset_id: Option<AssetId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub mime: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub data_base64: Option<String>,
    /// For upload: the operation ID and library revision.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub operation_id: Option<OperationId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expect: Option<Expectations>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub write: Option<WriteRequest>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct AssetsOutput {
    pub assets: Vec<Asset>,
    /// For get and upload: where the runtime serves the bytes.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<WriteResult>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
}

// ---- inspect ----

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum InspectCheck {
    Screenshot,
    Layout,
    Overflow,
    Contrast,
    Accessibility,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct InspectInput {
    pub project_id: ProjectId,
    pub artboard_id: ArtboardId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<NodeId>,
    /// Preview widths in px. Empty means the artboard's saved width.
    #[serde(default)]
    pub widths: Vec<f64>,
    /// Mode selections to render. Empty means the artboard's own modes.
    #[serde(default)]
    pub modes: Vec<ModeSelection>,
    /// Component or preview states. Empty means rest.
    #[serde(default)]
    pub states: Vec<String>,
    /// Empty means all checks.
    #[serde(default)]
    pub checks: Vec<InspectCheck>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct LayoutBox {
    pub node_id: NodeId,
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    #[serde(default)]
    pub overflows: bool,
}

/// One rendering: one width, mode selection and state.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct RenderResult {
    pub width: f64,
    #[serde(default)]
    pub modes: ModeSelection,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub state: Option<String>,
    /// `unavailable` when no trusted renderer could run.
    pub result: CheckStatus,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub screenshot_url: Option<String>,
    #[serde(default)]
    pub layout: Vec<LayoutBox>,
    #[serde(default)]
    pub issues: Vec<Issue>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct InspectOutput {
    pub artboard_id: ArtboardId,
    /// The artboard revision that was rendered.
    pub revision: Revision,
    pub renders: Vec<RenderResult>,
}

// ---- lint ----

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum LintAction {
    /// Runs the checks on the given scope (the whole project when no
    /// artboard or node is given) and returns its findings.
    Run,
    /// Lists findings matching `filter`.
    List,
    /// Applies a finding's suggested fix as one write.
    ApplyFix,
    /// Records an exception for a finding, with a reason.
    RecordException,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct IssueFilter {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_id: Option<PageId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artboard_id: Option<ArtboardId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub component_id: Option<ComponentId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rule: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub severity: Option<Severity>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub status: Option<IssueStatus>,
    /// Findings on changes made by this actor.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actor_id: Option<ActorId>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct LintInput {
    pub action: LintAction,
    pub project_id: ProjectId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artboard_id: Option<ArtboardId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<NodeId>,
    #[serde(default)]
    pub filter: IssueFilter,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub issue_id: Option<IssueId>,
    /// For applyFix: which suggestion. Defaults to the first.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub suggestion: Option<u32>,
    /// For recordException.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub operation_id: Option<OperationId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expect: Option<Expectations>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct LintOutput {
    pub issues: Vec<Issue>,
    /// For run: each check family's status on the scope.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checks: Option<CheckSummary>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<WriteResult>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
}

// ---- history ----

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum HistoryAction {
    List,
    /// Undoes your own latest undoable write.
    Undo,
    Redo,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct HistoryInput {
    pub action: HistoryAction,
    pub project_id: ProjectId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artboard_id: Option<ArtboardId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub actor_id: Option<ActorId>,
    /// For undo and redo.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub operation_id: Option<OperationId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub limit: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct HistoryOutput {
    pub entries: Vec<HistoryEntry>,
    /// What undo would revert next, and whose it is.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_undo: Option<HistoryEntry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_redo: Option<HistoryEntry>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<WriteResult>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
}

// ---- checkpoint ----

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum CheckpointAction {
    List,
    /// Saves a named checkpoint of the current state.
    Create,
    Get,
    /// Compares two versions at a matched width and mode.
    Compare,
    /// Shows what a restore would touch, with the generation to confirm.
    PlanRestore,
    /// Restores; needs `expectedGeneration` from planRestore.
    Restore,
    /// Copies one historical artboard into the current page.
    Recover,
    Delete,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointInput {
    pub action: CheckpointAction,
    pub project_id: ProjectId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checkpoint_id: Option<CheckpointId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub note: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub operation_id: Option<OperationId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub from: Option<VersionRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<VersionRef>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expected_generation: Option<Generation>,
    /// For recover: the historical artboard and the destination page.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artboard_id: Option<ArtboardId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_id: Option<PageId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub recover_mode: Option<RecoverMode>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub expect: Option<Expectations>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cursor: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointOutput {
    #[serde(default)]
    pub checkpoints: Vec<Checkpoint>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub comparison: Option<Comparison>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub restore_plan: Option<RestorePlan>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<WriteResult>,
    /// A viewer link to the checkpoint.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub link: Option<String>,
    /// For delete: bytes freed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reclaimed_bytes: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub next_cursor: Option<String>,
}

// ---- export ----

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ExportKind {
    /// Typed TSX for a layer or component.
    Tsx,
    /// Responsive React and Tailwind for an artboard, with its definitions,
    /// assets, dependency list and source-to-node references.
    React,
    /// CSS variables, Tailwind theme, modes, component source, CVA variants,
    /// lint contracts and DTCG tokens.
    DesignSystem,
    /// PNGs at the given widths, modes and states.
    Png,
    /// A standalone `.delight` copy.
    Delight,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ExportInput {
    pub project_id: ProjectId,
    pub kind: ExportKind,
    /// Export a checkpoint instead of the current state.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checkpoint_id: Option<CheckpointId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artboard_id: Option<ArtboardId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<NodeId>,
    #[serde(default)]
    pub widths: Vec<f64>,
    #[serde(default)]
    pub modes: Vec<ModeSelection>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ExportFile {
    pub path: String,
    pub bytes: u64,
    pub sha256: String,
    /// Where to download it, for binary or large files.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub url: Option<String>,
    /// Inline text contents, for small text files.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub contents: Option<String>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ExportManifest {
    /// Packages and versions the export needs.
    #[serde(default)]
    pub dependencies: Vec<String>,
    #[serde(default)]
    pub components: Vec<ComponentId>,
    #[serde(default)]
    pub missing_fonts: Vec<String>,
    /// Behaviors that need real app logic or were not verified.
    #[serde(default)]
    pub unverified: Vec<String>,
    /// Lossy or unsupported conversions, such as DTCG fields.
    #[serde(default)]
    pub lossy: Vec<String>,
    /// Where each exported design layer ended up in the source, so an
    /// exported element can be traced back to its node.
    #[serde(default)]
    pub node_refs: Vec<ExportNodeRef>,
    /// Every prototype interaction in the exported scope and what the code
    /// does with it, so a developer can wire the callbacks to real routes.
    #[serde(default)]
    pub interactions: Vec<ExportInteraction>,
}

/// One prototype interaction as the exported code carries it.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ExportInteraction {
    pub node_id: NodeId,
    pub interaction: Interaction,
    /// The interaction as a sentence.
    pub summary: String,
    /// The callback prop the exported component takes for it, such as
    /// `onPayNow`, when the app has to decide what happens (screen changes
    /// and overlays). Absent when the code does it on its own: local state,
    /// scrolling or opening an address.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub handler: Option<String>,
}

/// Where one design layer ended up in the exported source.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ExportNodeRef {
    pub node_id: NodeId,
    pub name: String,
    pub kind: NodeKind,
    /// Path of the file in `files`.
    pub file: String,
    /// 1-based line and column of the element's opening tag.
    pub line: u32,
    pub column: u32,
    /// The element or component it became, or `#text` for a text node.
    pub element: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ExportOutput {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checkpoint_id: Option<CheckpointId>,
    pub files: Vec<ExportFile>,
    pub manifest: ExportManifest,
    /// Unresolved findings on the exported scope.
    pub open_issues: Vec<Issue>,
}

// ---- tool list ----

/// The tool names, in the order `tools/list` returns them.
pub const TOOL_NAMES: [&str; 15] = [
    "project",
    "context",
    "selection",
    "find",
    "read",
    "canvas",
    "write",
    "tokens",
    "components",
    "assets",
    "inspect",
    "lint",
    "history",
    "checkpoint",
    "export",
];

/// A tool as listed by `tools/list`.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ToolDescriptor {
    pub name: &'static str,
    pub title: &'static str,
    pub description: &'static str,
    /// Whether the tool can change the project (MCP `readOnlyHint` is the
    /// opposite).
    pub mutates: bool,
    pub input_schema: serde_json::Value,
    pub output_schema: serde_json::Value,
}

fn schema<T: JsonSchema>() -> serde_json::Value {
    serde_json::to_value(schemars::schema_for!(T)).unwrap_or_default()
}

fn tool<I: JsonSchema, O: JsonSchema>(
    name: &'static str,
    title: &'static str,
    mutates: bool,
    description: &'static str,
) -> ToolDescriptor {
    ToolDescriptor {
        name,
        title,
        description,
        mutates,
        input_schema: schema::<I>(),
        output_schema: schema::<O>(),
    }
}

/// The 15 tools with their schemas.
pub fn tools() -> Vec<ToolDescriptor> {
    vec![
        tool::<ProjectInput, ProjectOutput>(
            "project",
            "Projects",
            true,
            "List, open, create, rename, duplicate, export a copy of, or close a .delight project.",
        ),
        tool::<ContextInput, ContextOutput>(
            "context",
            "Project context",
            false,
            "Call first. Declare your model and reasoning effort in `agent`. Returns a compact \
             project map: pages and artboards with revisions, active rules, modes, the most \
             useful components, prototype flows and a design link.",
        ),
        tool::<SelectionInput, SelectionOutput>(
            "selection",
            "Shared selection",
            false,
            "What people have selected and shared, or the exact target of a design link they \
             gave you.",
        ),
        tool::<FindInput, FindOutput>(
            "find",
            "Find",
            false,
            "Search page names, artboards, layer names, text, components and variables. Results \
             show their page and artboard and a link.",
        ),
        tool::<ReadInput, ReadOutput>(
            "read",
            "Read",
            false,
            "Read a bounded subtree as declarative TSX with data-id on each element, as node \
             records, or as an outline. Returns the revision to pass back when writing. Format \
             `prototype` maps flows and screens with every interaction in plain words.",
        ),
        tool::<CanvasInput, CanvasOutput>(
            "canvas",
            "Pages and artboards",
            true,
            "Without ops, the page and artboard outline. With page and artboard ops, create, \
             rename, move, duplicate, resize or delete them as one batch.",
        ),
        tool::<WriteRequest, WriteResult>(
            "write",
            "Write",
            true,
            "Apply an atomic batch: insert TSX or nodes, patch properties, move, wrap, replace \
             or delete, change instances. Needs a unique operationId and the revisions you \
             read. Use dryRun to see affected definitions, artboards and likely conflicts. \
             Prototype with `<Interaction>` elements in TSX or `interactions` on patchNode.",
        ),
        tool::<TokensInput, TokensOutput>(
            "tokens",
            "Tokens",
            true,
            "Variables, collections and modes: list, get, resolve the alias chain per mode, find \
             usages, and apply create, rename, duplicate, alias, replace or delete ops.",
        ),
        tool::<ComponentsInput, ComponentsOutput>(
            "components",
            "Components",
            true,
            "Library components: list summaries, get a definition, see usages, and apply \
             create, update or delete ops. Prefer existing components over new ones.",
        ),
        tool::<AssetsInput, AssetsOutput>(
            "assets",
            "Assets",
            true,
            "Images and fonts: list, get, upload (deduplicated by hash), rename or delete.",
        ),
        tool::<InspectInput, InspectOutput>(
            "inspect",
            "Inspect",
            false,
            "Render an artboard or node at given widths, modes and states: screenshots, \
             computed layout, overflow, contrast and accessibility. Unavailable renderers \
             report `unavailable`, never a pass.",
        ),
        tool::<LintInput, LintOutput>(
            "lint",
            "Issues",
            true,
            "Run checks, list findings (filter by artboard, component, rule, severity, status \
             or actor), apply a suggested fix, or record an exception with a reason.",
        ),
        tool::<HistoryInput, HistoryOutput>(
            "history",
            "History",
            true,
            "The attributed activity log, and undo or redo of your own writes.",
        ),
        tool::<CheckpointInput, CheckpointOutput>(
            "checkpoint",
            "Checkpoints",
            true,
            "Save a named checkpoint, list, compare two versions, plan and perform a restore, \
             recover one historical artboard, or delete a checkpoint.",
        ),
        tool::<ExportInput, ExportOutput>(
            "export",
            "Export",
            false,
            "Export TSX, React and Tailwind, the design system, PNGs or a .delight copy, from \
             the current state or a checkpoint, with open issues and a setup manifest.",
        ),
    ]
}

/// Whether a tool call can change the project. `arguments` is the call's raw
/// input. Reads, renders, exports, the canvas outline and project management
/// do not count; `project` works on files before any `context` call.
pub fn call_mutates(tool: &str, arguments: &serde_json::Value) -> bool {
    let action = arguments.get("action").and_then(serde_json::Value::as_str);
    match tool {
        "write" => true,
        "canvas" => arguments
            .get("ops")
            .and_then(serde_json::Value::as_array)
            .is_some_and(|ops| !ops.is_empty()),
        "tokens" | "components" => action == Some("apply"),
        "assets" => matches!(action, Some("upload" | "apply")),
        "lint" => matches!(action, Some("applyFix" | "recordException")),
        "history" => matches!(action, Some("undo" | "redo")),
        "checkpoint" => matches!(action, Some("create" | "restore" | "recover" | "delete")),
        _ => false,
    }
}

/// Checks a tool call against the agent identity its session declared in
/// `context`. A call that can change the project fails with
/// `agent_identity_required` until the agent has declared itself, so every
/// write is attributed to a model and reasoning effort.
pub fn check_agent_identity(
    tool: &str,
    arguments: &serde_json::Value,
    declared: Option<&AgentInfo>,
) -> Result<(), ProtocolError> {
    if declared.is_some() || !call_mutates(tool, arguments) {
        return Ok(());
    }
    Err(ProtocolError::new(
        ErrorCode::AgentIdentityRequired,
        format!(
            "`{tool}` can change the project, so call `context` first and declare your model \
             and reasoning effort in `agent`."
        ),
    )
    .with_next_action(
        "Call `context` with `agent: { model, reasoningEffort }`, then retry this call.",
    ))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn lists_fifteen_tools_in_order_with_object_schemas() {
        let tools = tools();
        let names: Vec<_> = tools.iter().map(|t| t.name).collect();
        assert_eq!(names, TOOL_NAMES);
        for tool in tools {
            for schema in [&tool.input_schema, &tool.output_schema] {
                assert_eq!(
                    schema.get("type").and_then(|t| t.as_str()),
                    Some("object"),
                    "{} schema must be an object",
                    tool.name
                );
            }
        }
    }

    #[test]
    fn context_requires_agent_declaration() {
        let schema = schema::<ContextInput>();
        let required = schema["required"].as_array().unwrap();
        assert!(required.iter().any(|v| v == "agent"));
        assert!(required.iter().any(|v| v == "projectId"));
    }
}
