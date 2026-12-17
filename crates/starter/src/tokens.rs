//! Reads `data/tokens.json`, a compact authoring format, into contract
//! collections and variables.
//!
//! The file names collections and modes, and gives each variable's value per
//! mode name. A value written as `{name}` is an alias to another variable by
//! name; anything else is a literal of the variable's type (`"0.25rem"` for a
//! dimension, a CSS color string, a number, or a list of shadows). IDs are
//! derived from names, so they are the same in every project.

use delight_protocol::{
    BoolValue, CollectionId, ColorValue, Mode, ModeId, NumberValue, ShadowsValue, StringValue,
    TokenRef, Unit, Variable, VariableCollection, VariableId, VariableTier, VariableType,
    VariableValue,
};
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct TokensFile {
    collections: Vec<CollectionData>,
    variables: Vec<VariableData>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct CollectionData {
    name: String,
    modes: Vec<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct VariableData {
    collection: String,
    name: String,
    #[serde(rename = "type")]
    value_type: VariableType,
    tier: VariableTier,
    #[serde(default)]
    css_name: Option<String>,
    #[serde(default)]
    description: String,
    /// Value per mode name.
    values: BTreeMap<String, Value>,
}

pub(crate) struct Tokens {
    pub collections: Vec<VariableCollection>,
    pub variables: Vec<Variable>,
}

pub(crate) fn build(json: &str) -> Result<Tokens, String> {
    let file: TokensFile =
        serde_json::from_str(json).map_err(|error| format!("data/tokens.json: {error}"))?;

    let mut collections = Vec::new();
    for (index, data) in file.collections.iter().enumerate() {
        let modes: Vec<Mode> = data
            .modes
            .iter()
            .map(|mode| Mode {
                id: mode_id(&data.name, mode),
                name: mode.clone(),
            })
            .collect();
        let default_mode_id = modes
            .first()
            .ok_or_else(|| format!("collection `{}` has no modes", data.name))?
            .id
            .clone();
        collections.push(VariableCollection {
            id: collection_id(&data.name),
            name: data.name.clone(),
            modes,
            default_mode_id,
            order: format!("a{index}"),
        });
    }

    let ids: BTreeMap<&str, VariableId> = file
        .variables
        .iter()
        .map(|data| (data.name.as_str(), variable_id(&data.name)))
        .collect();

    let mut variables = Vec::new();
    for data in &file.variables {
        let collection = collections
            .iter()
            .find(|collection| collection.name == data.collection)
            .ok_or_else(|| {
                format!(
                    "variable `{}` names unknown collection `{}`",
                    data.name, data.collection
                )
            })?;
        let mut values = BTreeMap::new();
        for (mode_name, raw) in &data.values {
            let mode = collection
                .modes
                .iter()
                .find(|mode| &mode.name == mode_name)
                .ok_or_else(|| {
                    format!(
                        "variable `{}` has a value for unknown mode `{mode_name}`",
                        data.name
                    )
                })?;
            let value = convert(data.value_type, raw, &ids).map_err(|error| {
                format!("variable `{}`, mode `{mode_name}`: {error}", data.name)
            })?;
            values.insert(mode.id.clone(), value);
        }
        variables.push(Variable {
            id: variable_id(&data.name),
            collection_id: collection.id.clone(),
            name: data.name.clone(),
            value_type: data.value_type,
            tier: data.tier,
            values,
            css_name: data
                .css_name
                .clone()
                .unwrap_or_else(|| default_css_name(&data.name)),
            description: data.description.clone(),
            revision: crate::STARTER_REVISION,
        });
    }

    Ok(Tokens {
        collections,
        variables,
    })
}

fn convert(
    value_type: VariableType,
    raw: &Value,
    ids: &BTreeMap<&str, VariableId>,
) -> Result<VariableValue, String> {
    if let Some(target) = raw
        .as_str()
        .and_then(|text| text.strip_prefix('{'))
        .and_then(|text| text.strip_suffix('}'))
    {
        let variable_id = ids
            .get(target)
            .cloned()
            .ok_or_else(|| format!("alias to unknown variable `{target}`"))?;
        return Ok(VariableValue::Alias(TokenRef { variable_id }));
    }
    let wrong = || format!("expected a {value_type:?} value, found {raw}");
    let text = || raw.as_str().map(str::to_owned).ok_or_else(wrong);
    let number = || raw.as_f64().ok_or_else(wrong);
    Ok(match value_type {
        VariableType::Color => VariableValue::Color(ColorValue { value: text()? }),
        VariableType::Dimension => VariableValue::Dimension(parse_dimension(&text()?)?),
        VariableType::Number => VariableValue::Number(NumberValue {
            value: number()?,
            unit: Unit::None,
        }),
        VariableType::String => VariableValue::String(StringValue { value: text()? }),
        VariableType::Boolean => VariableValue::Boolean(BoolValue {
            value: raw.as_bool().ok_or_else(wrong)?,
        }),
        VariableType::FontFamily => VariableValue::FontFamily(StringValue { value: text()? }),
        VariableType::FontWeight => VariableValue::FontWeight(NumberValue {
            value: number()?,
            unit: Unit::None,
        }),
        VariableType::Typography => VariableValue::Typography(
            serde_json::from_value(raw.clone()).map_err(|error| error.to_string())?,
        ),
        VariableType::Shadow => VariableValue::Shadow(ShadowsValue {
            value: serde_json::from_value(raw.clone()).map_err(|error| error.to_string())?,
        }),
    })
}

/// Parses `0.25rem`, `16px`, `50%` and the like.
fn parse_dimension(text: &str) -> Result<NumberValue, String> {
    let split = text
        .find(|c: char| c.is_ascii_alphabetic() || c == '%')
        .unwrap_or(text.len());
    let (number, unit) = text.split_at(split);
    let value: f64 = number
        .trim()
        .parse()
        .map_err(|_| format!("`{text}` is not a number with a unit"))?;
    let unit = match unit {
        "px" => Unit::Px,
        "rem" => Unit::Rem,
        "em" => Unit::Em,
        "%" => Unit::Percent,
        other => return Err(format!("`{other}` is not a dimension unit")),
    };
    Ok(NumberValue { value, unit })
}

/// `neutral.950` becomes `Neutral950`; `primary-foreground` becomes
/// `PrimaryForeground`.
pub(crate) fn pascal(name: &str) -> String {
    name.split(|c: char| !c.is_ascii_alphanumeric())
        .filter(|segment| !segment.is_empty())
        .map(|segment| {
            let mut chars = segment.chars();
            match chars.next() {
                Some(first) => first.to_ascii_uppercase().to_string() + chars.as_str(),
                None => String::new(),
            }
        })
        .collect()
}

fn collection_id(name: &str) -> CollectionId {
    CollectionId(format!("col_starter{}", pascal(name)))
}

fn mode_id(collection: &str, mode: &str) -> ModeId {
    ModeId(format!(
        "mode_starter{}{}",
        pascal(collection),
        pascal(mode)
    ))
}

fn variable_id(name: &str) -> VariableId {
    VariableId(format!("var_starter{}", pascal(name)))
}

/// `neutral.950` becomes `--neutral-950`.
fn default_css_name(name: &str) -> String {
    format!("--{}", name.replace('.', "-"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn derives_names() {
        assert_eq!(pascal("neutral.950"), "Neutral950");
        assert_eq!(pascal("primary-foreground"), "PrimaryForeground");
        assert_eq!(default_css_name("neutral.950"), "--neutral-950");
        assert!(variable_id("primary-foreground").is_valid());
        assert!(mode_id("Color", "Light").is_valid());
        assert!(collection_id("Density").is_valid());
    }

    #[test]
    fn parses_dimensions() {
        let rem = parse_dimension("0.625rem").expect("rem parses");
        assert!((rem.value - 0.625).abs() < 1e-9);
        assert_eq!(rem.unit, Unit::Rem);
        assert_eq!(parse_dimension("16px").expect("px parses").unit, Unit::Px);
        assert!(parse_dimension("16").is_err());
        assert!(parse_dimension("1ms").is_err());
    }
}
