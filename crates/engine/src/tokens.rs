//! Variable resolution and alias graph checks.

use crate::errors::{Result, at};
use crate::read::DocumentRead;
use crate::validate::type_name;
use delight_protocol::{
    BoolValue, CollectionId, ErrorCode, ModeId, PropValue, ShadowsValue, StringValue, Variable,
    VariableId, VariableValue,
};
use std::collections::BTreeMap;

/// Longest alias chain followed before giving up.
const MAX_ALIAS_DEPTH: usize = 64;

fn mode_for(
    view: &dyn DocumentRead,
    variable: &Variable,
    modes: &BTreeMap<CollectionId, ModeId>,
) -> Option<ModeId> {
    modes.get(&variable.collection_id).cloned().or_else(|| {
        view.collection(&variable.collection_id)
            .map(|collection| collection.default_mode_id)
    })
}

fn chain_text(chain: &[Variable], last: &str) -> String {
    let mut names: Vec<&str> = chain
        .iter()
        .map(|variable| variable.name.as_str())
        .collect();
    names.push(last);
    names.join(" -> ")
}

/// Resolves a variable to a literal value under a mode selection (an
/// artboard's `modes`; collections it leaves out use their default mode),
/// following aliases.
pub fn resolve_variable(
    view: &dyn DocumentRead,
    id: &VariableId,
    modes: &BTreeMap<CollectionId, ModeId>,
) -> Result<VariableValue> {
    let mut chain: Vec<Variable> = Vec::new();
    let mut current = id.clone();
    loop {
        let Some(variable) = view.variable(&current) else {
            return Err(at(
                ErrorCode::UnresolvedAlias,
                "",
                match chain.last() {
                    Some(previous) => {
                        format!("{} aliases {current}, which does not exist.", previous.name)
                    }
                    None => format!("The variable {current} does not exist."),
                },
            ));
        };
        if chain.iter().any(|seen| seen.id == variable.id) || chain.len() >= MAX_ALIAS_DEPTH {
            return Err(at(
                ErrorCode::TokenCycle,
                "",
                format!(
                    "These aliases form a cycle: {}.",
                    chain_text(&chain, &variable.name)
                ),
            ));
        }
        if let Some(first) = chain.first()
            && first.value_type != variable.value_type
        {
            return Err(at(
                ErrorCode::TypeMismatch,
                "",
                format!(
                    "{} is a {} variable, so it cannot alias the {} variable {}.",
                    first.name,
                    type_name(first.value_type),
                    type_name(variable.value_type),
                    variable.name
                ),
            ));
        }
        let value =
            mode_for(view, &variable, modes).and_then(|mode| variable.values.get(&mode).cloned());
        let Some(value) = value else {
            return Err(at(
                ErrorCode::UnresolvedAlias,
                "",
                format!("{} has no value for the selected mode.", variable.name),
            ));
        };
        chain.push(variable);
        match value {
            VariableValue::Alias(token) => current = token.variable_id,
            literal => return Ok(literal),
        }
    }
}

/// Checks every mode combination a variable can resolve under: each alias
/// target exists, has the same type and a value for the mode, and no chain
/// loops back on itself. Collections are bound to one mode the first time a
/// chain enters them, as an artboard would.
pub(crate) fn check_alias_graph(view: &dyn DocumentRead, id: &VariableId) -> Result<()> {
    let Some(root) = view.variable(id) else {
        return Ok(());
    };
    let mut bindings = BTreeMap::new();
    let mut stack = Vec::new();
    walk(view, &root, &mut bindings, &mut stack, &root)
}

fn walk(
    view: &dyn DocumentRead,
    variable: &Variable,
    bindings: &mut BTreeMap<CollectionId, ModeId>,
    stack: &mut Vec<Variable>,
    root: &Variable,
) -> Result<()> {
    if let Some(start) = stack.iter().position(|seen| seen.id == variable.id) {
        return Err(at(
            ErrorCode::TokenCycle,
            "",
            format!(
                "These aliases form a cycle: {}.",
                chain_text(&stack[start..], &variable.name)
            ),
        )
        .with_next_action("Point one of these variables at a literal value or another variable."));
    }
    if stack.len() >= MAX_ALIAS_DEPTH {
        return Err(at(
            ErrorCode::TokenCycle,
            "",
            format!("The alias chain from {} is too long.", root.name),
        ));
    }
    if variable.value_type != root.value_type {
        let previous = stack.last().unwrap_or(root);
        return Err(at(
            ErrorCode::TypeMismatch,
            "",
            format!(
                "{} is a {} variable, so it cannot alias the {} variable {}.",
                previous.name,
                type_name(root.value_type),
                type_name(variable.value_type),
                variable.name
            ),
        ));
    }
    let Some(collection) = view.collection(&variable.collection_id) else {
        return Err(at(
            ErrorCode::UnresolvedAlias,
            "",
            format!("The collection of {} does not exist.", variable.name),
        ));
    };
    let bound = bindings.get(&collection.id).cloned();
    let modes: Vec<ModeId> = match &bound {
        Some(mode) => vec![mode.clone()],
        None => collection
            .modes
            .iter()
            .map(|mode| mode.id.clone())
            .collect(),
    };
    stack.push(variable.clone());
    for mode in modes {
        if bound.is_none() {
            bindings.insert(collection.id.clone(), mode.clone());
        }
        match variable.values.get(&mode) {
            None => {
                let mode_name = collection
                    .modes
                    .iter()
                    .find(|known| known.id == mode)
                    .map_or(mode.as_str(), |known| known.name.as_str());
                return Err(at(
                    ErrorCode::UnresolvedAlias,
                    "",
                    format!("{} has no value for the {mode_name} mode.", variable.name),
                ));
            }
            Some(VariableValue::Alias(token)) => {
                let Some(target) = view.variable(&token.variable_id) else {
                    return Err(at(
                        ErrorCode::UnresolvedAlias,
                        "",
                        format!(
                            "{} aliases {}, which does not exist.",
                            variable.name, token.variable_id
                        ),
                    ));
                };
                walk(view, &target, bindings, stack, root)?;
            }
            Some(_) => {}
        }
        if bound.is_none() {
            bindings.remove(&collection.id);
        }
    }
    stack.pop();
    Ok(())
}

/// The property value a resolved variable becomes when unbound.
pub(crate) fn literal_prop(value: VariableValue) -> Option<PropValue> {
    Some(match value {
        VariableValue::Color(color) => PropValue::Color(color),
        VariableValue::Dimension(number)
        | VariableValue::Number(number)
        | VariableValue::FontWeight(number) => PropValue::Number(number),
        VariableValue::String(text) | VariableValue::FontFamily(text) => {
            PropValue::String(StringValue { value: text.value })
        }
        VariableValue::Boolean(flag) => PropValue::Bool(BoolValue { value: flag.value }),
        VariableValue::Shadow(shadows) => PropValue::Shadows(ShadowsValue {
            value: shadows.value,
        }),
        VariableValue::Typography(_) | VariableValue::Alias(_) => return None,
    })
}
