//! The component catalog the parser checks instances against.
//!
//! Built from the project library's component definitions. Only what the
//! markup needs is kept: names, variant axes and their options, declared
//! properties and slots, in the definition's order.

use delight_protocol::{
    ComponentDefinition, ComponentId, ComponentPropType, DEFAULT_SLOT, Library,
};
use std::collections::BTreeMap;

/// A declared component property.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct PropertyInfo {
    pub name: String,
    pub prop_type: ComponentPropType,
    /// Allowed values when `prop_type` is `enum`.
    pub options: Vec<String>,
}

/// What the markup needs to know about one component.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct ComponentInfo {
    pub id: ComponentId,
    /// The JSX name, such as `Button` or `CardHeader`.
    pub name: String,
    /// Variant axes in definition order, each with its options.
    pub variants: Vec<(String, Vec<String>)>,
    /// Declared properties in definition order.
    pub properties: Vec<PropertyInfo>,
    /// Named slots in definition order. The default slot, `children`, is
    /// always accepted and need not be listed.
    pub slots: Vec<String>,
}

impl ComponentInfo {
    /// A component with no variants, properties or named slots.
    pub fn new(id: ComponentId, name: impl Into<String>) -> Self {
        Self {
            id,
            name: name.into(),
            variants: Vec::new(),
            properties: Vec::new(),
            slots: Vec::new(),
        }
    }

    /// Adds a variant axis.
    #[must_use]
    pub fn with_variant(mut self, axis: &str, options: &[&str]) -> Self {
        self.variants.push((
            axis.to_owned(),
            options.iter().map(|option| (*option).to_owned()).collect(),
        ));
        self
    }

    /// Adds a declared property.
    #[must_use]
    pub fn with_property(
        mut self,
        name: &str,
        prop_type: ComponentPropType,
        options: &[&str],
    ) -> Self {
        self.properties.push(PropertyInfo {
            name: name.to_owned(),
            prop_type,
            options: options.iter().map(|option| (*option).to_owned()).collect(),
        });
        self
    }

    /// Adds a named slot.
    #[must_use]
    pub fn with_slot(mut self, name: &str) -> Self {
        self.slots.push(name.to_owned());
        self
    }

    /// The options of a variant axis.
    pub fn variant(&self, axis: &str) -> Option<&[String]> {
        self.variants
            .iter()
            .find(|(name, _)| name == axis)
            .map(|(_, options)| options.as_slice())
    }

    pub fn property(&self, name: &str) -> Option<&PropertyInfo> {
        self.properties
            .iter()
            .find(|property| property.name == name)
    }

    /// Whether children may fill a slot of this name.
    pub fn has_slot(&self, name: &str) -> bool {
        name == DEFAULT_SLOT || self.slots.iter().any(|slot| slot == name)
    }

    /// Every prop name an instance of this component accepts, for
    /// corrections.
    pub(crate) fn accepted_props(&self) -> Vec<&str> {
        self.variants
            .iter()
            .map(|(axis, _)| axis.as_str())
            .chain(
                self.properties
                    .iter()
                    .map(|property| property.name.as_str()),
            )
            .collect()
    }
}

impl From<&ComponentDefinition> for ComponentInfo {
    fn from(definition: &ComponentDefinition) -> Self {
        Self {
            id: definition.id.clone(),
            name: definition.name.clone(),
            variants: definition
                .variants
                .iter()
                .map(|axis| {
                    (
                        axis.name.clone(),
                        axis.options
                            .iter()
                            .map(|option| option.name.clone())
                            .collect(),
                    )
                })
                .collect(),
            properties: definition
                .properties
                .iter()
                .map(|property| PropertyInfo {
                    name: property.name.clone(),
                    prop_type: property.prop_type,
                    options: property.options.clone(),
                })
                .collect(),
            slots: definition
                .slots
                .iter()
                .map(|slot| slot.name.clone())
                .collect(),
        }
    }
}

/// The components markup may use, by JSX name and by ID.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Catalog {
    by_name: BTreeMap<String, ComponentInfo>,
    names_by_id: BTreeMap<ComponentId, String>,
}

impl Catalog {
    pub fn new() -> Self {
        Self::default()
    }

    /// The catalog of a library's components.
    pub fn from_library(library: &Library) -> Self {
        Self::from_components(&library.components)
    }

    pub fn from_components<'a>(
        components: impl IntoIterator<Item = &'a ComponentDefinition>,
    ) -> Self {
        let mut catalog = Self::new();
        for definition in components {
            catalog.insert(ComponentInfo::from(definition));
        }
        catalog
    }

    /// Adds a component, replacing any with the same name or ID.
    pub fn insert(&mut self, component: ComponentInfo) {
        if let Some(old_name) = self.names_by_id.remove(&component.id) {
            self.by_name.remove(&old_name);
        }
        if let Some(old) = self.by_name.remove(&component.name) {
            self.names_by_id.remove(&old.id);
        }
        self.names_by_id
            .insert(component.id.clone(), component.name.clone());
        self.by_name.insert(component.name.clone(), component);
    }

    /// Adds a component and returns the catalog, for building in one go.
    #[must_use]
    pub fn with(mut self, component: ComponentInfo) -> Self {
        self.insert(component);
        self
    }

    /// The component with this JSX name.
    pub fn get(&self, name: &str) -> Option<&ComponentInfo> {
        self.by_name.get(name)
    }

    /// The component with this ID.
    pub fn by_id(&self, id: &ComponentId) -> Option<&ComponentInfo> {
        self.names_by_id
            .get(id)
            .and_then(|name| self.by_name.get(name))
    }

    /// Every component's JSX name, sorted.
    pub fn names(&self) -> impl Iterator<Item = &str> {
        self.by_name.keys().map(String::as_str)
    }

    pub fn len(&self) -> usize {
        self.by_name.len()
    }

    pub fn is_empty(&self) -> bool {
        self.by_name.is_empty()
    }
}
