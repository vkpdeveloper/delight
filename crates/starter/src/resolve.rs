//! Resolving a variable through its alias chain to a literal value.

use crate::color::{self, Srgb};
use delight_protocol::{CollectionId, Library, ModeId, VariableId, VariableValue};
use std::collections::BTreeMap;
use std::fmt;

/// The chosen mode per collection. A collection not listed uses its
/// default mode, as an artboard does.
pub type ModeSelection = BTreeMap<CollectionId, ModeId>;

/// Why a variable did not resolve to a literal.
#[derive(Clone, Debug, PartialEq)]
pub enum ResolveError {
    UnknownVariable(VariableId),
    UnknownCollection(CollectionId),
    MissingValue { variable: VariableId, mode: ModeId },
    Cycle(Vec<VariableId>),
    NotAColor(VariableId),
}

impl fmt::Display for ResolveError {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Self::UnknownVariable(id) => write!(f, "unknown variable `{id}`"),
            Self::UnknownCollection(id) => write!(f, "unknown collection `{id}`"),
            Self::MissingValue { variable, mode } => {
                write!(f, "variable `{variable}` has no value for mode `{mode}`")
            }
            Self::Cycle(chain) => {
                let chain: Vec<&str> = chain.iter().map(VariableId::as_str).collect();
                write!(f, "alias cycle: {}", chain.join(" -> "))
            }
            Self::NotAColor(id) => write!(f, "variable `{id}` is not a valid color"),
        }
    }
}

impl std::error::Error for ResolveError {}

/// Follows aliases from `variable_id` until a literal, using the selected
/// mode of each collection on the way.
pub fn resolve<'a>(
    library: &'a Library,
    variable_id: &VariableId,
    modes: &ModeSelection,
) -> Result<&'a VariableValue, ResolveError> {
    let mut chain: Vec<VariableId> = Vec::new();
    let mut current = variable_id.clone();
    loop {
        if chain.contains(&current) {
            chain.push(current);
            return Err(ResolveError::Cycle(chain));
        }
        let variable = library
            .variables
            .iter()
            .find(|variable| variable.id == current)
            .ok_or_else(|| ResolveError::UnknownVariable(current.clone()))?;
        let collection = library
            .collections
            .iter()
            .find(|collection| collection.id == variable.collection_id)
            .ok_or_else(|| ResolveError::UnknownCollection(variable.collection_id.clone()))?;
        let mode = modes
            .get(&collection.id)
            .unwrap_or(&collection.default_mode_id);
        let value = variable
            .values
            .get(mode)
            .ok_or_else(|| ResolveError::MissingValue {
                variable: current.clone(),
                mode: mode.clone(),
            })?;
        chain.push(current);
        match value {
            VariableValue::Alias(target) => current = target.variable_id.clone(),
            literal => return Ok(literal),
        }
    }
}

/// Resolves a color variable to an sRGB color.
pub fn resolve_color(
    library: &Library,
    variable_id: &VariableId,
    modes: &ModeSelection,
) -> Result<Srgb, ResolveError> {
    match resolve(library, variable_id, modes)? {
        VariableValue::Color(value) => color::parse_color(&value.value)
            .ok_or_else(|| ResolveError::NotAColor(variable_id.clone())),
        _ => Err(ResolveError::NotAColor(variable_id.clone())),
    }
}
