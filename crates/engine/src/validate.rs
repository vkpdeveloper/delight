//! Structural validation: names, property values against the registry,
//! instances against their definitions, slots, variable values and
//! component definitions.

use crate::errors::{Result, at, invalid_op, join, not_found};
use crate::read::DocumentRead;
use delight_protocol::{
    ALLOWED_TAGS, CollectionId, ComponentDefinition, ComponentPropType, ComponentProperty,
    DEFAULT_SLOT, ErrorCode, InstanceData, ModeId, Node, NodeKind, PropKey, PropValue, ScalarValue,
    Shadow, Unit, ValueKind, VariableId, VariableType, VariableValue,
};
use std::collections::{BTreeMap, BTreeSet};

/// Longest name of a layer, page, artboard, variable or component.
pub(crate) const MAX_NAME_LEN: usize = 200;

/// Whether any property of the node is bound to this variable.
pub(crate) fn node_binds(node: &Node, id: &VariableId) -> bool {
    node.props.values().any(|value| match value {
        PropValue::Token(token) => &token.variable_id == id,
        PropValue::Shadows(shadows) => shadows_bind(&shadows.value, id),
        _ => false,
    })
}

/// Whether any shadow's color is bound to this variable.
pub(crate) fn shadows_bind(shadows: &[Shadow], id: &VariableId) -> bool {
    shadows.iter().any(|shadow| {
        shadow
            .color_token
            .as_ref()
            .is_some_and(|token| &token.variable_id == id)
    })
}

/// Points every shadow color bound to `from` at `to`.
pub(crate) fn rebind_shadows(shadows: &mut [Shadow], from: &VariableId, to: &VariableId) -> bool {
    let mut changed = false;
    for shadow in shadows {
        if let Some(token) = &mut shadow.color_token
            && &token.variable_id == from
        {
            token.variable_id = to.clone();
            changed = true;
        }
    }
    changed
}

/// A shadow's color token must name an existing `color` variable.
pub(crate) fn check_shadow_tokens(
    view: &dyn DocumentRead,
    shadows: &[Shadow],
    path: &str,
) -> Result<()> {
    for (index, shadow) in shadows.iter().enumerate() {
        let Some(token) = &shadow.color_token else {
            continue;
        };
        let token_path = format!("{path}.value[{index}].colorToken");
        let Some(variable) = view.variable(&token.variable_id) else {
            return Err(at(
                ErrorCode::UnresolvedAlias,
                token_path,
                format!(
                    "The shadow color is bound to {}, which does not exist.",
                    token.variable_id
                ),
            ));
        };
        if variable.value_type != VariableType::Color {
            return Err(at(
                ErrorCode::TypeMismatch,
                token_path,
                format!(
                    "A shadow color needs a color variable, and {} is a {} variable.",
                    variable.name,
                    type_name(variable.value_type)
                ),
            ));
        }
    }
    Ok(())
}

/// A name must have visible characters and stay short.
pub(crate) fn check_name(name: &str, path: &str, what: &str) -> Result<()> {
    if name.trim().is_empty() {
        return Err(invalid_op(path, format!("The {what} needs a name.")));
    }
    if name.chars().count() > MAX_NAME_LEN {
        return Err(invalid_op(
            path,
            format!("The {what} name is longer than {MAX_NAME_LEN} characters."),
        ));
    }
    Ok(())
}

/// A finite, positive size.
pub(crate) fn check_size(value: f64, path: &str, what: &str) -> Result<()> {
    if value.is_finite() && value > 0.0 {
        Ok(())
    } else {
        Err(at(
            ErrorCode::TypeMismatch,
            path,
            format!("The {what} must be a positive number."),
        ))
    }
}

/// A finite coordinate.
pub(crate) fn check_coordinate(value: f64, path: &str) -> Result<()> {
    if value.is_finite() {
        Ok(())
    } else {
        Err(at(
            ErrorCode::TypeMismatch,
            path,
            "Coordinates must be finite numbers.",
        ))
    }
}

/// Accepts `#rgb`, `#rgba`, `#rrggbb`, `#rrggbbaa`, CSS color functions such
/// as `oklch(0.92 0.004 286.32)` and `transparent`.
pub(crate) fn is_color(value: &str) -> bool {
    let value = value.trim();
    if let Some(hex) = value.strip_prefix('#') {
        return matches!(hex.len(), 3 | 4 | 6 | 8) && hex.bytes().all(|b| b.is_ascii_hexdigit());
    }
    if value == "transparent" || value == "currentColor" {
        return true;
    }
    [
        "oklch(", "oklab(", "rgb(", "rgba(", "hsl(", "hsla(", "lab(", "lch(", "color(",
    ]
    .iter()
    .any(|prefix| value.starts_with(prefix))
        && value.ends_with(')')
        && value.len() > 6
}

/// Units a number property accepts.
pub(crate) fn allowed_units(base_key: &str) -> &'static [Unit] {
    match base_key {
        "fontWeight" | "gridColumns" | "gridRows" => &[Unit::None],
        "opacity" => &[Unit::None, Unit::Percent],
        "rotation" => &[Unit::Deg, Unit::None],
        "lineHeight" => &[Unit::None, Unit::Px, Unit::Rem, Unit::Em, Unit::Percent],
        _ => &[Unit::Px, Unit::Rem, Unit::Em, Unit::Percent],
    }
}

pub(crate) fn unit_name(unit: Unit) -> &'static str {
    match unit {
        Unit::None => "none",
        Unit::Px => "px",
        Unit::Rem => "rem",
        Unit::Em => "em",
        Unit::Percent => "percent",
        Unit::Deg => "deg",
        Unit::Ms => "ms",
    }
}

pub(crate) fn kind_name(kind: ValueKind) -> &'static str {
    match kind {
        ValueKind::Number => "number",
        ValueKind::String => "string",
        ValueKind::Bool => "bool",
        ValueKind::Color => "color",
        ValueKind::Shadows => "shadows",
        ValueKind::Token => "token",
    }
}

pub(crate) fn type_name(value_type: VariableType) -> &'static str {
    match value_type {
        VariableType::Color => "color",
        VariableType::Dimension => "dimension",
        VariableType::Number => "number",
        VariableType::String => "string",
        VariableType::Boolean => "boolean",
        VariableType::FontFamily => "fontFamily",
        VariableType::FontWeight => "fontWeight",
        VariableType::Typography => "typography",
        VariableType::Shadow => "shadow",
    }
}

fn units_list(units: &[Unit]) -> String {
    units
        .iter()
        .map(|unit| unit_name(*unit))
        .collect::<Vec<_>>()
        .join(", ")
}

/// Checks a property key against the registry.
pub(crate) fn check_prop_key(key: &PropKey, path: &str) -> Result<()> {
    if key.is_valid() {
        Ok(())
    } else {
        Err(at(
            ErrorCode::UnknownProperty,
            path,
            format!(
                "`{}` is not a property Delight knows, or it cannot take a breakpoint prefix.",
                key.as_str()
            ),
        )
        .with_next_action("Use a property from the registry, as listed by the `context` tool."))
    }
}

/// Checks one property value against the registry: value kind, units,
/// allowed values, token types and references.
pub(crate) fn check_prop(
    view: &dyn DocumentRead,
    key: &PropKey,
    value: &PropValue,
    path: &str,
) -> Result<()> {
    check_prop_key(key, path)?;
    let Some(spec) = key.spec() else {
        return Ok(());
    };
    let name = key.as_str();
    if let PropValue::Token(token) = value {
        let Some(variable) = view.variable(&token.variable_id) else {
            return Err(at(
                ErrorCode::UnresolvedAlias,
                path,
                format!(
                    "`{name}` is bound to {}, which does not exist.",
                    token.variable_id
                ),
            ));
        };
        if !spec.tokens.contains(&variable.value_type) {
            return Err(at(
                ErrorCode::TypeMismatch,
                path,
                format!(
                    "`{name}` cannot take the {} variable {}.",
                    type_name(variable.value_type),
                    variable.name
                ),
            ));
        }
        return Ok(());
    }
    if spec.value != value.kind() {
        return Err(at(
            ErrorCode::TypeMismatch,
            path,
            format!(
                "`{name}` takes a {} value, not a {}.",
                kind_name(spec.value),
                kind_name(value.kind())
            ),
        ));
    }
    match value {
        PropValue::Number(number) => {
            if !number.value.is_finite() {
                return Err(at(
                    ErrorCode::TypeMismatch,
                    path,
                    format!("`{name}` must be a finite number."),
                ));
            }
            let units = allowed_units(key.base());
            if !units.contains(&number.unit) {
                return Err(at(
                    ErrorCode::UnitMismatch,
                    path,
                    format!(
                        "`{name}` does not take {}; use one of: {}.",
                        unit_name(number.unit),
                        units_list(units)
                    ),
                ));
            }
        }
        PropValue::String(text) => {
            if !spec.allowed.is_empty() && !spec.allowed.contains(&text.value.as_str()) {
                return Err(at(
                    ErrorCode::TypeMismatch,
                    path,
                    format!("`{name}` must be one of: {}.", spec.allowed.join(", ")),
                ));
            }
            match key.base() {
                "tag" if !ALLOWED_TAGS.contains(&text.value.as_str()) => {
                    return Err(invalid_op(
                        path,
                        format!("`<{}>` is not an element Delight designs with.", text.value),
                    ));
                }
                "assetId" => {
                    let known = delight_protocol::AssetId::parse(&text.value)
                        .ok()
                        .and_then(|id| view.asset(&id));
                    if known.is_none() {
                        return Err(not_found(
                            path,
                            format!("The asset {} does not exist in this project.", text.value),
                        ));
                    }
                }
                _ => {}
            }
        }
        PropValue::Color(color) => {
            if !is_color(&color.value) {
                return Err(at(
                    ErrorCode::TypeMismatch,
                    path,
                    format!("`{}` is not a color `{name}` can use.", color.value),
                ));
            }
        }
        PropValue::Shadows(shadows) => {
            for (index, shadow) in shadows.value.iter().enumerate() {
                let finite = [shadow.x, shadow.y, shadow.blur, shadow.spread]
                    .iter()
                    .all(|number| number.is_finite());
                if !finite || !is_color(&shadow.color) {
                    return Err(at(
                        ErrorCode::TypeMismatch,
                        format!("{path}.value[{index}]"),
                        "A shadow needs finite offsets, blur and spread and a valid color.",
                    ));
                }
            }
            check_shadow_tokens(view, &shadows.value, path)?;
        }
        PropValue::Bool(_) | PropValue::Token(_) => {}
    }
    Ok(())
}

/// Whether a scalar fits a declared component property.
pub(crate) fn scalar_fits(property: &ComponentProperty, value: &ScalarValue) -> bool {
    match (property.prop_type, value) {
        (ComponentPropType::String, ScalarValue::String(_))
        | (ComponentPropType::Boolean, ScalarValue::Bool(_)) => true,
        (ComponentPropType::Number, ScalarValue::Number(number)) => number.is_finite(),
        (ComponentPropType::Enum, ScalarValue::String(option)) => {
            property.options.iter().any(|known| known == option)
        }
        _ => false,
    }
}

fn prop_type_name(prop_type: ComponentPropType) -> &'static str {
    match prop_type {
        ComponentPropType::String => "string",
        ComponentPropType::Number => "number",
        ComponentPropType::Boolean => "boolean",
        ComponentPropType::Enum => "enum",
    }
}

/// Checks an instance's link, variants and declared properties against its
/// definition, and returns the definition.
pub(crate) fn check_instance(
    view: &dyn DocumentRead,
    instance: &InstanceData,
    path: &str,
) -> Result<ComponentDefinition> {
    let Some(definition) = view.component(&instance.component_id) else {
        return Err(at(
            ErrorCode::UnknownComponent,
            join(path, "componentId"),
            format!(
                "The component {} is not in this project's library.",
                instance.component_id
            ),
        )
        .with_next_action("Pick a component from the library, as listed by the `context` tool."));
    };
    for (axis_name, option) in &instance.variants {
        let variant_path = join(path, &format!("variants.{axis_name}"));
        let Some(axis) = definition
            .variants
            .iter()
            .find(|axis| &axis.name == axis_name)
        else {
            return Err(invalid_op(
                variant_path,
                format!("{} has no `{axis_name}` variant.", definition.name),
            ));
        };
        if !axis.options.iter().any(|known| &known.name == option) {
            let options: Vec<&str> = axis.options.iter().map(|o| o.name.as_str()).collect();
            return Err(invalid_op(
                variant_path,
                format!(
                    "{} `{axis_name}` has no `{option}` option; use one of: {}.",
                    definition.name,
                    options.join(", ")
                ),
            ));
        }
    }
    for (name, value) in &instance.props {
        let prop_path = join(path, &format!("props.{name}"));
        let Some(property) = definition.properties.iter().find(|p| &p.name == name) else {
            return Err(at(
                ErrorCode::UnknownProperty,
                prop_path,
                format!("{} has no `{name}` property.", definition.name),
            ));
        };
        if !scalar_fits(property, value) {
            let mut message = format!(
                "{} `{name}` takes a {} value",
                definition.name,
                prop_type_name(property.prop_type)
            );
            if property.prop_type == ComponentPropType::Enum {
                message.push_str(&format!(" (one of: {})", property.options.join(", ")));
            }
            message.push('.');
            return Err(at(ErrorCode::TypeMismatch, prop_path, message));
        }
    }
    for property in &definition.properties {
        if property.required
            && property.default_value.is_none()
            && !instance.props.contains_key(&property.name)
        {
            return Err(invalid_op(
                join(path, "props"),
                format!(
                    "{} needs a value for its required `{}` property.",
                    definition.name, property.name
                ),
            ));
        }
    }
    Ok(definition)
}

/// Text, shapes and images cannot hold other layers.
pub(crate) fn check_can_hold_children(parent: &Node, path: &str) -> Result<()> {
    let what = match parent.kind {
        NodeKind::Text => "a text layer",
        NodeKind::Shape => "a shape",
        NodeKind::Image => "an image",
        NodeKind::Frame | NodeKind::Group | NodeKind::Instance => return Ok(()),
    };
    Err(invalid_op(
        path,
        format!("{} is {what}, which cannot hold other layers.", parent.name),
    ))
}

/// The slot a node takes under a parent: inside an instance, its current
/// slot if the definition still declares it, otherwise the default slot;
/// anywhere else, none.
pub(crate) fn resolve_slot(
    view: &dyn DocumentRead,
    parent: Option<&Node>,
    current: Option<&str>,
) -> Option<String> {
    let parent = parent.filter(|parent| parent.kind == NodeKind::Instance)?;
    let declared = |slot: &str| {
        slot == DEFAULT_SLOT
            || parent
                .instance
                .as_ref()
                .and_then(|instance| view.component(&instance.component_id))
                .is_some_and(|definition| definition.slots.iter().any(|s| s.name == slot))
    };
    match current {
        Some(slot) if declared(slot) => Some(slot.to_owned()),
        _ => Some(DEFAULT_SLOT.to_owned()),
    }
}

/// Checks a node's slot against its parent.
pub(crate) fn check_slot(
    view: &dyn DocumentRead,
    parent: Option<&Node>,
    node: &Node,
    path: &str,
) -> Result<()> {
    let slot_path = join(path, "slot");
    let Some(parent) = parent.filter(|parent| parent.kind == NodeKind::Instance) else {
        return match &node.slot {
            None => Ok(()),
            Some(slot) => Err(invalid_op(
                slot_path,
                format!("`{slot}` is a slot, and slots only apply directly inside an instance."),
            )),
        };
    };
    let Some(definition) = parent
        .instance
        .as_ref()
        .and_then(|instance| view.component(&instance.component_id))
    else {
        return Ok(());
    };
    let slot = node.slot.as_deref().unwrap_or(DEFAULT_SLOT);
    let declared = definition.slots.iter().find(|s| s.name == slot);
    if slot != DEFAULT_SLOT && declared.is_none() {
        let names: Vec<&str> = definition.slots.iter().map(|s| s.name.as_str()).collect();
        return Err(invalid_op(
            slot_path,
            format!(
                "{} has no `{slot}` slot. Its slots are: {}.",
                definition.name,
                if names.is_empty() {
                    DEFAULT_SLOT.to_owned()
                } else {
                    format!("{DEFAULT_SLOT}, {}", names.join(", "))
                }
            ),
        ));
    }
    if let Some(declared) = declared
        && !declared.allowed_components.is_empty()
    {
        let fits = node
            .instance
            .as_ref()
            .is_some_and(|instance| declared.allowed_components.contains(&instance.component_id));
        if !fits {
            return Err(invalid_op(
                slot_path,
                format!(
                    "The `{slot}` slot of {} only takes certain components, and {} is not one of them.",
                    definition.name, node.name
                ),
            ));
        }
    }
    Ok(())
}

/// Checks a whole node: name, kind and instance data, properties, override
/// rules and slot.
pub(crate) fn check_node(
    view: &dyn DocumentRead,
    node: &Node,
    parent: Option<&Node>,
    path: &str,
) -> Result<()> {
    check_name(&node.name, &join(path, "name"), "layer")?;
    match (node.kind, &node.instance) {
        (NodeKind::Instance, None) => {
            return Err(invalid_op(
                join(path, "instance"),
                "An instance layer needs `instance` with the component it links to.",
            ));
        }
        (kind, Some(_)) if kind != NodeKind::Instance => {
            return Err(invalid_op(
                join(path, "instance"),
                "Only a layer of kind `instance` can link to a component.",
            ));
        }
        _ => {}
    }
    let definition = match &node.instance {
        Some(instance) => Some(check_instance(view, instance, &join(path, "instance"))?),
        None => None,
    };
    for (key, value) in &node.props {
        let prop_path = join(path, &format!("props.{}", key.as_str()));
        check_prop(view, key, value, &prop_path)?;
        if let Some(definition) = &definition {
            check_override(definition, key, &prop_path)?;
        }
    }
    check_slot(view, parent, node, path)
}

/// An instance may override a property only when its definition allows it.
pub(crate) fn check_override(
    definition: &ComponentDefinition,
    key: &PropKey,
    path: &str,
) -> Result<()> {
    let rules = &definition.override_rules;
    let named = |list: &[PropKey]| {
        list.iter()
            .any(|item| item == key || item.as_str() == key.base())
    };
    if named(&rules.reserved) {
        return Err(invalid_op(
            path,
            format!(
                "{} sets `{}` itself, so an instance cannot override it.",
                definition.name,
                key.as_str()
            ),
        )
        .with_next_action("Change the definition, or use a variant that fits."));
    }
    if !rules.allowed.is_empty() && !named(&rules.allowed) {
        return Err(invalid_op(
            path,
            format!(
                "{} does not let instances override `{}`.",
                definition.name,
                key.as_str()
            ),
        ));
    }
    Ok(())
}

/// Checks that a variable value fits the variable's type and units.
pub(crate) fn check_variable_value(
    value_type: VariableType,
    value: &VariableValue,
    path: &str,
) -> Result<()> {
    let unit_check = |unit: Unit, number: f64, allowed: &[Unit]| -> Result<()> {
        if !number.is_finite() {
            return Err(at(
                ErrorCode::TypeMismatch,
                path,
                "Values must be finite numbers.",
            ));
        }
        if allowed.contains(&unit) {
            Ok(())
        } else {
            Err(at(
                ErrorCode::UnitMismatch,
                path,
                format!(
                    "A {} variable does not take {}; use one of: {}.",
                    type_name(value_type),
                    unit_name(unit),
                    units_list(allowed)
                ),
            ))
        }
    };
    match (value_type, value) {
        (_, VariableValue::Alias(_)) => Ok(()),
        (VariableType::Color, VariableValue::Color(color)) => {
            if is_color(&color.value) {
                Ok(())
            } else {
                Err(at(
                    ErrorCode::TypeMismatch,
                    path,
                    format!("`{}` is not a color.", color.value),
                ))
            }
        }
        (VariableType::Dimension, VariableValue::Dimension(number)) => unit_check(
            number.unit,
            number.value,
            &[Unit::Px, Unit::Rem, Unit::Em, Unit::Percent],
        ),
        (VariableType::Number, VariableValue::Number(number)) => {
            unit_check(number.unit, number.value, &[Unit::None, Unit::Percent])
        }
        (VariableType::FontWeight, VariableValue::FontWeight(number)) => {
            unit_check(number.unit, number.value, &[Unit::None])
        }
        (VariableType::FontFamily, VariableValue::FontFamily(family)) => {
            if family.value.trim().is_empty() {
                Err(at(
                    ErrorCode::TypeMismatch,
                    path,
                    "A font family needs a name.",
                ))
            } else {
                Ok(())
            }
        }
        (VariableType::String, VariableValue::String(_))
        | (VariableType::Boolean, VariableValue::Boolean(_))
        | (VariableType::Typography, VariableValue::Typography(_)) => Ok(()),
        (VariableType::Shadow, VariableValue::Shadow(shadows)) => {
            if shadows.value.iter().all(|shadow| is_color(&shadow.color)) {
                Ok(())
            } else {
                Err(at(
                    ErrorCode::TypeMismatch,
                    path,
                    "Every shadow needs a valid color.",
                ))
            }
        }
        _ => Err(at(
            ErrorCode::TypeMismatch,
            path,
            format!(
                "A {} variable cannot hold a {} value.",
                type_name(value_type),
                value_kind_name(value)
            ),
        )),
    }
}

pub(crate) fn value_kind_name(value: &VariableValue) -> &'static str {
    match value {
        VariableValue::Alias(_) => "alias",
        VariableValue::Color(_) => "color",
        VariableValue::Dimension(_) => "dimension",
        VariableValue::Number(_) => "number",
        VariableValue::String(_) => "string",
        VariableValue::Boolean(_) => "boolean",
        VariableValue::FontFamily(_) => "fontFamily",
        VariableValue::FontWeight(_) => "fontWeight",
        VariableValue::Typography(_) => "typography",
        VariableValue::Shadow(_) => "shadow",
    }
}

/// The CSS custom property name derived from a variable name:
/// `action.primary` becomes `--action-primary`.
pub(crate) fn derive_css_name(name: &str) -> String {
    let mut css = String::from("--");
    let mut last_dash = true;
    for c in name.trim().chars() {
        if c.is_ascii_alphanumeric() {
            css.push(c.to_ascii_lowercase());
            last_dash = false;
        } else if !last_dash {
            css.push('-');
            last_dash = true;
        }
    }
    while css.len() > 2 && css.ends_with('-') {
        css.pop();
    }
    css
}

pub(crate) fn check_css_name(css_name: &str, path: &str) -> Result<()> {
    let valid = css_name.strip_prefix("--").is_some_and(|rest| {
        !rest.is_empty()
            && rest
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b == b'-' || b == b'_')
    });
    if valid {
        Ok(())
    } else {
        Err(invalid_op(
            path,
            format!("`{css_name}` is not a CSS custom property name such as `--radius`."),
        ))
    }
}

/// Checks a mode selection: every collection and mode must exist.
pub(crate) fn check_modes(
    view: &dyn DocumentRead,
    modes: &BTreeMap<CollectionId, ModeId>,
    path: &str,
) -> Result<()> {
    for (collection_id, mode_id) in modes {
        let mode_path = join(path, collection_id.as_str());
        let Some(collection) = view.collection(collection_id) else {
            return Err(not_found(
                mode_path,
                format!("The collection {collection_id} does not exist."),
            ));
        };
        if !collection.modes.iter().any(|mode| &mode.id == mode_id) {
            return Err(not_found(
                mode_path,
                format!("{} has no mode {mode_id}.", collection.name),
            ));
        }
    }
    Ok(())
}

/// Checks a component definition on its own: variant axes, properties,
/// slots and override rules.
pub(crate) fn check_definition(
    view: &dyn DocumentRead,
    definition: &ComponentDefinition,
    path: &str,
) -> Result<()> {
    if !definition.id.is_valid() {
        return Err(invalid_op(
            join(path, "id"),
            format!("`{}` is not a component ID.", definition.id),
        ));
    }
    check_name(&definition.name, &join(path, "name"), "component")?;
    let mut axes = BTreeSet::new();
    for (index, axis) in definition.variants.iter().enumerate() {
        let axis_path = join(path, &format!("variants[{index}]"));
        if !axes.insert(axis.name.as_str()) || axis.name.trim().is_empty() {
            return Err(invalid_op(
                axis_path,
                format!(
                    "Variant axis names must be unique and not empty (`{}`).",
                    axis.name
                ),
            ));
        }
        let mut options = BTreeSet::new();
        for option in &axis.options {
            if !options.insert(option.name.as_str()) || option.name.trim().is_empty() {
                return Err(invalid_op(
                    join(&axis_path, "options"),
                    format!("Options of `{}` must be unique and not empty.", axis.name),
                ));
            }
        }
        if !options.contains(axis.default_option.as_str()) {
            return Err(invalid_op(
                join(&axis_path, "defaultOption"),
                format!(
                    "`{}` is not an option of `{}`.",
                    axis.default_option, axis.name
                ),
            ));
        }
    }
    let mut names = BTreeSet::new();
    for (index, property) in definition.properties.iter().enumerate() {
        let property_path = join(path, &format!("properties[{index}]"));
        if !names.insert(property.name.as_str()) || property.name.trim().is_empty() {
            return Err(invalid_op(
                property_path,
                format!(
                    "Property names must be unique and not empty (`{}`).",
                    property.name
                ),
            ));
        }
        if property.prop_type == ComponentPropType::Enum && property.options.is_empty() {
            return Err(invalid_op(
                join(&property_path, "options"),
                format!("The enum property `{}` needs options.", property.name),
            ));
        }
        if let Some(default) = &property.default_value
            && !scalar_fits(property, default)
        {
            return Err(at(
                ErrorCode::TypeMismatch,
                join(&property_path, "defaultValue"),
                format!(
                    "The default of `{}` is not a valid {} value.",
                    property.name,
                    prop_type_name(property.prop_type)
                ),
            ));
        }
    }
    let mut slots = BTreeSet::new();
    for (index, slot) in definition.slots.iter().enumerate() {
        let slot_path = join(path, &format!("slots[{index}]"));
        if !slots.insert(slot.name.as_str()) || slot.name.trim().is_empty() {
            return Err(invalid_op(
                slot_path,
                format!("Slot names must be unique and not empty (`{}`).", slot.name),
            ));
        }
        for component_id in &slot.allowed_components {
            if component_id != &definition.id && view.component(component_id).is_none() {
                return Err(at(
                    ErrorCode::UnknownComponent,
                    join(&slot_path, "allowedComponents"),
                    format!("The component {component_id} is not in the library."),
                ));
            }
        }
    }
    let rules = &definition.override_rules;
    for (list, field) in [(&rules.allowed, "allowed"), (&rules.reserved, "reserved")] {
        for (index, key) in list.iter().enumerate() {
            check_prop_key(key, &join(path, &format!("overrideRules.{field}[{index}]")))?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn recognizes_colors() {
        assert!(is_color("#fff"));
        assert!(is_color("#0000001a"));
        assert!(is_color("oklch(1 0 0 / 10%)"));
        assert!(!is_color("#ggg"));
        assert!(!is_color("blue"));
        assert!(!is_color("oklch(0.5"));
    }

    #[test]
    fn derives_css_names() {
        assert_eq!(derive_css_name("action.primary"), "--action-primary");
        assert_eq!(derive_css_name("Spacing / 6"), "--spacing-6");
        assert_eq!(derive_css_name("radius"), "--radius");
        assert!(check_css_name("--radius", "").is_ok());
        assert!(check_css_name("radius", "").is_err());
        assert!(check_css_name("--", "").is_err());
    }
}
