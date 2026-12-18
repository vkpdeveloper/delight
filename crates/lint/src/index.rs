//! Lookups into the project library: components by name, variables by CSS
//! name, and token values resolved per mode.

use crate::color::{Oklch, parse_color};
use delight_protocol::{
    CollectionId, ComponentDefinition, ComponentId, Library, ModeId, NumberValue, PropValue, Unit,
    Variable, VariableCollection, VariableId, VariableTier, VariableType, VariableValue,
};
use std::collections::BTreeMap;

/// The mode chosen per collection, as on an artboard.
pub type Modes = BTreeMap<CollectionId, ModeId>;

/// Alias chains longer than this are treated as broken.
const MAX_ALIAS_DEPTH: usize = 32;

/// Read-only indexes over one [`Library`].
#[derive(Clone, Debug)]
pub struct LibraryIndex<'a> {
    pub library: &'a Library,
    variables: BTreeMap<&'a str, &'a Variable>,
    css_names: BTreeMap<String, &'a Variable>,
    collections: BTreeMap<&'a str, &'a VariableCollection>,
    components: BTreeMap<&'a str, &'a ComponentDefinition>,
    component_names: BTreeMap<&'a str, &'a ComponentDefinition>,
}

impl<'a> LibraryIndex<'a> {
    pub fn new(library: &'a Library) -> Self {
        let mut css_names = BTreeMap::new();
        for variable in &library.variables {
            let name = variable.css_name.trim_start_matches("--");
            css_names.insert(name.to_owned(), variable);
            if let Some(short) = name.strip_prefix("color-") {
                css_names.entry(short.to_owned()).or_insert(variable);
            }
        }
        Self {
            library,
            variables: library
                .variables
                .iter()
                .map(|v| (v.id.as_str(), v))
                .collect(),
            css_names,
            collections: library
                .collections
                .iter()
                .map(|c| (c.id.as_str(), c))
                .collect(),
            components: library
                .components
                .iter()
                .map(|c| (c.id.as_str(), c))
                .collect(),
            component_names: library
                .components
                .iter()
                .map(|c| (c.name.as_str(), c))
                .collect(),
        }
    }

    pub fn component(&self, id: &ComponentId) -> Option<&'a ComponentDefinition> {
        self.components.get(id.as_str()).copied()
    }

    pub fn component_named(&self, name: &str) -> Option<&'a ComponentDefinition> {
        self.component_names.get(name).copied()
    }

    pub fn components(&self) -> impl Iterator<Item = &'a ComponentDefinition> + '_ {
        self.library.components.iter()
    }

    pub fn variable(&self, id: &VariableId) -> Option<&'a Variable> {
        self.variables.get(id.as_str()).copied()
    }

    /// The variable behind a theme class value such as `primary` (for
    /// `--primary` or `--color-primary`) or `(--brand)`.
    pub fn theme_variable(&self, token: &str) -> Option<&'a Variable> {
        let token = token
            .trim_start_matches('(')
            .trim_end_matches(')')
            .trim_start_matches("--");
        self.css_names.get(token).copied()
    }

    /// Every theme token name the library defines, without `--`.
    pub fn theme_names(&self) -> Vec<String> {
        self.css_names.keys().cloned().collect()
    }

    /// The mode used for a variable's collection under `modes`.
    fn mode_for(&self, variable: &Variable, modes: &Modes) -> Option<ModeId> {
        if let Some(mode) = modes.get(&variable.collection_id) {
            return Some(mode.clone());
        }
        self.collections
            .get(variable.collection_id.as_str())
            .map(|collection| collection.default_mode_id.clone())
    }

    /// The literal value a variable resolves to under `modes`, following
    /// aliases.
    pub fn resolve(&self, id: &VariableId, modes: &Modes) -> Option<&'a VariableValue> {
        let mut current = self.variable(id)?;
        for _ in 0..MAX_ALIAS_DEPTH {
            let mode = self.mode_for(current, modes)?;
            let value = current
                .values
                .get(&mode)
                .or_else(|| current.values.values().next())?;
            match value {
                VariableValue::Alias(target) => current = self.variable(&target.variable_id)?,
                literal => return Some(literal),
            }
        }
        None
    }

    pub fn resolve_color(&self, id: &VariableId, modes: &Modes) -> Option<Oklch> {
        match self.resolve(id, modes)? {
            VariableValue::Color(color) => parse_color(&color.value),
            _ => None,
        }
    }

    /// A dimension or number variable's value, in pixels for lengths.
    pub fn resolve_number(&self, id: &VariableId, modes: &Modes) -> Option<f64> {
        match self.resolve(id, modes)? {
            VariableValue::Dimension(number)
            | VariableValue::Number(number)
            | VariableValue::FontWeight(number) => number_px(number),
            _ => None,
        }
    }

    /// A color class value resolved to a color: a theme token through the
    /// library.
    pub fn theme_color(&self, token: &str, modes: &Modes) -> Option<Oklch> {
        let variable = self.theme_variable(token)?;
        self.resolve_color(&variable.id, modes)
    }

    /// Variables of `types` that page authors may bind (not component tier),
    /// semantic first, then primitive, each in library order.
    pub fn bindable(&self, types: &[VariableType]) -> Vec<&'a Variable> {
        let mut out: Vec<&'a Variable> = self
            .library
            .variables
            .iter()
            .filter(|v| types.contains(&v.value_type) && v.tier != VariableTier::Component)
            .collect();
        out.sort_by_key(|v| match v.tier {
            VariableTier::Semantic => 0,
            VariableTier::Primitive => 1,
            VariableTier::Component => 2,
        });
        out
    }

    /// Color variables whose value under `modes` is the same color.
    pub fn colors_equal_to(&self, color: &Oklch, modes: &Modes) -> Vec<&'a Variable> {
        self.bindable(&[VariableType::Color])
            .into_iter()
            .filter(|v| {
                self.resolve_color(&v.id, modes)
                    .is_some_and(|value| value.same_as(color))
            })
            .collect()
    }
}

/// A literal number as pixels: `rem` is 16 px, unitless and other units are
/// taken as they are.
pub fn number_px(number: &NumberValue) -> Option<f64> {
    match number.unit {
        Unit::Px | Unit::None | Unit::Percent | Unit::Deg | Unit::Ms => Some(number.value),
        Unit::Rem | Unit::Em => Some(number.value * 16.0),
    }
}

/// The color of a literal property value.
pub fn literal_color(value: &PropValue) -> Option<Oklch> {
    match value {
        PropValue::Color(color) => parse_color(&color.value),
        _ => None,
    }
}
