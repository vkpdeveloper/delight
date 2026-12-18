//! The starter library a blank Delight project begins with.
//!
//! It holds a versioned set of shadcn/ui component definitions built on Base
//! UI primitives, and a default token set: primitives, shadcn's semantic
//! color tokens with Light and Dark modes, and a Density collection with
//! Comfortable and Compact modes. Everything is embedded in the binary from
//! `data/`, so a new project works offline, and opening a project never
//! fetches a replacement. Each component family records the registry item
//! and the pinned upstream version it came from, plus a hash of the shipped
//! source, so a maintainer can later review registry updates against the
//! pinned version without losing local styling or IDs.
//!
//! IDs are stable: every starter entity has the same ID in every project
//! (`cmp_starterButton`, `var_starterPrimary`, `col_starterColor`), which
//! keeps registry review and recovery simple. Every value is a contract type
//! from `delight-protocol`.

pub mod color;
mod components;
pub mod resolve;
mod tokens;
pub mod validate;

use delight_protocol::{
    ComponentDefinition, ComponentId, Library, Variable, VariableCollection, VariableId,
};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::BTreeMap;
use std::fmt::Write as _;
use std::sync::OnceLock;

pub use components::{BASE_UI, Family};
pub use resolve::{ModeSelection, ResolveError, resolve, resolve_color};
pub use validate::{Problem, class_problems, color_reference_problems, validate_library};

/// Library revision a fresh starter library carries. Each collection,
/// variable and component starts at revision 1 too.
pub const STARTER_REVISION: u64 = 1;

/// Background and foreground token pairs that must reach WCAG AA contrast
/// (4.5:1) in every color mode: each shadcn surface with its foreground,
/// muted text on every surface it appears on, inverted text in tooltips,
/// destructive text in menus and primary text in links.
pub const FOREGROUND_PAIRS: &[(&str, &str)] = &[
    ("background", "foreground"),
    ("card", "card-foreground"),
    ("popover", "popover-foreground"),
    ("primary", "primary-foreground"),
    ("secondary", "secondary-foreground"),
    ("muted", "muted-foreground"),
    ("accent", "accent-foreground"),
    ("destructive", "destructive-foreground"),
    ("background", "muted-foreground"),
    ("card", "muted-foreground"),
    ("popover", "muted-foreground"),
    ("accent", "muted-foreground"),
    ("foreground", "background"),
    ("background", "destructive"),
    ("popover", "destructive"),
    ("background", "primary"),
];

/// The minimum contrast ratio for normal text under WCAG 2.2 AA.
pub const MIN_TEXT_CONTRAST: f64 = 4.5;

/// The pinned versions the starter was built against.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct StarterManifest {
    /// The starter's own version. A project records it when it is created.
    pub starter_version: String,
    /// The component registry and the version every family is pinned to.
    pub registry: RegistryPin,
    /// The interactive primitive library.
    pub foundation: PackagePin,
    pub tailwind: PackagePin,
    /// Every npm package the component sources import, with its version.
    pub packages: BTreeMap<String, String>,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct RegistryPin {
    pub name: String,
    pub url: String,
    pub version: String,
    pub base_color: String,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PackagePin {
    pub name: String,
    pub version: String,
}

/// What a maintainer needs to review a registry update for one family
/// against the pinned version.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ReviewEntry {
    pub family: String,
    pub registry_item: String,
    pub pinned_version: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub foundation: Option<String>,
    pub file_name: String,
    pub components: Vec<ComponentId>,
    /// Lowercase hex SHA-256 of the source as shipped in this starter. A
    /// project definition whose source hashes differently has local edits.
    pub baseline_sha256: String,
}

/// A file every component source imports, such as `lib/utils.ts`.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct SupportFile {
    pub path: &'static str,
    pub contents: &'static str,
}

pub(crate) struct FamilySource {
    pub key: &'static str,
    pub json: &'static str,
    pub tsx: &'static str,
}

macro_rules! family {
    ($key:literal) => {
        FamilySource {
            key: $key,
            json: include_str!(concat!("../data/components/", $key, ".json")),
            tsx: include_str!(concat!("../data/components/", $key, ".tsx")),
        }
    };
}

/// Component families, in library order.
const FAMILIES: &[FamilySource] = &[
    family!("button"),
    family!("input"),
    family!("label"),
    family!("textarea"),
    family!("select"),
    family!("checkbox"),
    family!("radio-group"),
    family!("switch"),
    family!("card"),
    family!("dialog"),
    family!("dropdown-menu"),
    family!("tabs"),
    family!("tooltip"),
    family!("badge"),
    family!("avatar"),
    family!("separator"),
    family!("table"),
];

const MANIFEST_JSON: &str = include_str!("../data/manifest.json");
const TOKENS_JSON: &str = include_str!("../data/tokens.json");

const SUPPORT_FILES: &[SupportFile] = &[SupportFile {
    path: "lib/utils.ts",
    contents: include_str!("../data/lib/utils.ts"),
}];

struct Starter {
    manifest: StarterManifest,
    library: Library,
    families: Vec<Family>,
}

fn starter() -> &'static Starter {
    static STARTER: OnceLock<Starter> = OnceLock::new();
    STARTER.get_or_init(|| {
        build().unwrap_or_else(|error| panic!("the embedded starter data is invalid: {error}"))
    })
}

fn build() -> Result<Starter, String> {
    let manifest: StarterManifest = serde_json::from_str(MANIFEST_JSON)
        .map_err(|error| format!("data/manifest.json: {error}"))?;
    let tokens = tokens::build(TOKENS_JSON)?;
    let mut families = Vec::new();
    let mut definitions = Vec::new();
    for source in FAMILIES {
        let (family, parts) = components::build(source, &manifest.registry.version)?;
        families.push(family);
        definitions.extend(parts);
    }
    let library = Library {
        revision: STARTER_REVISION,
        collections: tokens.collections,
        variables: tokens.variables,
        components: definitions,
        assets: Vec::new(),
    };
    Ok(Starter {
        manifest,
        library,
        families,
    })
}

/// The pinned versions the starter was built against.
pub fn manifest() -> &'static StarterManifest {
    &starter().manifest
}

/// A fresh copy of the starter library for a new project.
pub fn library() -> Library {
    starter().library.clone()
}

/// The starter's variable collections: Primitives, Color and Density.
pub fn collections() -> &'static [VariableCollection] {
    &starter().library.collections
}

/// The starter's variables.
pub fn variables() -> &'static [Variable] {
    &starter().library.variables
}

/// The starter's component definitions, every part of every family.
pub fn components() -> &'static [ComponentDefinition] {
    &starter().library.components
}

/// The component families with their registry metadata and source.
pub fn families() -> &'static [Family] {
    &starter().families
}

/// A component definition by its JSX name, such as `Button` or `CardHeader`.
pub fn component(name: &str) -> Option<&'static ComponentDefinition> {
    components()
        .iter()
        .find(|definition| definition.name == name)
}

/// A variable by its name, such as `primary` or `neutral.950`.
pub fn variable(name: &str) -> Option<&'static Variable> {
    variables().iter().find(|variable| variable.name == name)
}

/// The ID a starter variable has in every project.
pub fn variable_id(name: &str) -> Option<VariableId> {
    variable(name).map(|variable| variable.id.clone())
}

/// Files the component sources import besides npm packages.
pub fn support_files() -> &'static [SupportFile] {
    SUPPORT_FILES
}

/// Registry review metadata, one entry per family.
pub fn review_entries() -> Vec<ReviewEntry> {
    let pinned_version = &manifest().registry.version;
    families()
        .iter()
        .map(|family| ReviewEntry {
            family: family.name.clone(),
            registry_item: family.registry_item.clone(),
            pinned_version: pinned_version.clone(),
            foundation: family.foundation.clone(),
            file_name: family.file_name.clone(),
            components: family.components.clone(),
            baseline_sha256: sha256_hex(family.source),
        })
        .collect()
}

/// Lowercase hex SHA-256 of a source text.
pub fn sha256_hex(text: &str) -> String {
    let digest = Sha256::digest(text.as_bytes());
    let mut hex = String::with_capacity(64);
    for byte in digest.iter() {
        let _ = write!(hex, "{byte:02x}");
    }
    hex
}
