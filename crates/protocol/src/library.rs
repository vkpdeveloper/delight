//! The project library: variables, collections and modes, component
//! definitions and assets. The project owns all of it, even when a specimen
//! page is deleted.

use crate::ids::{ArtboardId, AssetId, CollectionId, ComponentId, ModeId, Revision, VariableId};
use crate::model::ScalarValue;
use crate::props::{
    BoolValue, ColorValue, NumberValue, PropKey, PropValue, ShadowsValue, StringValue, TokenRef,
    VariableType,
};
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Mode {
    pub id: ModeId,
    pub name: String,
}

/// Variables that share a set of modes, for example `Color` (Light, Dark) or
/// `Density` (Comfortable, Compact).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct VariableCollection {
    pub id: CollectionId,
    pub name: String,
    pub modes: Vec<Mode>,
    pub default_mode_id: ModeId,
    pub order: String,
}

/// Where a variable sits in the token chain: primitive (`indigo.600`),
/// semantic (`action.primary`) or component (`button.primary.fill`).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum VariableTier {
    Primitive,
    Semantic,
    Component,
}

/// A typography style. Each field is a literal or a token binding.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Typography {
    pub font_family: PropValue,
    pub font_weight: PropValue,
    pub font_size: PropValue,
    pub line_height: PropValue,
    pub letter_spacing: PropValue,
}

/// A variable's value in one mode: a literal of the variable's type, or an
/// alias to another variable of the same type.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum VariableValue {
    Alias(TokenRef),
    Color(ColorValue),
    Dimension(NumberValue),
    Number(NumberValue),
    String(StringValue),
    Boolean(BoolValue),
    FontFamily(StringValue),
    FontWeight(NumberValue),
    Typography(Typography),
    Shadow(ShadowsValue),
}

/// A typed value per mode. Tokens are variables.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Variable {
    pub id: VariableId,
    pub collection_id: CollectionId,
    /// Dot path such as `indigo.600` or `action.primary`. Renaming keeps the
    /// ID and flags a changed public CSS name.
    pub name: String,
    #[serde(rename = "type")]
    pub value_type: VariableType,
    pub tier: VariableTier,
    /// Value per mode of the collection. Every mode has a value.
    pub values: BTreeMap<ModeId, VariableValue>,
    /// The public CSS custom property, such as `--primary` or
    /// `--button-primary-fill`.
    pub css_name: String,
    #[serde(default)]
    pub description: String,
    pub revision: Revision,
}

/// Where a component's source comes from.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ComponentSource {
    /// The registry item it came from, such as `@shadcn/button`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub registry_item: Option<String>,
    /// The interactive primitive library, such as `base-ui`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub foundation: Option<String>,
    /// The pinned upstream source version.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub pinned_version: Option<String>,
    /// Local edits since the pinned version.
    pub local_revision: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ComponentPropType {
    String,
    Number,
    Boolean,
    Enum,
}

/// A declared, typed component property such as `label` or `disabled`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ComponentProperty {
    pub name: String,
    #[serde(rename = "type")]
    pub prop_type: ComponentPropType,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub default_value: Option<ScalarValue>,
    #[serde(default)]
    pub required: bool,
    /// Allowed values when `type` is `enum`.
    #[serde(default)]
    pub options: Vec<String>,
    #[serde(default)]
    pub description: String,
}

/// One option of a variant axis, with its complete, statically detectable
/// Tailwind class string.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct VariantOption {
    pub name: String,
    pub classes: String,
}

/// A variant axis such as `variant` (primary, secondary, destructive, ghost)
/// or `size` (sm, default, lg, icon).
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct VariantAxis {
    pub name: String,
    pub options: Vec<VariantOption>,
    pub default_option: String,
}

/// The slot that children written plainly inside an instance fill.
pub const DEFAULT_SLOT: &str = "children";

/// A named slot, such as a leading icon.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct SlotDefinition {
    pub name: String,
    #[serde(default)]
    pub required: bool,
    /// Components allowed in the slot. Empty means any.
    #[serde(default)]
    pub allowed_components: Vec<ComponentId>,
}

/// Which instance properties page authors may override.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct OverrideRules {
    /// Keys an instance may set locally, such as `width` or `widthMode`.
    #[serde(default)]
    pub allowed: Vec<PropKey>,
    /// Keys reserved for variants, such as `fill`, `radius` and padding.
    /// Setting one locally is a `no-restyle` finding.
    #[serde(default)]
    pub reserved: Vec<PropKey>,
}

/// A component definition owned by the project.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ComponentDefinition {
    pub id: ComponentId,
    /// The JSX name agents write, such as `Button` or `CardHeader`.
    pub name: String,
    #[serde(default)]
    pub description: String,
    pub source: ComponentSource,
    #[serde(default)]
    pub properties: Vec<ComponentProperty>,
    #[serde(default)]
    pub variants: Vec<VariantAxis>,
    #[serde(default)]
    pub slots: Vec<SlotDefinition>,
    /// Example states shown in the specimen: rest, hover, focus-visible,
    /// pressed, disabled, loading.
    #[serde(default)]
    pub states: Vec<String>,
    /// Classes every instance gets before variant classes.
    #[serde(default)]
    pub base_classes: String,
    /// The component's TSX source, with project token references.
    pub tsx: String,
    pub override_rules: OverrideRules,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub specimen_artboard_id: Option<ArtboardId>,
    /// Protected definitions need a replacement before they can be deleted.
    #[serde(default)]
    pub protected: bool,
    pub revision: Revision,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum AssetKind {
    Image,
    Font,
}

/// Whether an asset may be embedded in exports and copies.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum AssetLicense {
    Redistributable,
    Restricted,
    Unknown,
}

/// An image or font, deduplicated by content hash.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Asset {
    pub id: AssetId,
    pub name: String,
    pub kind: AssetKind,
    pub mime: String,
    /// Lowercase hex SHA-256 of the content.
    pub sha256: String,
    pub bytes: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub width: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub height: Option<u32>,
    pub license: AssetLicense,
    /// For fonts that cannot be embedded, the family used instead.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback_family: Option<String>,
}

/// The whole library at one revision.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Library {
    pub revision: Revision,
    pub collections: Vec<VariableCollection>,
    pub variables: Vec<Variable>,
    pub components: Vec<ComponentDefinition>,
    pub assets: Vec<Asset>,
}
