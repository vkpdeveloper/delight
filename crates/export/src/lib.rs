//! React and Tailwind export for Delight.
//!
//! [`export`] turns a layer or an artboard into static, accessible React and
//! Tailwind v4 source that a developer can copy into an app:
//!
//! - `tsx`: one layer as a typed component file that imports its library
//!   components.
//! - `react`: one artboard as a responsive component, plus the component
//!   sources it uses (each definition once), the theme as CSS variables with
//!   every mode, embeddable assets, a dependency list and a report that maps
//!   every element back to its design layer.
//!
//! The output never carries canvas coordinates, node IDs or other editor
//! metadata. Hidden layers and unused components are left out. Everything
//! that could not be verified or expressed is named in the manifest instead
//! of being dropped silently.
//!
//! A prototype keeps its meaning: screen changes become callback props,
//! in-screen changes become local state, and the manifest lists every
//! interaction with its sentence (see the `interactions` module). A screen
//! with no interactions is written exactly as before.
//!
//! The project data comes from a [`SnapshotSource`] or an [`ExportSnapshot`].
//! The runtime reads one from its store for the MCP `export` tool;
//! [`ExportSnapshot`] is also its own in-memory source, for tests.

pub mod classes;
pub mod components;
pub mod design_system;
mod interactions;
mod json;
mod jsx;
pub mod names;
pub mod theme;

pub use classes::{ClassMapper, MapContext, MappedClasses, TailwindClasses};

use components::{InstanceUse, KNOWN_VERSIONS};
use delight_protocol::mcp::{
    ExportFile, ExportInput, ExportInteraction, ExportKind, ExportManifest, ExportNodeRef,
    ExportOutput,
};
use delight_protocol::{
    ALLOWED_TAGS, Artboard, Asset, AssetId, AssetKind, AssetLicense, CheckStatus, CheckSummary,
    Checkpoint, CheckpointId, CollectionId, ComponentDefinition, ComponentId, DEFAULT_SLOT,
    ErrorCode, Generation, Issue, IssueId, IssueStatus, Library, ModeId, Node, NodeId, NodeKind,
    Page, PageId, Project, ProjectId, PropKey, PropValue, ProtocolError, Revision, ScalarValue,
    VariableId, VariableType, VariableValue,
};
use interactions::Wiring;
use jsx::{Attr, AttrValue, Child, Element, Printer};
use names::{fmt_num, is_component_name, kebab_case, pascal_case, sha256_hex};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

/// The report's format name.
pub const REPORT_FORMAT: &str = "delight-export/1";
/// Where the report goes in the output.
pub const REPORT_PATH: &str = "delight-export.json";
/// Where exported screens and layers go.
pub const ENTRY_DIR: &str = "src/delight";
/// The theme stylesheet.
pub const THEME_PATH: &str = "src/delight/theme.css";
/// The class name helper shadcn/ui components import as `@/lib/utils`.
pub const UTILS_PATH: &str = "src/lib/utils.ts";

const UTILS_SOURCE: &str = "import { type ClassValue, clsx } from \"clsx\";\nimport { twMerge } from \"tailwind-merge\";\n\nexport function cn(...inputs: ClassValue[]) {\n  return twMerge(clsx(inputs));\n}\n";

/// Everything an export reads: one version of one project.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportSnapshot {
    pub project: Project,
    #[serde(default)]
    pub pages: Vec<Page>,
    #[serde(default)]
    pub artboards: Vec<Artboard>,
    #[serde(default)]
    pub nodes: Vec<Node>,
    pub library: Library,
    /// Findings on this version, in any status.
    #[serde(default)]
    pub issues: Vec<Issue>,
    /// The checkpoint this snapshot is, when it is one.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checkpoint: Option<Checkpoint>,
    /// The latest check results for this version, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checks: Option<CheckSummary>,
    /// Contents of text assets such as SVG, so they can be written inline.
    #[serde(default)]
    pub asset_text: BTreeMap<AssetId, String>,
}

/// Loads the version of a project to export.
pub trait SnapshotSource {
    fn snapshot(
        &self,
        project_id: &ProjectId,
        checkpoint_id: Option<&CheckpointId>,
    ) -> Result<ExportSnapshot, ProtocolError>;
}

impl SnapshotSource for ExportSnapshot {
    fn snapshot(
        &self,
        project_id: &ProjectId,
        checkpoint_id: Option<&CheckpointId>,
    ) -> Result<ExportSnapshot, ProtocolError> {
        if self.project.id != *project_id {
            return Err(not_found(format!("No project {}.", project_id.as_str())));
        }
        if let Some(wanted) = checkpoint_id
            && self.checkpoint.as_ref().map(|c| &c.id) != Some(wanted)
        {
            return Err(not_found(format!("No checkpoint {}.", wanted.as_str())));
        }
        Ok(self.clone())
    }
}

/// A component that already exists in the developer's codebase.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExistingComponent {
    /// The exported name, such as `Button`.
    pub name: String,
    /// The path to import it from, such as `@/components/ui/button`.
    pub import_path: String,
    /// Its registry item, such as `@shadcn/button`, when known.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub registry_item: Option<String>,
    /// Variant axes and their options. Empty when unknown.
    #[serde(default)]
    pub variants: BTreeMap<String, Vec<String>>,
    /// Props it accepts. Empty when unknown.
    #[serde(default)]
    pub props: Vec<String>,
}

/// The developer's existing components, for exporting into an existing app.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExistingCodebase {
    #[serde(default)]
    pub components: Vec<ExistingComponent>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct ExportOptions {
    /// Match components against an existing codebase instead of writing
    /// them. `None` exports for a new codebase.
    pub existing: Option<ExistingCodebase>,
    /// Where binary assets can be downloaded: `<base>/<assetId>`.
    pub asset_base_url: String,
}

impl Default for ExportOptions {
    fn default() -> Self {
        Self {
            existing: None,
            asset_base_url: "/api/assets".to_owned(),
        }
    }
}

/// A layer that was left out, and why.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct OmittedNode {
    pub node_id: NodeId,
    pub name: String,
    pub reason: String,
}

/// A component the export uses and where it comes from.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ComponentRef {
    pub component_id: ComponentId,
    pub name: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub registry_item: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub foundation: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned_version: Option<String>,
    pub local_revision: u32,
    pub revision: Revision,
    pub import_path: String,
    /// The file written for it, when its source is part of the export.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    /// Matched to a component that already exists in the codebase.
    pub reused: bool,
}

/// A property bound to a token.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BindingRef {
    pub node_id: NodeId,
    pub property: PropKey,
    pub variable_id: VariableId,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub variable_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub css_name: Option<String>,
}

/// The checkpoint an export was made from.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckpointRef {
    pub id: CheckpointId,
    pub name: String,
}

/// Everything a developer needs to inspect an export before it touches an
/// app. Written to `delight-export.json` alongside the source.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportReport {
    pub format: String,
    pub project_id: ProjectId,
    pub project_name: String,
    pub kind: ExportKind,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub page_id: Option<PageId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artboard_id: Option<delight_protocol::ArtboardId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub node_id: Option<NodeId>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checkpoint: Option<CheckpointRef>,
    pub generation: Generation,
    pub document_revision: Revision,
    pub library_revision: Revision,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub artboard_revision: Option<Revision>,
    /// The exported screen or layer component.
    pub entry: String,
    /// The mode chosen per collection.
    pub modes: BTreeMap<CollectionId, ModeId>,
    /// Source-to-node references for every exported layer.
    pub node_refs: Vec<ExportNodeRef>,
    /// Every prototype interaction on an exported layer, with its sentence
    /// and the callback prop it became.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub interactions: Vec<ExportInteraction>,
    pub omitted: Vec<OmittedNode>,
    pub components: Vec<ComponentRef>,
    pub bindings: Vec<BindingRef>,
    /// Differences from the existing codebase's components, shown first.
    pub mismatches: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub checks: Option<CheckSummary>,
    pub unresolved_checks: Vec<String>,
    pub dependencies: Vec<String>,
    pub missing_fonts: Vec<String>,
    pub unverified: Vec<String>,
    pub lossy: Vec<String>,
    /// Steps to wire the export into an app.
    pub setup: Vec<String>,
    pub open_issues: Vec<IssueId>,
}

/// An export: the MCP output and the full report.
#[derive(Clone, Debug, PartialEq)]
pub struct Export {
    pub output: ExportOutput,
    pub report: ExportReport,
}

fn not_found(message: String) -> ProtocolError {
    ProtocolError::new(ErrorCode::NotFound, message)
}

fn invalid(message: &str, next: &str) -> ProtocolError {
    ProtocolError::new(ErrorCode::InvalidRequest, message).with_next_action(next)
}

/// Loads the requested version from `source` and exports it.
pub fn export(
    source: &dyn SnapshotSource,
    input: &ExportInput,
    options: &ExportOptions,
) -> Result<Export, ProtocolError> {
    let snapshot = source.snapshot(&input.project_id, input.checkpoint_id.as_ref())?;
    export_snapshot(&snapshot, input, options)
}

/// Exports from a snapshot with the built-in Tailwind mapping.
pub fn export_snapshot(
    snapshot: &ExportSnapshot,
    input: &ExportInput,
    options: &ExportOptions,
) -> Result<Export, ProtocolError> {
    export_with(snapshot, input, options, &TailwindClasses)
}

/// Exports from a snapshot with a given class mapper.
pub fn export_with(
    snapshot: &ExportSnapshot,
    input: &ExportInput,
    options: &ExportOptions,
    mapper: &dyn ClassMapper,
) -> Result<Export, ProtocolError> {
    if snapshot.project.id != input.project_id {
        return Err(not_found(format!(
            "No project {}.",
            input.project_id.as_str()
        )));
    }
    match input.kind {
        ExportKind::React => {
            let Some(artboard_id) = &input.artboard_id else {
                return Err(invalid(
                    "A React export needs artboardId.",
                    "Pass the artboard to export, or use kind tsx with a nodeId for one layer.",
                ));
            };
            let artboard = snapshot
                .artboards
                .iter()
                .find(|a| a.id == *artboard_id)
                .ok_or_else(|| not_found(format!("No artboard {}.", artboard_id.as_str())))?;
            Exporter::new(snapshot, input, options, mapper, artboard).react()
        }
        ExportKind::Tsx => {
            let Some(node_id) = &input.node_id else {
                return Err(invalid(
                    "A TSX export needs nodeId.",
                    "Pass the layer to export, or use kind react with an artboardId.",
                ));
            };
            let node = snapshot
                .nodes
                .iter()
                .find(|n| n.id == *node_id)
                .ok_or_else(|| not_found(format!("No layer {}.", node_id.as_str())))?;
            let artboard = snapshot
                .artboards
                .iter()
                .find(|a| a.id == node.artboard_id)
                .ok_or_else(|| not_found(format!("No artboard {}.", node.artboard_id.as_str())))?;
            Exporter::new(snapshot, input, options, mapper, artboard).tsx(node)
        }
        ExportKind::DesignSystem => design_system::export(snapshot, input, options),
        other => {
            let name = serde_json::to_value(other)
                .ok()
                .and_then(|v| v.as_str().map(str::to_owned))
                .unwrap_or_default();
            Err(ProtocolError::new(
                ErrorCode::UnsupportedFormat,
                format!("The React exporter does not produce {name} exports."),
            )
            .with_next_action("Use kind react for an artboard or tsx for a layer."))
        }
    }
}

fn text_file(path: &str, contents: String) -> ExportFile {
    ExportFile {
        path: path.to_owned(),
        bytes: contents.len() as u64,
        sha256: sha256_hex(contents.as_bytes()),
        url: None,
        contents: Some(contents),
    }
}

/// Gives an SVG a `<title>` as the first child of its root element, so
/// linters and assistive tools can name it. An SVG that already has a title,
/// or whose root element can't be found, is left as it is.
fn svg_with_title(svg: &str, title: &str) -> String {
    let title = title.trim();
    if title.is_empty() || svg.contains("<title") {
        return svg.to_owned();
    }
    let Some(start) = svg.find("<svg") else {
        return svg.to_owned();
    };
    let mut quote: Option<char> = None;
    let mut end = None;
    for (i, c) in svg[start..].char_indices() {
        match (quote, c) {
            (Some(q), c) if c == q => quote = None,
            (Some(_), _) => {}
            (None, '"' | '\'') => quote = Some(c),
            (None, '>') => {
                end = Some(start + i);
                break;
            }
            (None, _) => {}
        }
    }
    let Some(end) = end else {
        return svg.to_owned();
    };
    if svg[..end].ends_with('/') {
        return svg.to_owned();
    }
    let escaped = title
        .replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;");
    let (head, rest) = svg.split_at(end + 1);
    // Keep the file's own layout: on its own line, indented like the next.
    let indent: String = rest
        .strip_prefix('\n')
        .map(|next| {
            next.chars()
                .take_while(|c| *c == ' ' || *c == '\t')
                .collect()
        })
        .unwrap_or_default();
    if rest.starts_with('\n') {
        format!("{head}\n{indent}<title>{escaped}</title>{rest}")
    } else {
        format!("{head}<title>{escaped}</title>{rest}")
    }
}

fn string_prop<'a>(node: &'a Node, key: &str) -> Option<&'a str> {
    match node.props.get(&PropKey::new(key)) {
        Some(PropValue::String(s)) => Some(s.value.as_str()),
        _ => None,
    }
}

fn quote(name: &str) -> String {
    format!("\u{201c}{name}\u{201d}")
}

/// Generic families and fonts every platform has; never reported missing.
const SYSTEM_FONTS: &[&str] = &[
    "sans-serif",
    "serif",
    "monospace",
    "cursive",
    "fantasy",
    "system-ui",
    "ui-sans-serif",
    "ui-serif",
    "ui-monospace",
    "ui-rounded",
    "-apple-system",
    "blinkmacsystemfont",
    "segoe ui",
    "helvetica",
    "helvetica neue",
    "arial",
    "georgia",
    "times new roman",
    "courier new",
    "menlo",
    "monaco",
    "consolas",
];

/// The first family of a font stack.
fn primary_family(stack: &str) -> Option<String> {
    stack
        .split(',')
        .map(|f| f.trim().trim_matches(|c| c == '"' || c == '\'').trim())
        .find(|f| !f.is_empty())
        .map(str::to_owned)
}

fn asset_extension(asset: &Asset) -> String {
    let by_mime = match asset.mime.as_str() {
        "image/png" => Some("png"),
        "image/jpeg" => Some("jpg"),
        "image/svg+xml" => Some("svg"),
        "image/webp" => Some("webp"),
        "image/gif" => Some("gif"),
        "image/avif" => Some("avif"),
        "font/woff2" => Some("woff2"),
        "font/woff" => Some("woff"),
        "font/ttf" => Some("ttf"),
        "font/otf" => Some("otf"),
        _ => None,
    };
    by_mime
        .map(str::to_owned)
        .or_else(|| {
            asset
                .name
                .rsplit_once('.')
                .map(|(_, ext)| ext.to_ascii_lowercase())
                .filter(|ext| !ext.is_empty() && ext.chars().all(|c| c.is_ascii_alphanumeric()))
        })
        .unwrap_or_else(|| "bin".to_owned())
}

fn asset_file_name(asset: &Asset) -> String {
    let stem = asset
        .name
        .rsplit_once('.')
        .map_or(asset.name.as_str(), |(stem, _)| stem);
    let slug = kebab_case(stem);
    let slug = if slug.is_empty() {
        "asset".to_owned()
    } else {
        slug
    };
    let hash: String = asset.sha256.chars().take(8).collect();
    format!("{slug}-{hash}.{}", asset_extension(asset))
}

/// The DOM interface of an element the export writes, for a typed ref.
/// `None` for components and elements whose interface varies.
fn dom_interface(tag: &str) -> Option<&'static str> {
    Some(match tag {
        "div" => "HTMLDivElement",
        "p" => "HTMLParagraphElement",
        "span" => "HTMLSpanElement",
        "h1" | "h2" | "h3" | "h4" | "h5" | "h6" => "HTMLHeadingElement",
        "form" => "HTMLFormElement",
        "fieldset" => "HTMLFieldSetElement",
        "ul" => "HTMLUListElement",
        "ol" => "HTMLOListElement",
        "li" => "HTMLLIElement",
        "label" => "HTMLLabelElement",
        "img" => "HTMLImageElement",
        "table" => "HTMLTableElement",
        "section" | "header" | "footer" | "main" | "nav" | "aside" | "article" | "strong"
        | "em" | "small" | "figure" | "figcaption" => "HTMLElement",
        _ => return None,
    })
}

/// A doc comment: on one line when it fits, otherwise one sentence after
/// another, filled to 80 columns.
fn doc_comment(printer: &mut Printer, indent: usize, docs: &[String]) {
    let docs: Vec<String> = docs.iter().map(|d| d.replace("*/", "*\\/")).collect();
    if let [only] = docs.as_slice() {
        let line = format!("/** {only} */");
        if indent * 2 + line.chars().count() <= 80 {
            printer.line(indent, &line);
            return;
        }
    }
    let room = 80usize.saturating_sub(indent * 2 + 3).max(20);
    printer.line(indent, "/**");
    for (i, doc) in docs.iter().enumerate() {
        if i > 0 {
            printer.line(indent, " *");
        }
        let mut line = String::new();
        for word in doc.split_whitespace() {
            if !line.is_empty() && line.chars().count() + 1 + word.chars().count() > room {
                printer.line(indent, &format!(" * {line}"));
                line.clear();
            }
            if !line.is_empty() {
                line.push(' ');
            }
            line.push_str(word);
        }
        printer.line(indent, &format!(" * {line}"));
    }
    printer.line(indent, " */");
}

struct Exporter<'a> {
    snapshot: &'a ExportSnapshot,
    options: &'a ExportOptions,
    mapper: &'a dyn ClassMapper,
    artboard: &'a Artboard,
    library: &'a Library,
    modes: BTreeMap<CollectionId, ModeId>,
    children: BTreeMap<Option<NodeId>, Vec<&'a Node>>,
    exported: Vec<&'a Node>,
    omitted: Vec<OmittedNode>,
    bindings: Vec<BindingRef>,
    used: BTreeMap<ComponentId, Vec<InstanceUse>>,
    assets: BTreeSet<AssetId>,
    /// Alt text of the first image that shows each asset, used as the
    /// `<title>` of an exported SVG.
    asset_titles: BTreeMap<AssetId, String>,
    families: BTreeSet<String>,
    unverified: Vec<String>,
    lossy: Vec<String>,
    /// What the prototype adds: callbacks, state, refs and effects.
    wiring: Wiring,
    /// The DOM interface of each scroll target's element, once built;
    /// `None` for a component, which gets a callback ref.
    ref_types: BTreeMap<NodeId, Option<&'static str>>,
}

impl<'a> Exporter<'a> {
    fn new(
        snapshot: &'a ExportSnapshot,
        input: &'a ExportInput,
        options: &'a ExportOptions,
        mapper: &'a dyn ClassMapper,
        artboard: &'a Artboard,
    ) -> Self {
        let mut modes = artboard.modes.clone();
        if let Some(chosen) = input.modes.first() {
            modes.extend(chosen.iter().map(|(c, m)| (c.clone(), m.clone())));
        }
        let mut children: BTreeMap<Option<NodeId>, Vec<&'a Node>> = BTreeMap::new();
        for node in snapshot
            .nodes
            .iter()
            .filter(|n| n.artboard_id == artboard.id)
        {
            children
                .entry(node.parent_id.clone())
                .or_default()
                .push(node);
        }
        for list in children.values_mut() {
            list.sort_by(|a, b| {
                a.order
                    .as_bytes()
                    .cmp(b.order.as_bytes())
                    .then_with(|| a.id.cmp(&b.id))
            });
        }
        Self {
            snapshot,
            options,
            mapper,
            artboard,
            library: &snapshot.library,
            modes,
            children,
            exported: Vec::new(),
            omitted: Vec::new(),
            bindings: Vec::new(),
            used: BTreeMap::new(),
            assets: BTreeSet::new(),
            asset_titles: BTreeMap::new(),
            families: BTreeSet::new(),
            unverified: Vec::new(),
            lossy: Vec::new(),
            wiring: Wiring::default(),
            ref_types: BTreeMap::new(),
        }
    }

    /// Works out what the prototype adds to an export of `roots`.
    fn wire(&mut self, roots: &[&'a Node], fixed_roots: bool) {
        let wiring = interactions::wire(self.snapshot, roots, &self.children, fixed_roots);
        for note in &wiring.lossy {
            self.note_lossy(note.clone());
        }
        for note in &wiring.unverified {
            self.note_unverified(note.clone());
        }
        self.wiring = wiring;
    }

    fn note_lossy(&mut self, note: String) {
        if !self.lossy.contains(&note) {
            self.lossy.push(note);
        }
    }

    fn note_unverified(&mut self, note: String) {
        if !self.unverified.contains(&note) {
            self.unverified.push(note);
        }
    }

    fn kids(&self, parent: Option<&NodeId>) -> Vec<&'a Node> {
        self.children
            .get(&parent.cloned())
            .cloned()
            .unwrap_or_default()
    }

    fn definition(&self, id: &ComponentId) -> Option<&'a ComponentDefinition> {
        self.library.components.iter().find(|c| c.id == *id)
    }

    fn is_absolute(node: &Node) -> bool {
        node.props.iter().any(|(key, value)| {
            key.base() == "position"
                && matches!(value, PropValue::String(s) if s.value == "absolute")
        })
    }

    /// Builds the element for a layer and its visible descendants.
    fn build(&mut self, node: &'a Node, in_instance: bool, depth: usize) -> Option<Child> {
        // A layer an interaction shows or hides is rendered while its state
        // says so, even when the design hides it at first.
        let shown_while = self.wiring.visibility.get(&node.id).cloned();
        if !node.visible && shown_while.is_none() {
            self.omitted.push(OmittedNode {
                node_id: node.id.clone(),
                name: node.name.clone(),
                reason: "hidden".to_owned(),
            });
            return None;
        }
        if depth > 256 {
            self.note_lossy(format!(
                "Layers nested deeper than 256 levels under {} were left out.",
                quote(&node.name)
            ));
            return None;
        }
        let kids = self.kids(Some(&node.id));
        let has_absolute_children = kids.iter().any(|k| k.visible && Self::is_absolute(k));
        let mapped = self.mapper.node_classes(
            node,
            &MapContext {
                library: self.library,
                has_absolute_children,
            },
        );
        for note in mapped.notes {
            self.note_lossy(note);
        }
        for (property, variable_id) in mapped.bindings {
            let var = self.library.variables.iter().find(|v| v.id == variable_id);
            self.bindings.push(BindingRef {
                node_id: node.id.clone(),
                property,
                variable_name: var.map(|v| v.name.clone()),
                css_name: var.map(|v| v.css_name.clone()),
                variable_id,
            });
        }
        self.collect_family(node);
        let classes = mapped.classes;
        let mut attrs = Vec::new();
        let tag_prop = string_prop(node, "tag");
        if let Some(tag) = tag_prop
            && !ALLOWED_TAGS.contains(&tag)
        {
            self.note_lossy(format!(
                "Layer {} names an unsupported element <{tag}>; it was exported as a div.",
                quote(&node.name)
            ));
        }
        let tag_prop = tag_prop.filter(|t| ALLOWED_TAGS.contains(t));
        if let Some(label) = string_prop(node, "ariaLabel") {
            attrs.push(Attr::str("aria-label", label));
        }
        attrs.extend(self.wiring.handler_attrs(&node.id));
        self.exported.push(node);

        let element = match node.kind {
            NodeKind::Text => {
                let content = self.text_content(node);
                if tag_prop.is_none()
                    && classes.is_empty()
                    && attrs.is_empty()
                    && in_instance
                    && kids.is_empty()
                    && shown_while.is_none()
                    && !self.wiring.refs.contains_key(&node.id)
                {
                    return Some(Child::Text {
                        text: content,
                        node: Some(node.id.clone()),
                    });
                }
                let tag = tag_prop.unwrap_or(if in_instance { "span" } else { "p" });
                let mut children = Vec::new();
                if !content.is_empty() {
                    children.push(Child::Text {
                        text: content,
                        node: None,
                    });
                }
                children.extend(self.build_children(&kids, false, depth));
                self.element(node, tag, attrs, classes, children)
            }
            NodeKind::Image => {
                let asset_id = string_prop(node, "assetId").and_then(|id| AssetId::parse(id).ok());
                let asset = asset_id
                    .as_ref()
                    .and_then(|id| self.library.assets.iter().find(|a| a.id == *id));
                let Some(asset) = asset else {
                    self.omitted.push(OmittedNode {
                        node_id: node.id.clone(),
                        name: node.name.clone(),
                        reason: "image asset is missing".to_owned(),
                    });
                    self.exported.pop();
                    self.note_lossy(format!(
                        "Image {} has no asset in the project and was left out.",
                        quote(&node.name)
                    ));
                    return None;
                };
                self.assets.insert(asset.id.clone());
                let alt = string_prop(node, "alt").or_else(|| string_prop(node, "ariaLabel"));
                attrs.retain(|a| a.name != "aria-label");
                let mut img = vec![Attr::str(
                    "src",
                    format!("/assets/{}", asset_file_name(asset)),
                )];
                match alt {
                    Some(alt) => {
                        self.asset_titles
                            .entry(asset.id.clone())
                            .or_insert_with(|| alt.to_owned());
                        img.push(Attr::str("alt", alt));
                    }
                    None => {
                        img.push(Attr::str("alt", ""));
                        self.note_unverified(format!(
                            "Image {} has no alt text, so it is exported as decorative; add alt text if it carries meaning.",
                            quote(&node.name)
                        ));
                    }
                }
                if let (Some(w), Some(h)) = (asset.width, asset.height) {
                    img.push(Attr {
                        name: "width".to_owned(),
                        value: AttrValue::Expr(w.to_string()),
                    });
                    img.push(Attr {
                        name: "height".to_owned(),
                        value: AttrValue::Expr(h.to_string()),
                    });
                }
                img.extend(attrs);
                self.element(node, "img", img, classes, Vec::new())
            }
            NodeKind::Shape => {
                attrs.push(Attr::str("aria-hidden", "true"));
                let children = self.build_children(&kids, false, depth);
                self.element(node, tag_prop.unwrap_or("div"), attrs, classes, children)
            }
            NodeKind::Instance => self.instance(node, &kids, attrs, classes, depth),
            NodeKind::Frame | NodeKind::Group => {
                let tag = tag_prop.unwrap_or("div");
                if tag == "form" {
                    self.note_unverified(format!(
                        "Form {} has no submit handler or validation; connect it to your app.",
                        quote(&node.name)
                    ));
                }
                let children = self.build_children(&kids, false, depth);
                self.element(node, tag, attrs, classes, children)
            }
        };
        let child = Child::Element(element);
        Some(match shown_while {
            Some(condition) => Child::Conditional {
                condition,
                child: Box::new(child),
            },
            None => child,
        })
    }

    fn build_children(&mut self, kids: &[&'a Node], in_instance: bool, depth: usize) -> Vec<Child> {
        kids.iter()
            .filter_map(|kid| self.build(kid, in_instance, depth + 1))
            .collect()
    }

    fn element(
        &mut self,
        node: &Node,
        tag: &str,
        mut attrs: Vec<Attr>,
        classes: Vec<String>,
        children: Vec<Child>,
    ) -> Element {
        if let Some(name) = self.wiring.refs.get(&node.id) {
            let interface = dom_interface(tag);
            let value = match interface {
                Some(_) => AttrValue::Expr(name.clone()),
                None => AttrValue::Arrow {
                    params: "element".to_owned(),
                    statements: vec![format!("{name}.current = element")],
                    block: true,
                },
            };
            attrs.insert(
                0,
                Attr {
                    name: "ref".to_owned(),
                    value,
                },
            );
            self.ref_types.insert(node.id.clone(), interface);
        }
        if !classes.is_empty() {
            attrs.push(Attr::str("className", classes.join(" ")));
        }
        Element {
            node: Some(node.id.clone()),
            tag: tag.to_owned(),
            attrs,
            children,
        }
    }

    fn text_content(&mut self, node: &Node) -> String {
        match node.props.get(&PropKey::new("content")) {
            Some(PropValue::String(s)) => s.value.clone(),
            Some(PropValue::Token(token)) => {
                let resolved = theme::resolve(self.library, &token.variable_id, &self.modes);
                match resolved {
                    Some(VariableValue::String(s)) => {
                        self.note_lossy(format!(
                            "Text {} is bound to a token and was exported as its current value.",
                            quote(&node.name)
                        ));
                        s.value.clone()
                    }
                    _ => {
                        self.note_lossy(format!(
                            "Text {} is bound to a token with no text value; it was exported empty.",
                            quote(&node.name)
                        ));
                        String::new()
                    }
                }
            }
            _ => String::new(),
        }
    }

    fn collect_family(&mut self, node: &Node) {
        match node.props.get(&PropKey::new("fontFamily")) {
            Some(PropValue::String(s)) => {
                if let Some(family) = primary_family(&s.value) {
                    self.families.insert(family);
                }
            }
            Some(PropValue::Token(token)) => {
                if let Some(VariableValue::FontFamily(s) | VariableValue::String(s)) =
                    theme::resolve(self.library, &token.variable_id, &self.modes)
                    && let Some(family) = primary_family(&s.value)
                {
                    self.families.insert(family);
                }
            }
            _ => {}
        }
    }

    fn instance(
        &mut self,
        node: &'a Node,
        kids: &[&'a Node],
        mut attrs: Vec<Attr>,
        classes: Vec<String>,
        depth: usize,
    ) -> Element {
        let data = node.instance.as_ref();
        let def = data.and_then(|d| self.definition(&d.component_id));
        let (Some(data), Some(def)) = (data, def) else {
            self.note_lossy(format!(
                "Instance {} links to a component that is not in the library; it was exported as a plain div.",
                quote(&node.name)
            ));
            let children = self.build_children(kids, false, depth);
            return self.element(node, "div", attrs, classes, children);
        };
        if !is_component_name(&def.name) {
            self.note_lossy(format!(
                "Component {} has a name that is not a valid JSX name; its instances were exported as divs.",
                quote(&def.name)
            ));
            let children = self.build_children(kids, false, depth);
            return self.element(node, "div", attrs, classes, children);
        }
        let mut usage = InstanceUse {
            node_name: node.name.clone(),
            ..InstanceUse::default()
        };
        let mut own = Vec::new();
        for axis in &def.variants {
            let Some(option) = data.variants.get(&axis.name) else {
                continue;
            };
            if !axis.options.iter().any(|o| o.name == *option) {
                self.note_lossy(format!(
                    "{} {} picks {} \u{201c}{option}\u{201d}, which {} does not define; it was left out.",
                    def.name,
                    quote(&node.name),
                    axis.name,
                    def.name
                ));
                continue;
            }
            usage.variants.insert(axis.name.clone(), option.clone());
            if *option != axis.default_option {
                own.push(Attr::str(axis.name.clone(), option.clone()));
            }
        }
        for name in data.variants.keys() {
            if !def.variants.iter().any(|a| a.name == *name) {
                self.note_lossy(format!(
                    "{} {} sets an unknown variant axis {name}; it was left out.",
                    def.name,
                    quote(&node.name)
                ));
            }
        }
        for property in &def.properties {
            match data.props.get(&property.name) {
                Some(value) => {
                    usage.props.push(property.name.clone());
                    if property.default_value.as_ref() == Some(value) {
                        continue;
                    }
                    if matches!(
                        property.name.as_str(),
                        "key" | "ref" | "className" | "children"
                    ) {
                        continue;
                    }
                    let value = match value {
                        ScalarValue::Bool(true) => AttrValue::Flag,
                        ScalarValue::Bool(false) => AttrValue::Expr("false".to_owned()),
                        ScalarValue::Number(n) => AttrValue::Expr(fmt_num(*n)),
                        ScalarValue::String(s) => AttrValue::Str(s.clone()),
                    };
                    own.push(Attr {
                        name: property.name.clone(),
                        value,
                    });
                }
                None => {
                    if property.required && property.default_value.is_none() {
                        self.note_unverified(format!(
                            "{} {} is missing its required property {}.",
                            def.name,
                            quote(&node.name),
                            property.name
                        ));
                    }
                }
            }
        }
        for name in data.props.keys() {
            if !def.properties.iter().any(|p| p.name == *name) {
                self.note_lossy(format!(
                    "{} {} sets {name}, which {} does not declare; it was left out.",
                    def.name,
                    quote(&node.name),
                    def.name
                ));
            }
        }
        if def.name == "Button"
            && !own.iter().any(|a| a.name == "label")
            && !attrs.iter().any(|a| a.name == "aria-label")
            && kids.iter().all(|k| !k.visible)
            && !data.props.contains_key("label")
            && def
                .properties
                .iter()
                .any(|p| p.name == "label" && p.default_value.is_none())
        {
            self.note_unverified(format!(
                "Button {} has no visible label or accessible name.",
                quote(&node.name)
            ));
        }
        self.used.entry(def.id.clone()).or_default().push(usage);

        // Slots: plain children fill the default slot, named slots become props.
        let mut default_kids = Vec::new();
        let mut named: BTreeMap<String, Vec<&'a Node>> = BTreeMap::new();
        for kid in kids {
            match kid.slot.as_deref() {
                None => default_kids.push(*kid),
                Some(slot) if slot == DEFAULT_SLOT => default_kids.push(*kid),
                Some(slot) => {
                    if !def.slots.iter().any(|s| s.name == slot) {
                        self.note_lossy(format!(
                            "{} {} fills an undeclared slot {slot}.",
                            def.name,
                            quote(&node.name)
                        ));
                    }
                    named.entry(slot.to_owned()).or_default().push(*kid);
                }
            }
        }
        for (slot, slot_kids) in named {
            let children = self.build_children(&slot_kids, true, depth);
            if !children.is_empty() {
                own.push(Attr {
                    name: slot,
                    value: AttrValue::Jsx(children),
                });
            }
        }
        // Values a prototype changes come from state.
        for (name, value) in self.wiring.values_for(&node.id) {
            let bound = AttrValue::Expr(value);
            let at = own.iter().position(|a| a.name == name);
            match at {
                Some(at) => own[at].value = bound,
                None => own.push(Attr { name, value: bound }),
            }
        }
        let children = self.build_children(&default_kids, true, depth);
        own.append(&mut attrs);
        self.element(node, &def.name, own, classes, children)
    }

    fn checks_notes(&self) -> Vec<String> {
        let Some(checks) = &self.snapshot.checks else {
            return vec![
                "No check results were recorded for this version, so nothing about it is verified."
                    .to_owned(),
            ];
        };
        let mut notes = Vec::new();
        for (family, status) in [
            ("structure", &checks.structure),
            ("component and Tailwind lint", &checks.shadcn),
            ("rendered (visual)", &checks.visual),
        ] {
            match status {
                CheckStatus::Passed | CheckStatus::Skipped(_) => {}
                CheckStatus::Failed(failed) => notes.push(format!(
                    "The {family} check failed with {} open findings on this version.",
                    failed.issue_count
                )),
                CheckStatus::Pending => notes.push(format!(
                    "The {family} check had not finished when this was exported."
                )),
                CheckStatus::Unavailable(not_run) => notes.push(format!(
                    "The {family} check could not run ({}), so it is not verified.",
                    not_run.reason
                )),
            }
        }
        notes
    }

    fn state_notes(&mut self) {
        const CSS_STATES: &[&str] = &[
            "rest",
            "default",
            "hover",
            "focus",
            "focus-visible",
            "pressed",
            "active",
            "disabled",
        ];
        let ids: Vec<ComponentId> = self.used.keys().cloned().collect();
        for id in ids {
            let Some(def) = self.definition(&id) else {
                continue;
            };
            let states: Vec<&str> = def
                .states
                .iter()
                .map(String::as_str)
                .filter(|s| !CSS_STATES.contains(s))
                .collect();
            if !states.is_empty() {
                self.note_unverified(format!(
                    "{} has states that need real app logic: {}.",
                    def.name,
                    states.join(", ")
                ));
            }
        }
    }

    fn open_issues(&self, components: &BTreeSet<ComponentId>, whole_artboard: bool) -> Vec<Issue> {
        let nodes: BTreeSet<&NodeId> = self.exported.iter().map(|n| &n.id).collect();
        self.snapshot
            .issues
            .iter()
            .filter(|issue| matches!(issue.status, IssueStatus::Open | IssueStatus::Stale))
            .filter(|issue| match (&issue.node_id, &issue.artboard_id) {
                (Some(node), _) => nodes.contains(node),
                (None, Some(artboard)) => whole_artboard && *artboard == self.artboard.id,
                (None, None) => issue
                    .component_id
                    .as_ref()
                    .is_some_and(|c| components.contains(c)),
            })
            .cloned()
            .collect()
    }

    fn fonts(&mut self, files: &mut Vec<ExportFile>) -> (Vec<theme::FontFace>, Vec<String>) {
        // Families named by font tokens and type styles count too, because
        // the theme carries all of them.
        for var in &self.library.variables {
            for value in var.values.values() {
                match value {
                    VariableValue::FontFamily(s) => {
                        if let Some(family) = primary_family(&s.value) {
                            self.families.insert(family);
                        }
                    }
                    VariableValue::Typography(t) => {
                        if let PropValue::String(s) = &t.font_family
                            && let Some(family) = primary_family(&s.value)
                        {
                            self.families.insert(family);
                        }
                    }
                    _ => {}
                }
            }
        }
        let mut faces = Vec::new();
        let mut missing = Vec::new();
        let squash = |s: &str| {
            s.chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .collect::<String>()
                .to_ascii_lowercase()
        };
        for family in &self.families {
            if SYSTEM_FONTS.contains(&family.to_ascii_lowercase().as_str()) {
                continue;
            }
            let wanted = squash(family);
            let font = self
                .library
                .assets
                .iter()
                .find(|a| a.kind == AssetKind::Font && squash(&a.name).starts_with(&wanted));
            match font {
                Some(asset) if asset.license == AssetLicense::Redistributable => {
                    let file = asset_file_name(asset);
                    let format = match asset_extension(asset).as_str() {
                        "woff2" => Some("woff2"),
                        "woff" => Some("woff"),
                        "ttf" => Some("truetype"),
                        "otf" => Some("opentype"),
                        _ => None,
                    };
                    faces.push(theme::FontFace {
                        family: family.clone(),
                        url: format!("/fonts/{file}"),
                        format,
                    });
                    files.push(self.binary_file(asset, &format!("public/fonts/{file}")));
                }
                Some(asset) => {
                    let why = match asset.license {
                        AssetLicense::Restricted => "its license does not allow embedding",
                        _ => "its license is unknown",
                    };
                    let fallback = asset
                        .fallback_family
                        .as_deref()
                        .map(|f| format!("; the project falls back to {f}"))
                        .unwrap_or_default();
                    missing.push(format!("{family}: not embedded because {why}{fallback}."));
                }
                None => missing.push(format!(
                    "{family}: the project has no font file for it; install it or let the browser fall back."
                )),
            }
        }
        (faces, missing)
    }

    fn binary_file(&self, asset: &Asset, path: &str) -> ExportFile {
        if let Some(text) = self.snapshot.asset_text.get(&asset.id) {
            if asset.mime == "image/svg+xml" {
                let title = self
                    .asset_titles
                    .get(&asset.id)
                    .cloned()
                    .unwrap_or_else(|| {
                        let stem = asset
                            .name
                            .rsplit_once('.')
                            .map_or(asset.name.as_str(), |(stem, _)| stem);
                        stem.replace(['-', '_'], " ").trim().to_owned()
                    });
                return text_file(path, svg_with_title(text, &title));
            }
            return text_file(path, text.clone());
        }
        ExportFile {
            path: path.to_owned(),
            bytes: asset.bytes,
            sha256: asset.sha256.clone(),
            url: Some(format!(
                "{}/{}",
                self.options.asset_base_url.trim_end_matches('/'),
                asset.id.as_str()
            )),
            contents: None,
        }
    }

    fn header(&self, printer: &mut Printer, title: &str) {
        let project = self.snapshot.project.name.replace('\n', " ");
        printer.line(
            0,
            &format!("// {title}, exported from the Delight project \"{project}\"."),
        );
        match &self.snapshot.checkpoint {
            Some(cp) => printer.line(
                0,
                &format!("// Version: checkpoint \"{}\".", cp.name.replace('\n', " ")),
            ),
            None => printer.line(
                0,
                &format!(
                    "// Version: current, artboard revision {}.",
                    self.artboard.revision
                ),
            ),
        }
        printer.line(
            0,
            &format!("// {REPORT_PATH} maps every element here to its design layer."),
        );
    }

    fn imports(printer: &mut Printer, imports: &BTreeMap<String, BTreeSet<String>>) {
        for (path, names) in imports {
            let names: Vec<&str> = names.iter().map(String::as_str).collect();
            let one_line = format!("import {{ {} }} from \"{path}\";", names.join(", "));
            if one_line.chars().count() <= 80 {
                printer.line(0, &one_line);
                continue;
            }
            printer.line(0, "import {");
            for name in names {
                printer.line(1, &format!("{name},"));
            }
            printer.line(0, &format!("}} from \"{path}\";"));
        }
    }

    fn function_name(
        &self,
        name: &str,
        fallback: &str,
        imports: &BTreeMap<String, BTreeSet<String>>,
    ) -> String {
        let mut base = pascal_case(name, fallback);
        let taken = |n: &str| imports.values().any(|names| names.contains(n));
        if taken(&base) {
            base.push_str(fallback);
        }
        let mut candidate = base.clone();
        let mut n = 2;
        while taken(&candidate) {
            candidate = format!("{base}{n}");
            n += 1;
        }
        candidate
    }

    fn print_component(
        &self,
        name: &str,
        title: &str,
        imports: &BTreeMap<String, BTreeSet<String>>,
        root: &Child,
    ) -> (String, Vec<jsx::Location>) {
        let mut printer = Printer::new();
        self.header(&mut printer, title);
        let mut imports = imports.clone();
        let hooks = self.wiring.hooks();
        if !hooks.is_empty() {
            imports.entry("react".to_owned()).or_default().extend(hooks);
        }
        if !imports.is_empty() {
            printer.line(0, "");
            Self::imports(&mut printer, &imports);
        }
        printer.line(0, "");
        self.signature(&mut printer, name, &imports);
        if self.hooks_body(&mut printer) {
            printer.line(0, "");
        }
        printer.line(1, "return (");
        printer.child(root, 2);
        printer.line(1, ");");
        printer.line(0, "}");
        printer.line(0, "");
        printer.line(0, &format!("export default {name};"));
        printer.finish()
    }

    /// The component's props type, when the prototype gives it callbacks,
    /// and its first line.
    fn signature(
        &self,
        printer: &mut Printer,
        name: &str,
        imports: &BTreeMap<String, BTreeSet<String>>,
    ) {
        let callbacks = &self.wiring.callbacks;
        if callbacks.is_empty() {
            printer.line(0, &format!("export function {name}() {{"));
            return;
        }
        let taken = |n: &str| imports.values().any(|names| names.contains(n));
        let mut props = format!("{name}Props");
        let mut n = 2;
        while taken(&props) {
            props = format!("{name}Props{n}");
            n += 1;
        }
        printer.line(0, &format!("export interface {props} {{"));
        for callback in callbacks {
            doc_comment(printer, 1, &callback.docs);
            let signature = if callback.active {
                "(active: boolean) => void"
            } else {
                "() => void"
            };
            printer.line(1, &format!("{}?: {signature};", callback.name));
        }
        printer.line(0, "}");
        printer.line(0, "");
        let params: Vec<&str> = callbacks.iter().map(|c| c.name.as_str()).collect();
        let one_line = format!(
            "export function {name}({{ {} }}: {props}) {{",
            params.join(", ")
        );
        if one_line.chars().count() <= 80 {
            printer.line(0, &one_line);
            return;
        }
        printer.line(0, &format!("export function {name}({{"));
        for param in params {
            printer.line(1, &format!("{param},"));
        }
        printer.line(0, &format!("}}: {props}) {{"));
    }

    /// The state, refs and effects the prototype needs, at the top of the
    /// component. Whether it wrote anything.
    fn hooks_body(&self, printer: &mut Printer) -> bool {
        let wiring = &self.wiring;
        if wiring.hooks().is_empty() {
            return false;
        }
        for state in &wiring.states {
            let type_arg = state
                .type_arg
                .as_ref()
                .map(|t| format!("<{t}>"))
                .unwrap_or_default();
            printer.line(
                1,
                &format!(
                    "const [{}, {}] = useState{type_arg}({});",
                    state.value, state.setter, state.initial
                ),
            );
        }
        let mut refs: Vec<(&NodeId, &String)> = wiring.refs.iter().collect();
        refs.sort_by(|a, b| a.1.cmp(b.1));
        for (node, name) in refs {
            let declaration = match self.ref_types.get(node) {
                Some(Some(interface)) => format!("useRef<{interface}>(null)"),
                _ => "useRef<HTMLElement | null>(null)".to_owned(),
            };
            printer.line(1, &format!("const {name} = {declaration};"));
        }
        let deps = |uses: &[String]| format!("}}, [{}]);", uses.join(", "));
        if !wiring.keys.is_empty() {
            if !wiring.states.is_empty() || !wiring.refs.is_empty() {
                printer.line(0, "");
            }
            printer.line(1, "useEffect(() => {");
            if wiring.key_typing_guard {
                printer.line(2, "function isTyping(event: KeyboardEvent) {");
                printer.line(3, "const target = event.target;");
                printer.line(3, "return (");
                printer.line(4, "target instanceof HTMLElement &&");
                printer.line(
                    4,
                    "(target.isContentEditable || target.matches(\"input, textarea, select\"))",
                );
                printer.line(3, ");");
                printer.line(2, "}");
            }
            printer.line(2, "function handleKeyDown(event: KeyboardEvent) {");
            for key in &wiring.keys {
                printer.line(3, &format!("if ({}) {{", key.condition));
                if key.prevent_default {
                    printer.line(4, "event.preventDefault();");
                }
                for statement in &key.statements {
                    printer.line(4, &format!("{statement};"));
                }
                printer.line(3, "}");
            }
            printer.line(2, "}");
            printer.line(2, "window.addEventListener(\"keydown\", handleKeyDown);");
            printer.line(
                2,
                "return () => window.removeEventListener(\"keydown\", handleKeyDown);",
            );
            printer.line(1, &deps(wiring.key_uses.as_slice()));
        }
        for (i, delay) in wiring.delays.iter().enumerate() {
            if i > 0
                || !wiring.keys.is_empty()
                || !wiring.states.is_empty()
                || !wiring.refs.is_empty()
            {
                printer.line(0, "");
            }
            printer.line(1, "useEffect(() => {");
            printer.line(2, "const timer = window.setTimeout(() => {");
            for statement in &delay.statements {
                printer.line(3, &format!("{statement};"));
            }
            printer.line(2, &format!("}}, {});", delay.delay_ms));
            printer.line(2, "return () => window.clearTimeout(timer);");
            printer.line(1, &deps(delay.uses.as_slice()));
        }
        true
    }

    fn react(mut self) -> Result<Export, ProtocolError> {
        let tops = self.kids(None);
        self.wire(&tops, false);
        let children = self.build_children(&tops, false, 0);
        let (mode_attrs, dark) = theme::root_mode_attributes(self.library, &self.modes);
        let has_var = |name: &str| {
            self.library.variables.iter().any(|v| {
                names::css_var_name(&v.css_name) == name && v.value_type == VariableType::Color
            })
        };
        let mut root_classes = vec!["min-h-full".to_owned(), "w-full".to_owned()];
        if has_var("background") {
            root_classes.push("bg-background".to_owned());
        }
        if has_var("foreground") {
            root_classes.push("text-foreground".to_owned());
        }
        if dark {
            root_classes.insert(0, "dark".to_owned());
        }
        if tops.iter().any(|n| n.visible && Self::is_absolute(n)) {
            root_classes.push("relative".to_owned());
        }
        let mut root_attrs: Vec<Attr> = mode_attrs
            .into_iter()
            .map(|(name, value)| Attr::str(name, value))
            .collect();
        root_attrs.push(Attr::str("className", root_classes.join(" ")));
        let root = Child::Element(Element {
            node: None,
            tag: "div".to_owned(),
            attrs: root_attrs,
            children,
        });

        let plan = components::plan(
            self.library,
            &self.used,
            self.options.existing.as_ref(),
            true,
        );
        let name = self.function_name(&self.artboard.name, "Screen", &plan.imports);
        let entry = format!("{ENTRY_DIR}/{name}.tsx");
        let (source, locations) = self.print_component(
            &name,
            &self.artboard.name.replace('\n', " "),
            &plan.imports,
            &root,
        );

        let mut files = vec![text_file(&entry, source)];
        for (path, contents) in &plan.files {
            files.push(text_file(path, contents.clone()));
        }
        let existing = self.options.existing.is_some();
        if plan.needs_utils && !existing {
            files.push(text_file(UTILS_PATH, UTILS_SOURCE.to_owned()));
        }
        for asset_id in self.assets.clone() {
            let Some(asset) = self.library.assets.iter().find(|a| a.id == asset_id) else {
                continue;
            };
            if asset.license == AssetLicense::Restricted {
                self.note_lossy(format!(
                    "Image {} may not be redistributed, so its file is not included; add your own at /assets/{}.",
                    quote(&asset.name),
                    asset_file_name(asset)
                ));
                continue;
            }
            files.push(
                self.binary_file(asset, &format!("public/assets/{}", asset_file_name(asset))),
            );
        }
        let (faces, missing_fonts) = self.fonts(&mut files);
        let (css, theme_notes) =
            theme::theme_css(self.library, &self.snapshot.project.name, &faces);
        files.push(text_file(THEME_PATH, css));
        for note in theme_notes {
            self.note_lossy(note);
        }

        let mut packages: BTreeSet<String> = ["react", "react-dom", "tailwindcss"]
            .into_iter()
            .map(str::to_owned)
            .collect();
        packages.extend(plan.packages.iter().cloned());
        if plan.needs_utils {
            packages.insert("clsx".to_owned());
            packages.insert("tailwind-merge".to_owned());
        }
        let mut setup = vec![
            "Copy the files into a React app built with Vite and Tailwind CSS v4.".to_owned(),
            "Map @/ to src/ in tsconfig.json paths and in the bundler's aliases.".to_owned(),
            format!(
                "Import {THEME_PATH} after tailwindcss in your main stylesheet: @import \"tailwindcss\"; then @import \"./delight/theme.css\";."
            ),
            "If the exported folders are gitignored, add @source lines for src/delight and src/components so Tailwind scans them.".to_owned(),
        ];
        if existing {
            setup.push(
                "Components matched to your codebase are imported from their existing paths; review the mismatches first."
                    .to_owned(),
            );
            if plan.needs_utils {
                setup.push("The written components import cn from @/lib/utils; keep yours or add one with clsx and tailwind-merge.".to_owned());
            }
        }
        let checks = self.checks_notes();
        self.state_notes();
        self.finish(FinishArgs {
            kind: ExportKind::React,
            node_id: None,
            entry,
            locations,
            files,
            plan,
            packages,
            setup,
            checks,
            missing_fonts,
            whole_artboard: true,
        })
    }

    fn tsx(mut self, node: &'a Node) -> Result<Export, ProtocolError> {
        self.wire(&[node], true);
        let Some(root) = self.build(node, false, 0) else {
            return Err(invalid(
                "That layer is hidden or has nothing to export.",
                "Show the layer, or export a visible one.",
            )
            .with_path("nodeId"));
        };
        let plan = components::plan(
            self.library,
            &self.used,
            self.options.existing.as_ref(),
            false,
        );
        let name = self.function_name(&node.name, "Layer", &plan.imports);
        let entry = format!("{ENTRY_DIR}/{name}.tsx");
        let (source, locations) =
            self.print_component(&name, &node.name.replace('\n', " "), &plan.imports, &root);
        let mut files = vec![text_file(&entry, source)];
        for asset_id in self.assets.clone() {
            if let Some(asset) = self.library.assets.iter().find(|a| a.id == asset_id)
                && asset.license != AssetLicense::Restricted
            {
                files.push(
                    self.binary_file(asset, &format!("public/assets/{}", asset_file_name(asset))),
                );
            }
        }
        let (_, missing_fonts) = {
            let mut scratch = Vec::new();
            self.fonts(&mut scratch)
        };
        let packages: BTreeSet<String> = ["react", "tailwindcss"]
            .into_iter()
            .map(str::to_owned)
            .collect();
        let setup = vec![
            "Paste the file into an app that already has these components and the project's theme; export React for the artboard to get them.".to_owned(),
        ];
        let checks = self.checks_notes();
        self.state_notes();
        self.finish(FinishArgs {
            kind: ExportKind::Tsx,
            node_id: Some(node.id.clone()),
            entry,
            locations,
            files,
            plan,
            packages,
            setup,
            checks,
            missing_fonts,
            whole_artboard: false,
        })
    }

    fn finish(mut self, args: FinishArgs) -> Result<Export, ProtocolError> {
        let FinishArgs {
            kind,
            node_id,
            entry,
            locations,
            mut files,
            plan,
            packages,
            setup,
            checks,
            missing_fonts,
            whole_artboard,
        } = args;
        if !self.omitted.is_empty() {
            let hidden: Vec<String> = self
                .omitted
                .iter()
                .filter(|o| o.reason == "hidden")
                .map(|o| quote(&o.name))
                .collect();
            if !hidden.is_empty() {
                self.note_lossy(format!(
                    "{} hidden {} left out: {}.",
                    hidden.len(),
                    if hidden.len() == 1 {
                        "layer was"
                    } else {
                        "layers were"
                    },
                    hidden.join(", ")
                ));
            }
        }
        let mut dependencies = Vec::new();
        for package in &packages {
            match KNOWN_VERSIONS
                .iter()
                .find(|(name, _)| *name == package.as_str())
            {
                Some((_, version)) => dependencies.push(format!("{package}@{version}")),
                None => {
                    dependencies.push(package.clone());
                    self.note_unverified(format!(
                        "{package} is imported by a component source but has no pinned version; pick one before installing."
                    ));
                }
            }
        }
        let mut unverified = plan.mismatches.clone();
        unverified.extend(checks.iter().cloned());
        unverified.extend(plan.unverified.iter().cloned());
        unverified.extend(self.unverified.iter().cloned());

        let exported_components: BTreeSet<ComponentId> =
            plan.refs.iter().map(|r| r.component_id.clone()).collect();
        let open_issues = self.open_issues(&exported_components, whole_artboard);

        let exported_ids: BTreeSet<&NodeId> = self.exported.iter().map(|n| &n.id).collect();
        let interactions: Vec<ExportInteraction> = self
            .wiring
            .interactions
            .iter()
            .filter(|i| exported_ids.contains(&i.node_id))
            .cloned()
            .collect();

        let mut node_refs: Vec<ExportNodeRef> = Vec::new();
        for location in locations {
            let Some(node) = self.exported.iter().find(|n| n.id == location.node) else {
                continue;
            };
            node_refs.push(ExportNodeRef {
                node_id: node.id.clone(),
                name: node.name.clone(),
                kind: node.kind,
                file: entry.clone(),
                line: location.line,
                column: location.column,
                element: location.element,
            });
        }

        let checkpoint = self.snapshot.checkpoint.as_ref().map(|cp| CheckpointRef {
            id: cp.id.clone(),
            name: cp.name.clone(),
        });
        let report = ExportReport {
            format: REPORT_FORMAT.to_owned(),
            project_id: self.snapshot.project.id.clone(),
            project_name: self.snapshot.project.name.clone(),
            kind,
            page_id: Some(self.artboard.page_id.clone()),
            artboard_id: Some(self.artboard.id.clone()),
            node_id,
            checkpoint,
            generation: self.snapshot.project.generation,
            document_revision: self.snapshot.project.document_revision,
            library_revision: self.library.revision,
            artboard_revision: Some(self.artboard.revision),
            entry: entry.clone(),
            modes: self.modes.clone(),
            node_refs: node_refs.clone(),
            interactions: interactions.clone(),
            omitted: self.omitted.clone(),
            components: plan.refs.clone(),
            bindings: self.bindings.clone(),
            mismatches: plan.mismatches.clone(),
            checks: self.snapshot.checks.clone(),
            unresolved_checks: checks,
            dependencies: dependencies.clone(),
            missing_fonts: missing_fonts.clone(),
            unverified: unverified.clone(),
            lossy: self.lossy.clone(),
            setup,
            open_issues: open_issues.iter().map(|i| i.id.clone()).collect(),
        };
        let compact = serde_json::to_string(&report).map_err(|error| {
            ProtocolError::new(
                ErrorCode::Internal,
                format!("Could not write the report: {error}"),
            )
        })?;
        files.push(text_file(REPORT_PATH, json::layout(&compact)));
        files.sort_by(|a, b| a.path.cmp(&b.path));
        files.dedup_by(|a, b| a.path == b.path);

        let output = ExportOutput {
            checkpoint_id: self.snapshot.checkpoint.as_ref().map(|cp| cp.id.clone()),
            files,
            manifest: ExportManifest {
                dependencies,
                components: exported_components.into_iter().collect(),
                missing_fonts,
                unverified,
                lossy: self.lossy.clone(),
                node_refs,
                interactions,
            },
            open_issues,
        };
        Ok(Export { output, report })
    }
}

struct FinishArgs {
    kind: ExportKind,
    node_id: Option<NodeId>,
    entry: String,
    locations: Vec<jsx::Location>,
    files: Vec<ExportFile>,
    plan: components::ComponentPlan,
    packages: BTreeSet<String>,
    setup: Vec<String>,
    checks: Vec<String>,
    missing_fonts: Vec<String>,
    whole_artboard: bool,
}
