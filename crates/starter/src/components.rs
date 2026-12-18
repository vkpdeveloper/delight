//! Reads one component family from `data/components/<key>.json` and its
//! source from `<key>.tsx` into contract component definitions.
//!
//! A family is one registry item, such as `@shadcn/card`, with one source
//! file and one or more parts (`Card`, `CardHeader`, `CardTitle` ...). Each
//! part becomes its own definition, because agents write each part as its
//! own element. Every part of a family carries the whole family source.

use crate::FamilySource;
use delight_protocol::{
    BREAKPOINTS, ComponentDefinition, ComponentId, ComponentProperty, ComponentSource,
    OverrideRules, PropKey, SlotDefinition, VariantAxis, property_spec,
};
use serde::{Deserialize, Serialize};

/// The interactive primitive library the starter builds on.
pub const BASE_UI: &str = "base-ui";

/// Keys any instance may set: its size within the layout around it.
const SIZE_KEYS: &[&str] = &[
    "width",
    "height",
    "minWidth",
    "maxWidth",
    "minHeight",
    "maxHeight",
    "widthMode",
    "heightMode",
];

/// Extra keys a container part (a card body, a table cell) may set, so page
/// authors can lay out what they put inside it.
const LAYOUT_KEYS: &[&str] = &[
    "layout",
    "direction",
    "wrap",
    "gap",
    "rowGap",
    "columnGap",
    "alignItems",
    "justifyContent",
    "gridColumns",
    "gridRows",
];

/// Keys every instance may set: its accessible name is the page's to give,
/// so a field or an icon button can be labelled where it is used.
const SEMANTIC_KEYS: &[&str] = &["ariaLabel"];

/// Keys reserved for variants and tokens. Setting one on an instance is a
/// `no-restyle` finding.
const RESERVED_KEYS: &[&str] = &[
    "fill",
    "stroke",
    "strokeWidth",
    "radius",
    "shadow",
    "opacity",
    "paddingTop",
    "paddingRight",
    "paddingBottom",
    "paddingLeft",
    "color",
    "fontFamily",
    "fontWeight",
    "fontSize",
    "lineHeight",
    "letterSpacing",
];

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct FamilyFile {
    family: String,
    registry_item: String,
    #[serde(default)]
    foundation: Option<String>,
    #[serde(default)]
    dependencies: Vec<String>,
    #[serde(default)]
    registry_dependencies: Vec<String>,
    parts: Vec<PartFile>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PartFile {
    name: String,
    description: String,
    #[serde(default)]
    properties: Vec<ComponentProperty>,
    #[serde(default)]
    variants: Vec<VariantAxis>,
    #[serde(default)]
    slots: Vec<SlotDefinition>,
    #[serde(default)]
    states: Vec<String>,
    #[serde(default)]
    base_classes: String,
    /// A container part lets instances set layout keys too.
    #[serde(default)]
    container: bool,
}

/// One registry item with its parts and source.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Family {
    /// The data file stem, such as `dropdown-menu`.
    pub key: String,
    /// The family's display name, such as `Dropdown Menu`.
    pub name: String,
    pub registry_item: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub foundation: Option<String>,
    /// npm packages the source imports.
    pub dependencies: Vec<String>,
    /// Other registry items and support files the source needs.
    pub registry_dependencies: Vec<String>,
    /// Where the source goes in an app, such as `button.tsx`.
    pub file_name: String,
    /// The definitions this family provides, in order.
    pub components: Vec<ComponentId>,
    #[serde(skip)]
    pub source: &'static str,
}

/// The ID a starter component has in every project.
pub(crate) fn component_id(name: &str) -> ComponentId {
    ComponentId(format!("cmp_starter{}", crate::tokens::pascal(name)))
}

pub(crate) fn build(
    source: &FamilySource,
    pinned_version: &str,
) -> Result<(Family, Vec<ComponentDefinition>), String> {
    let file: FamilyFile = serde_json::from_str(source.json)
        .map_err(|error| format!("data/components/{}.json: {error}", source.key))?;
    let mut definitions = Vec::new();
    for part in file.parts {
        let mut allowed = with_breakpoints(SIZE_KEYS);
        allowed.extend(with_breakpoints(SEMANTIC_KEYS));
        if part.container {
            allowed.extend(with_breakpoints(LAYOUT_KEYS));
        }
        definitions.push(ComponentDefinition {
            id: component_id(&part.name),
            name: part.name,
            description: part.description,
            source: ComponentSource {
                registry_item: Some(file.registry_item.clone()),
                foundation: file.foundation.clone(),
                pinned_version: Some(pinned_version.to_owned()),
                local_revision: 0,
            },
            properties: part.properties,
            variants: part.variants,
            slots: part.slots,
            states: part.states,
            base_classes: part.base_classes,
            tsx: source.tsx.to_owned(),
            override_rules: OverrideRules {
                allowed,
                reserved: with_breakpoints(RESERVED_KEYS),
            },
            specimen_artboard_id: None,
            protected: false,
            revision: crate::STARTER_REVISION,
        });
    }
    let family = Family {
        key: source.key.to_owned(),
        name: file.family,
        registry_item: file.registry_item,
        foundation: file.foundation,
        dependencies: file.dependencies,
        registry_dependencies: file.registry_dependencies,
        file_name: format!("{}.tsx", source.key),
        components: definitions
            .iter()
            .map(|definition| definition.id.clone())
            .collect(),
        source: source.tsx,
    };
    Ok((family, definitions))
}

/// Each key, plus its breakpoint-prefixed forms when the key is responsive.
fn with_breakpoints(keys: &[&str]) -> Vec<PropKey> {
    let mut out = Vec::new();
    for key in keys {
        out.push(PropKey::new(*key));
        if property_spec(key).is_some_and(|spec| spec.responsive) {
            for (breakpoint, _) in BREAKPOINTS {
                out.push(PropKey::new(format!("{breakpoint}:{key}")));
            }
        }
    }
    out
}
