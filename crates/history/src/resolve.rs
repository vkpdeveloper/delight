//! Resolving a variable to its literal value in a mode selection, following
//! aliases. Used to check that a checkpoint still resolves exactly what it
//! saved, and by recover to compare bindings.

use crate::error::{HistoryError, Result};
use delight_protocol::{
    CollectionId, ErrorCode, Library, ModeId, Variable, VariableId, VariableValue,
};
use std::collections::BTreeMap;

/// The literal value of a variable for an artboard's mode selection. A
/// collection the selection does not mention uses its default mode. Aliases
/// are followed, each in its own collection's mode; a cycle fails with
/// `token_cycle` and a missing target with `unresolved_alias`, each with the
/// chain in `path`.
pub fn resolve_variable(
    library: &Library,
    variable_id: &VariableId,
    modes: &BTreeMap<CollectionId, ModeId>,
) -> Result<VariableValue> {
    let mut chain: Vec<&Variable> = Vec::new();
    let mut next = variable_id;
    loop {
        let Some(variable) = library.variables.iter().find(|v| &v.id == next) else {
            let mut path = chain_path(&chain);
            path.push(next.to_string());
            return Err(HistoryError::new(
                ErrorCode::UnresolvedAlias,
                format!("Variable `{next}` does not exist."),
            )
            .with_path(path.join(" -> ")));
        };
        if chain.iter().any(|seen| seen.id == variable.id) {
            let mut path = chain_path(&chain);
            path.push(variable.name.clone());
            return Err(HistoryError::new(
                ErrorCode::TokenCycle,
                format!("Variable `{}` aliases itself.", variable.name),
            )
            .with_path(path.join(" -> ")));
        }
        chain.push(variable);
        let collection = library
            .collections
            .iter()
            .find(|c| c.id == variable.collection_id)
            .ok_or_else(|| {
                HistoryError::new(
                    ErrorCode::UnresolvedAlias,
                    format!(
                        "Collection `{}` of variable `{}` does not exist.",
                        variable.collection_id, variable.name
                    ),
                )
            })?;
        let mode = modes
            .get(&collection.id)
            .unwrap_or(&collection.default_mode_id);
        let value = variable.values.get(mode).ok_or_else(|| {
            HistoryError::new(
                ErrorCode::UnresolvedAlias,
                format!(
                    "Variable `{}` has no value for mode `{mode}`.",
                    variable.name
                ),
            )
            .with_path(chain_path(&chain).join(" -> "))
        })?;
        match value {
            VariableValue::Alias(target) => next = &target.variable_id,
            literal => return Ok(literal.clone()),
        }
    }
}

fn chain_path(chain: &[&Variable]) -> Vec<String> {
    chain.iter().map(|variable| variable.name.clone()).collect()
}
