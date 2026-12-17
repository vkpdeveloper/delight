//! Node properties: keys, values and the property registry.
//!
//! A node's visual state is a map from [`PropKey`] to [`PropValue`]. A key is
//! a registered property name, optionally prefixed with a responsive
//! breakpoint (`md:gap` applies from the `md` breakpoint up). A value is a
//! literal or a token binding. Properties are the unit of editing, binding,
//! overriding and conflict detection: two actors changing different keys of
//! one node never conflict.
//!
//! The registry in [`PROPERTIES`] says which value kind and which token types
//! each key accepts. The engine rejects anything else.

use crate::ids::VariableId;
use schemars::JsonSchema;
use serde::{Deserialize, Serialize};

/// A property key such as `gap`, `fill` or `md:paddingLeft`.
#[derive(
    Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize, JsonSchema,
)]
#[serde(transparent)]
pub struct PropKey(pub String);

/// Responsive breakpoints, Tailwind's defaults, in ascending order.
pub const BREAKPOINTS: [(&str, f64); 5] = [
    ("sm", 640.0),
    ("md", 768.0),
    ("lg", 1024.0),
    ("xl", 1280.0),
    ("2xl", 1536.0),
];

impl PropKey {
    pub fn new(key: impl Into<String>) -> Self {
        Self(key.into())
    }

    /// The breakpoint prefix, if any (`md` for `md:gap`).
    pub fn breakpoint(&self) -> Option<&str> {
        self.0.split_once(':').map(|(prefix, _)| prefix)
    }

    /// The key without its breakpoint prefix (`gap` for `md:gap`).
    pub fn base(&self) -> &str {
        self.0.split_once(':').map_or(&self.0, |(_, base)| base)
    }

    /// The registry entry for this key, if the key is valid.
    pub fn spec(&self) -> Option<&'static PropertySpec> {
        let spec = property_spec(self.base())?;
        match self.breakpoint() {
            None => Some(spec),
            Some(bp) if spec.responsive && BREAKPOINTS.iter().any(|(name, _)| *name == bp) => {
                Some(spec)
            }
            Some(_) => None,
        }
    }

    pub fn is_valid(&self) -> bool {
        self.spec().is_some()
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

/// Units for numeric values.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum Unit {
    /// A plain number (opacity, font weight, line height ratio, grid tracks).
    None,
    Px,
    Rem,
    Em,
    Percent,
    Deg,
    Ms,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct NumberValue {
    pub value: f64,
    pub unit: Unit,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct StringValue {
    pub value: String,
}

#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct BoolValue {
    pub value: bool,
}

/// A CSS color: `#rrggbb`, `#rrggbbaa` or `oklch(L C H / A)`.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ColorValue {
    pub value: String,
}

/// One box shadow. `color` is a CSS color. To use tokens, bind the whole
/// shadow to a `shadow` variable, or bind just its color with `colorToken`.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct Shadow {
    pub x: f64,
    pub y: f64,
    pub blur: f64,
    pub spread: f64,
    /// The literal color. When `color_token` is set, this is the fallback
    /// used where the variable can't be resolved, and writers keep it equal
    /// to the variable's value in its collection's default mode.
    pub color: String,
    /// Binds the color to a `color` variable, resolved per mode.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color_token: Option<TokenRef>,
    #[serde(default)]
    pub inset: bool,
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct ShadowsValue {
    pub value: Vec<Shadow>,
}

/// A binding to a variable by ID. The value resolves per mode.
#[derive(Clone, Debug, PartialEq, Eq, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub struct TokenRef {
    pub variable_id: VariableId,
}

/// A property value: a literal or a token binding.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize, JsonSchema)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PropValue {
    Number(NumberValue),
    String(StringValue),
    Bool(BoolValue),
    Color(ColorValue),
    Shadows(ShadowsValue),
    Token(TokenRef),
}

impl PropValue {
    pub fn kind(&self) -> ValueKind {
        match self {
            Self::Number(_) => ValueKind::Number,
            Self::String(_) => ValueKind::String,
            Self::Bool(_) => ValueKind::Bool,
            Self::Color(_) => ValueKind::Color,
            Self::Shadows(_) => ValueKind::Shadows,
            Self::Token(_) => ValueKind::Token,
        }
    }
}

/// The kind of a [`PropValue`].
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum ValueKind {
    Number,
    String,
    Bool,
    Color,
    Shadows,
    Token,
}

/// The type of a variable.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum VariableType {
    Color,
    Dimension,
    Number,
    String,
    Boolean,
    FontFamily,
    FontWeight,
    Typography,
    Shadow,
}

/// Which part of the inspector a property belongs to.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize, JsonSchema)]
#[serde(rename_all = "camelCase")]
pub enum PropGroup {
    Geometry,
    Layout,
    Appearance,
    Text,
    Image,
    Semantics,
}

/// A registered property.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PropertySpec {
    pub key: &'static str,
    pub group: PropGroup,
    /// The literal kind this key accepts. A token binding is accepted too
    /// when `tokens` is not empty.
    pub value: ValueKind,
    /// For string keys with a fixed set of values, the allowed values.
    pub allowed: &'static [&'static str],
    /// Variable types that may be bound to this key.
    pub tokens: &'static [VariableType],
    /// Whether the key may carry a breakpoint prefix.
    pub responsive: bool,
}

const fn prop(
    key: &'static str,
    group: PropGroup,
    value: ValueKind,
    allowed: &'static [&'static str],
    tokens: &'static [VariableType],
    responsive: bool,
) -> PropertySpec {
    PropertySpec {
        key,
        group,
        value,
        allowed,
        tokens,
        responsive,
    }
}

use PropGroup as G;
use ValueKind as K;
use VariableType as T;

const NONE: &[&str] = &[];
const NO_TOKENS: &[VariableType] = &[];
const DIM: &[VariableType] = &[T::Dimension];
const NUM: &[VariableType] = &[T::Number];
const COLOR: &[VariableType] = &[T::Color];

/// Every property a node may carry, in inspector order.
pub const PROPERTIES: &[PropertySpec] = &[
    // Geometry. `x` and `y` apply to absolutely positioned nodes.
    prop("x", G::Geometry, K::Number, NONE, NO_TOKENS, true),
    prop("y", G::Geometry, K::Number, NONE, NO_TOKENS, true),
    prop("width", G::Geometry, K::Number, NONE, DIM, true),
    prop("height", G::Geometry, K::Number, NONE, DIM, true),
    prop("minWidth", G::Geometry, K::Number, NONE, DIM, true),
    prop("maxWidth", G::Geometry, K::Number, NONE, DIM, true),
    prop("minHeight", G::Geometry, K::Number, NONE, DIM, true),
    prop("maxHeight", G::Geometry, K::Number, NONE, DIM, true),
    prop(
        "widthMode",
        G::Geometry,
        K::String,
        &["fixed", "hug", "fill"],
        NO_TOKENS,
        true,
    ),
    prop(
        "heightMode",
        G::Geometry,
        K::String,
        &["fixed", "hug", "fill"],
        NO_TOKENS,
        true,
    ),
    prop("rotation", G::Geometry, K::Number, NONE, NO_TOKENS, false),
    // Layout.
    prop(
        "position",
        G::Layout,
        K::String,
        &["flow", "absolute"],
        NO_TOKENS,
        true,
    ),
    prop(
        "layout",
        G::Layout,
        K::String,
        &["none", "flex", "grid"],
        NO_TOKENS,
        true,
    ),
    prop(
        "direction",
        G::Layout,
        K::String,
        &["row", "column"],
        NO_TOKENS,
        true,
    ),
    prop("wrap", G::Layout, K::Bool, NONE, NO_TOKENS, true),
    prop("gap", G::Layout, K::Number, NONE, DIM, true),
    prop("rowGap", G::Layout, K::Number, NONE, DIM, true),
    prop("columnGap", G::Layout, K::Number, NONE, DIM, true),
    prop("paddingTop", G::Layout, K::Number, NONE, DIM, true),
    prop("paddingRight", G::Layout, K::Number, NONE, DIM, true),
    prop("paddingBottom", G::Layout, K::Number, NONE, DIM, true),
    prop("paddingLeft", G::Layout, K::Number, NONE, DIM, true),
    prop(
        "alignItems",
        G::Layout,
        K::String,
        &["start", "center", "end", "stretch", "baseline"],
        NO_TOKENS,
        true,
    ),
    prop(
        "justifyContent",
        G::Layout,
        K::String,
        &["start", "center", "end", "between", "around", "evenly"],
        NO_TOKENS,
        true,
    ),
    prop("gridColumns", G::Layout, K::Number, NONE, NUM, true),
    prop("gridRows", G::Layout, K::Number, NONE, NUM, true),
    prop("clip", G::Layout, K::Bool, NONE, NO_TOKENS, false),
    // Appearance.
    prop("fill", G::Appearance, K::Color, NONE, COLOR, true),
    prop("stroke", G::Appearance, K::Color, NONE, COLOR, true),
    prop("strokeWidth", G::Appearance, K::Number, NONE, DIM, true),
    prop("radius", G::Appearance, K::Number, NONE, DIM, true),
    prop("opacity", G::Appearance, K::Number, NONE, NUM, true),
    prop(
        "shadow",
        G::Appearance,
        K::Shadows,
        NONE,
        &[T::Shadow],
        true,
    ),
    // Text.
    prop("content", G::Text, K::String, NONE, &[T::String], false),
    prop("color", G::Text, K::Color, NONE, COLOR, true),
    prop(
        "fontFamily",
        G::Text,
        K::String,
        NONE,
        &[T::FontFamily, T::String],
        false,
    ),
    prop(
        "fontWeight",
        G::Text,
        K::Number,
        NONE,
        &[T::FontWeight, T::Number],
        true,
    ),
    prop("fontSize", G::Text, K::Number, NONE, DIM, true),
    prop(
        "lineHeight",
        G::Text,
        K::Number,
        NONE,
        &[T::Number, T::Dimension],
        true,
    ),
    prop("letterSpacing", G::Text, K::Number, NONE, DIM, true),
    prop(
        "textAlign",
        G::Text,
        K::String,
        &["left", "center", "right", "justify"],
        NO_TOKENS,
        true,
    ),
    prop(
        "textWrap",
        G::Text,
        K::String,
        &["wrap", "nowrap", "balance", "truncate"],
        NO_TOKENS,
        true,
    ),
    prop("textStyle", G::Text, K::Token, NONE, &[T::Typography], true),
    // Images and shapes.
    prop("assetId", G::Image, K::String, NONE, NO_TOKENS, false),
    prop(
        "objectFit",
        G::Image,
        K::String,
        &["cover", "contain", "fill", "none"],
        NO_TOKENS,
        true,
    ),
    prop("objectPosition", G::Image, K::String, NONE, NO_TOKENS, true),
    prop(
        "shapeType",
        G::Image,
        K::String,
        &["rectangle", "ellipse", "line"],
        NO_TOKENS,
        false,
    ),
    // Semantics.
    prop("tag", G::Semantics, K::String, NONE, NO_TOKENS, false),
    prop("ariaLabel", G::Semantics, K::String, NONE, NO_TOKENS, false),
    prop("alt", G::Semantics, K::String, NONE, NO_TOKENS, false),
];

/// Looks up a property by its base key (no breakpoint prefix).
pub fn property_spec(key: &str) -> Option<&'static PropertySpec> {
    PROPERTIES.iter().find(|spec| spec.key == key)
}

/// Element tags a node's `tag` property may name.
pub const ALLOWED_TAGS: &[&str] = &[
    "div",
    "section",
    "header",
    "footer",
    "main",
    "nav",
    "aside",
    "article",
    "form",
    "fieldset",
    "ul",
    "ol",
    "li",
    "p",
    "span",
    "h1",
    "h2",
    "h3",
    "h4",
    "h5",
    "h6",
    "label",
    "strong",
    "em",
    "small",
    "img",
    "figure",
    "figcaption",
    "table",
    "thead",
    "tbody",
    "tr",
    "th",
    "td",
];

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn registry_keys_are_unique() {
        let mut keys: Vec<_> = PROPERTIES.iter().map(|p| p.key).collect();
        keys.sort_unstable();
        let len = keys.len();
        keys.dedup();
        assert_eq!(keys.len(), len);
    }

    #[test]
    fn parses_breakpoint_prefixes() {
        let key = PropKey::new("md:gap");
        assert_eq!(key.breakpoint(), Some("md"));
        assert_eq!(key.base(), "gap");
        assert!(key.is_valid());
        assert!(PropKey::new("gap").is_valid());
        assert!(!PropKey::new("md:rotation").is_valid());
        assert!(!PropKey::new("3xl:gap").is_valid());
        assert!(!PropKey::new("nope").is_valid());
    }
}
