//! Library operations: collections and modes, variables, components,
//! assets, policy and exceptions.

use crate::engine::{Notice, Role};
use crate::errors::{Result, at, invalid_op, join, not_found};
use crate::read::DocumentRead;
use crate::staged::{Staged, new_keys};
use crate::tokens::check_alias_graph;
use crate::validate::{
    check_css_name, check_definition, check_name, check_override, check_shadow_tokens,
    check_variable_value, derive_css_name, rebind_shadows, scalar_fits, shadows_bind,
};
use delight_protocol::{
    AddAsset, AddMode, ComponentDefinition, ComponentMigration, CreateCollection, CreateComponent,
    CreateVariable, DeleteAsset, DeleteCollection, DeleteComponent, DeleteVariable,
    DuplicateVariable, EntityKind, ErrorCode, ExceptionId, Mode, ModeId, NewMode, Node,
    PolicyException, PropValue, RecordException, RemoveException, RemoveMode, RenameAsset,
    RenameMode, ReplaceVariable, SetPolicy, TokenRef, UpdateCollection, UpdateComponent,
    UpdateVariable, Variable, VariableCollection, VariableId, VariableValue,
};
use std::collections::{BTreeMap, BTreeSet};

/// Points an error from the alias graph check at the op field that caused
/// it.
fn graph_error(
    mut error: delight_protocol::ProtocolError,
    path: &str,
) -> delight_protocol::ProtocolError {
    if error.details.path.as_deref().is_none_or(str::is_empty) {
        error.details.path = Some(path.to_owned());
    }
    error
}

/// Rebinds every token property bound to `from` onto `to`.
fn rebind(node: &mut Node, from: &VariableId, to: &VariableId) -> bool {
    let mut changed = false;
    for value in node.props.values_mut() {
        if let PropValue::Token(token) = value
            && &token.variable_id == from
        {
            token.variable_id = to.clone();
            changed = true;
        }
        if let PropValue::Shadows(shadows) = value {
            changed |= rebind_shadows(&mut shadows.value, from, to);
        }
    }
    changed
}

/// Points every alias of `from` in a variable at `to`.
fn realias(variable: &mut Variable, from: &VariableId, to: &VariableId) -> bool {
    let mut changed = false;
    for value in variable.values.values_mut() {
        if let VariableValue::Alias(token) = value
            && &token.variable_id == from
        {
            *token = TokenRef {
                variable_id: to.clone(),
            };
            changed = true;
        }
        if let VariableValue::Shadow(shadows) = value {
            changed |= rebind_shadows(&mut shadows.value, from, to);
        }
    }
    changed
}

/// Whether a variable aliases `target`, or binds a shadow color to it.
fn aliases(variable: &Variable, target: &VariableId) -> bool {
    variable.values.values().any(|value| match value {
        VariableValue::Alias(token) => &token.variable_id == target,
        VariableValue::Shadow(shadows) => shadows_bind(&shadows.value, target),
        _ => false,
    })
}

impl Staged<'_> {
    fn check_new_mode(
        &self,
        collection: Option<&VariableCollection>,
        mode: &NewMode,
        path: &str,
    ) -> Result<Mode> {
        let id = mode.id.clone().unwrap_or_else(ModeId::generate);
        if !id.is_valid() {
            return Err(invalid_op(
                join(path, "id"),
                format!("`{id}` is not a mode ID."),
            ));
        }
        let used = self
            .collections()
            .iter()
            .any(|collection| collection.modes.iter().any(|known| known.id == id));
        if used {
            return Err(invalid_op(
                join(path, "id"),
                format!("The mode ID {id} is already used."),
            ));
        }
        check_name(&mode.name, &join(path, "name"), "mode")?;
        if let Some(collection) = collection
            && collection.modes.iter().any(|known| known.name == mode.name)
        {
            return Err(invalid_op(
                join(path, "name"),
                format!(
                    "{} already has a mode named {}.",
                    collection.name, mode.name
                ),
            ));
        }
        Ok(Mode {
            id,
            name: mode.name.clone(),
        })
    }

    fn check_variable_name(
        &self,
        collection: &VariableCollection,
        name: &str,
        except: Option<&VariableId>,
        path: &str,
    ) -> Result<()> {
        check_name(name, path, "variable")?;
        let taken = self.variables().iter().any(|variable| {
            variable.collection_id == collection.id
                && variable.name == name
                && Some(&variable.id) != except
        });
        if taken {
            return Err(invalid_op(
                path,
                format!("{} already has a variable named {name}.", collection.name),
            ));
        }
        Ok(())
    }

    fn check_css_name_free(
        &self,
        css_name: &str,
        except: Option<&VariableId>,
        path: &str,
    ) -> Result<()> {
        check_css_name(css_name, path)?;
        if let Some(other) = self
            .variables()
            .into_iter()
            .find(|variable| variable.css_name == css_name && Some(&variable.id) != except)
        {
            return Err(invalid_op(
                path,
                format!("{css_name} is already the CSS name of {}.", other.name),
            ));
        }
        Ok(())
    }

    fn check_values(
        &self,
        variable: &Variable,
        collection: &VariableCollection,
        path: &str,
    ) -> Result<()> {
        for (mode_id, value) in &variable.values {
            let value_path = join(path, mode_id.as_str());
            if !collection.modes.iter().any(|mode| &mode.id == mode_id) {
                return Err(invalid_op(
                    value_path,
                    format!("{} has no mode {mode_id}.", collection.name),
                ));
            }
            check_variable_value(variable.value_type, value, &value_path)?;
            if let VariableValue::Shadow(shadows) = value {
                check_shadow_tokens(self, &shadows.value, &value_path)?;
            }
            if let VariableValue::Alias(token) = value {
                if token.variable_id == variable.id {
                    return Err(at(
                        ErrorCode::TokenCycle,
                        value_path,
                        format!("These aliases form a cycle: {0} -> {0}.", variable.name),
                    ));
                }
                if self.variable(&token.variable_id).is_none() {
                    return Err(at(
                        ErrorCode::UnresolvedAlias,
                        value_path,
                        format!(
                            "{} aliases {}, which does not exist.",
                            variable.name, token.variable_id
                        ),
                    ));
                }
            }
        }
        if let Some(mode) = collection
            .modes
            .iter()
            .find(|mode| !variable.values.contains_key(&mode.id))
        {
            return Err(at(
                ErrorCode::UnresolvedAlias,
                path,
                format!(
                    "{} needs a value for the {} mode.",
                    variable.name, mode.name
                ),
            ));
        }
        Ok(())
    }

    /// Stores a variable after checking every mode it can resolve under.
    fn store_variable(&mut self, variable: Variable, path: &str) -> Result<()> {
        let id = variable.id.clone();
        self.set_variable(variable);
        check_alias_graph(&*self, &id).map_err(|error| graph_error(error, path))
    }

    /// Who uses a variable: bound layers and aliasing variables.
    fn variable_users(&self, id: &VariableId) -> (Vec<delight_protocol::NodeId>, Vec<Variable>) {
        let nodes = self.variable_bindings(id);
        let variables = self
            .variables()
            .into_iter()
            .filter(|variable| &variable.id != id && aliases(variable, id))
            .collect();
        (nodes, variables)
    }

    // ---- Collections and modes ----

    pub(crate) fn create_collection(&mut self, op: &CreateCollection) -> Result<()> {
        let id = op
            .id
            .clone()
            .unwrap_or_else(delight_protocol::CollectionId::generate);
        if !id.is_valid() || self.collection(&id).is_some() {
            return Err(invalid_op(
                "id",
                format!("`{id}` is not a free collection ID."),
            ));
        }
        check_name(&op.name, "name", "collection")?;
        if self
            .collections()
            .iter()
            .any(|collection| collection.name == op.name)
        {
            return Err(invalid_op(
                "name",
                format!("A collection named {} already exists.", op.name),
            ));
        }
        if op.modes.is_empty() {
            return Err(invalid_op("modes", "A collection needs at least one mode."));
        }
        let mut modes: Vec<Mode> = Vec::with_capacity(op.modes.len());
        for (index, mode) in op.modes.iter().enumerate() {
            let path = format!("modes[{index}]");
            let checked = self.check_new_mode(None, mode, &path)?;
            if modes
                .iter()
                .any(|known| known.id == checked.id || known.name == checked.name)
            {
                return Err(invalid_op(path, "Mode IDs and names must be unique."));
            }
            modes.push(checked);
        }
        let mut collections = self.collections();
        collections.sort_by(|a, b| a.order.cmp(&b.order));
        let order = new_keys(collections.last().map(|c| c.order.as_str()), None, 1)?.remove(0);
        self.record_created(EntityKind::Collection, id.to_string());
        for mode in &modes {
            self.record_created(EntityKind::Mode, mode.id.to_string());
        }
        self.set_collection(VariableCollection {
            id,
            name: op.name.clone(),
            default_mode_id: modes[0].id.clone(),
            modes,
            order,
        });
        Ok(())
    }

    pub(crate) fn update_collection(&mut self, op: &UpdateCollection) -> Result<()> {
        let mut collection = self.collection_or_err(&op.collection_id, "collectionId")?;
        if let Some(name) = &op.name {
            check_name(name, "name", "collection")?;
            if self
                .collections()
                .iter()
                .any(|other| other.id != collection.id && &other.name == name)
            {
                return Err(invalid_op(
                    "name",
                    format!("A collection named {name} already exists."),
                ));
            }
            collection.name = name.clone();
        }
        if let Some(mode_id) = &op.default_mode_id {
            if !collection.modes.iter().any(|mode| &mode.id == mode_id) {
                return Err(not_found(
                    "defaultModeId",
                    format!("{} has no mode {mode_id}.", collection.name),
                ));
            }
            collection.default_mode_id = mode_id.clone();
        }
        self.set_collection(collection);
        Ok(())
    }

    pub(crate) fn delete_collection(&mut self, op: &DeleteCollection) -> Result<()> {
        let collection = self.collection_or_err(&op.collection_id, "collectionId")?;
        let members: Vec<Variable> = self
            .variables()
            .into_iter()
            .filter(|variable| variable.collection_id == collection.id)
            .collect();
        let member_ids: BTreeSet<&VariableId> =
            members.iter().map(|variable| &variable.id).collect();
        for variable in &members {
            let (nodes, aliasing) = self.variable_users(&variable.id);
            let outside = aliasing.iter().any(|other| !member_ids.contains(&other.id));
            if !nodes.is_empty() || outside {
                return Err(at(
                    ErrorCode::ReferencedByOthers,
                    "collectionId",
                    format!(
                        "{} is still used by {} layers or other variables, so {} cannot be deleted.",
                        variable.name,
                        nodes.len(),
                        collection.name
                    ),
                )
                .with_next_action("Replace those uses with `replaceVariable` first."));
            }
        }
        for variable in &members {
            self.remove_variable(&variable.id);
        }
        self.clear_artboard_modes(&collection.id, None);
        self.remove_collection(&collection.id);
        Ok(())
    }

    /// Drops a collection (or one of its modes) from every artboard's mode
    /// selection, so those artboards fall back to the default mode.
    fn clear_artboard_modes(
        &mut self,
        collection_id: &delight_protocol::CollectionId,
        mode_id: Option<&ModeId>,
    ) {
        let mut affected = Vec::new();
        for page in self.pages() {
            for artboard in self.artboards_on_page(&page.id) {
                let selected = artboard.modes.get(collection_id);
                if selected.is_some() && (mode_id.is_none() || selected == mode_id) {
                    affected.push(artboard);
                }
            }
        }
        for mut artboard in affected {
            artboard.modes.remove(collection_id);
            self.set_artboard(artboard);
        }
    }

    pub(crate) fn add_mode(&mut self, op: &AddMode) -> Result<()> {
        let mut collection = self.collection_or_err(&op.collection_id, "collectionId")?;
        let mode = self.check_new_mode(Some(&collection), &op.mode, "mode")?;
        self.record_created(EntityKind::Mode, mode.id.to_string());
        for mut variable in self.variables() {
            if variable.collection_id != collection.id {
                continue;
            }
            if let Some(value) = variable.values.get(&collection.default_mode_id).cloned() {
                variable.values.insert(mode.id.clone(), value);
                self.set_variable(variable);
            }
        }
        collection.modes.push(mode);
        self.set_collection(collection);
        Ok(())
    }

    pub(crate) fn rename_mode(&mut self, op: &RenameMode) -> Result<()> {
        let mut collection = self.collection_or_err(&op.collection_id, "collectionId")?;
        check_name(&op.name, "name", "mode")?;
        if collection
            .modes
            .iter()
            .any(|mode| mode.id != op.mode_id && mode.name == op.name)
        {
            return Err(invalid_op(
                "name",
                format!("{} already has a mode named {}.", collection.name, op.name),
            ));
        }
        let Some(mode) = collection
            .modes
            .iter_mut()
            .find(|mode| mode.id == op.mode_id)
        else {
            return Err(not_found(
                "modeId",
                format!("{} has no mode {}.", collection.name, op.mode_id),
            ));
        };
        mode.name = op.name.clone();
        self.set_collection(collection);
        Ok(())
    }

    pub(crate) fn remove_mode(&mut self, op: &RemoveMode) -> Result<()> {
        let mut collection = self.collection_or_err(&op.collection_id, "collectionId")?;
        if !collection.modes.iter().any(|mode| mode.id == op.mode_id) {
            return Err(not_found(
                "modeId",
                format!("{} has no mode {}.", collection.name, op.mode_id),
            ));
        }
        if collection.modes.len() == 1 {
            return Err(invalid_op(
                "modeId",
                format!("{} keeps at least one mode.", collection.name),
            ));
        }
        collection.modes.retain(|mode| mode.id != op.mode_id);
        if collection.default_mode_id == op.mode_id {
            collection.default_mode_id = collection.modes[0].id.clone();
        }
        for mut variable in self.variables() {
            if variable.collection_id == collection.id
                && variable.values.remove(&op.mode_id).is_some()
            {
                self.set_variable(variable);
            }
        }
        self.clear_artboard_modes(&collection.id, Some(&op.mode_id));
        self.set_collection(collection);
        Ok(())
    }

    // ---- Variables ----

    pub(crate) fn create_variable(&mut self, op: &CreateVariable) -> Result<()> {
        let id = op.id.clone().unwrap_or_else(VariableId::generate);
        if !id.is_valid() || self.variable(&id).is_some() {
            return Err(invalid_op(
                "id",
                format!("`{id}` is not a free variable ID."),
            ));
        }
        let collection = self.collection_or_err(&op.collection_id, "collectionId")?;
        self.check_variable_name(&collection, &op.name, None, "name")?;
        let css_name = op
            .css_name
            .clone()
            .unwrap_or_else(|| derive_css_name(&op.name));
        self.check_css_name_free(
            &css_name,
            None,
            if op.css_name.is_some() {
                "cssName"
            } else {
                "name"
            },
        )?;
        let variable = Variable {
            id: id.clone(),
            collection_id: collection.id.clone(),
            name: op.name.clone(),
            value_type: op.value_type,
            tier: op.tier,
            values: op.values.clone(),
            css_name,
            description: op.description.clone(),
            revision: 0,
        };
        self.check_values(&variable, &collection, "values")?;
        self.record_created(EntityKind::Variable, id.to_string());
        self.store_variable(variable, "values")
    }

    pub(crate) fn update_variable(&mut self, op: &UpdateVariable) -> Result<()> {
        let mut variable = self.variable_or_err(&op.variable_id, "variableId")?;
        let collection = self.collection_or_err(&variable.collection_id, "variableId")?;
        let previous_css = variable.css_name.clone();
        if let Some(name) = &op.name {
            self.check_variable_name(&collection, name, Some(&variable.id), "name")?;
            // A derived CSS name follows the variable name; a custom one stays.
            if op.css_name.is_none() && variable.css_name == derive_css_name(&variable.name) {
                variable.css_name = derive_css_name(name);
            }
            variable.name = name.clone();
        }
        if let Some(css_name) = &op.css_name {
            variable.css_name = css_name.clone();
        }
        if variable.css_name != previous_css {
            let path = if op.css_name.is_some() {
                "cssName"
            } else {
                "name"
            };
            self.check_css_name_free(&variable.css_name, Some(&variable.id), path)?;
            self.notices.push(Notice::CssNameChanged {
                variable_id: variable.id.clone(),
                from: previous_css,
                to: variable.css_name.clone(),
            });
        }
        if let Some(description) = &op.description {
            variable.description = description.clone();
        }
        for (mode_id, value) in &op.values {
            variable.values.insert(mode_id.clone(), value.clone());
        }
        self.check_values(&variable, &collection, "values")?;
        self.store_variable(variable, "values")
    }

    pub(crate) fn duplicate_variable(&mut self, op: &DuplicateVariable) -> Result<()> {
        let original = self.variable_or_err(&op.variable_id, "variableId")?;
        let collection = self.collection_or_err(&original.collection_id, "variableId")?;
        let id = op.id.clone().unwrap_or_else(VariableId::generate);
        if !id.is_valid() || self.variable(&id).is_some() {
            return Err(invalid_op(
                "id",
                format!("`{id}` is not a free variable ID."),
            ));
        }
        self.check_variable_name(&collection, &op.name, None, "name")?;
        let css_name = derive_css_name(&op.name);
        self.check_css_name_free(&css_name, None, "name")?;
        self.record_created(EntityKind::Variable, id.to_string());
        self.store_variable(
            Variable {
                id,
                name: op.name.clone(),
                css_name,
                revision: 0,
                ..original
            },
            "variableId",
        )
    }

    pub(crate) fn delete_variable(&mut self, op: &DeleteVariable) -> Result<()> {
        let variable = self.variable_or_err(&op.variable_id, "variableId")?;
        let (nodes, aliasing) = self.variable_users(&variable.id);
        if let Some(replacement_id) = &op.replacement {
            let replacement = self.variable_or_err(replacement_id, "replacement")?;
            self.check_replacement(&variable, &replacement, "replacement")?;
            self.move_uses(&variable.id, &replacement.id, &[], "replacement")?;
        } else if !nodes.is_empty() || !aliasing.is_empty() {
            return Err(at(
                ErrorCode::ReferencedByOthers,
                "variableId",
                format!(
                    "{} is used by {} layers and {} variables, so it needs a replacement.",
                    variable.name,
                    nodes.len(),
                    aliasing.len()
                ),
            )
            .with_next_action("Pass `replacement` with a variable of the same type."));
        }
        self.remove_variable(&variable.id);
        Ok(())
    }

    fn check_replacement(
        &self,
        variable: &Variable,
        replacement: &Variable,
        path: &str,
    ) -> Result<()> {
        if replacement.id == variable.id {
            return Err(invalid_op(path, "A variable cannot replace itself."));
        }
        if replacement.value_type != variable.value_type {
            return Err(at(
                ErrorCode::TypeMismatch,
                path,
                format!(
                    "{} and {} have different types.",
                    variable.name, replacement.name
                ),
            ));
        }
        Ok(())
    }

    /// Moves bindings (on some artboards, or everywhere) and, when moving
    /// everywhere, aliases from one variable to another.
    fn move_uses(
        &mut self,
        from: &VariableId,
        to: &VariableId,
        artboard_ids: &[delight_protocol::ArtboardId],
        path: &str,
    ) -> Result<()> {
        for node_id in self.variable_bindings(from) {
            let Some(mut node) = self.node(&node_id) else {
                continue;
            };
            if !artboard_ids.is_empty() && !artboard_ids.contains(&node.artboard_id) {
                continue;
            }
            if rebind(&mut node, from, to) {
                self.set_node_unchecked(node);
            }
        }
        if artboard_ids.is_empty() {
            for mut variable in self.variables() {
                if variable.id != *to && realias(&mut variable, from, to) {
                    self.store_variable(variable, path)?;
                }
            }
        }
        Ok(())
    }

    pub(crate) fn replace_variable(&mut self, op: &ReplaceVariable) -> Result<()> {
        let from = self.variable_or_err(&op.from, "from")?;
        let to = self.variable_or_err(&op.to, "to")?;
        self.check_replacement(&from, &to, "to")?;
        for (index, artboard_id) in op.artboard_ids.iter().enumerate() {
            self.artboard_or_err(artboard_id, &format!("artboardIds[{index}]"))?;
        }
        self.move_uses(&from.id, &to.id, &op.artboard_ids, "to")
    }

    // ---- Components ----

    pub(crate) fn create_component(&mut self, op: &CreateComponent) -> Result<()> {
        let mut definition = (*op.definition).clone();
        if self.component(&definition.id).is_some() {
            return Err(invalid_op(
                "definition.id",
                format!("The component ID {} is already used.", definition.id),
            ));
        }
        if self
            .components()
            .iter()
            .any(|other| other.name == definition.name)
        {
            return Err(invalid_op(
                "definition.name",
                format!(
                    "The library already has a component named {}.",
                    definition.name
                ),
            ));
        }
        check_definition(&*self, &definition, "definition")?;
        definition.revision = 0;
        self.record_created(EntityKind::Component, definition.id.to_string());
        self.set_component(definition);
        Ok(())
    }

    pub(crate) fn update_component(&mut self, op: &UpdateComponent) -> Result<()> {
        let mut definition = (*op.definition).clone();
        let previous = self.component_or_err(&definition.id, "definition.id")?;
        if self
            .components()
            .iter()
            .any(|other| other.id != definition.id && other.name == definition.name)
        {
            return Err(invalid_op(
                "definition.name",
                format!(
                    "The library already has a component named {}.",
                    definition.name
                ),
            ));
        }
        check_definition(&*self, &definition, "definition")?;
        definition.revision = previous.revision;
        let migration = op.migration.clone().unwrap_or_default();
        let mut migrated = Vec::new();
        for node_id in self.component_instances(&definition.id) {
            let Some(node) = self.node(&node_id) else {
                continue;
            };
            let updated = migrate_instance(&node, &definition, &migration)?;
            if updated != node {
                migrated.push(updated);
            }
        }
        self.set_component(definition);
        for node in migrated {
            self.set_node_unchecked(node);
        }
        Ok(())
    }

    pub(crate) fn delete_component(&mut self, op: &DeleteComponent) -> Result<()> {
        let definition = self.component_or_err(&op.component_id, "componentId")?;
        let instances = self.component_instances(&definition.id);
        match &op.replacement {
            None if definition.protected || !instances.is_empty() => {
                return Err(at(
                    ErrorCode::ReferencedByOthers,
                    "componentId",
                    if instances.is_empty() {
                        format!(
                            "{} is protected, so it needs a replacement.",
                            definition.name
                        )
                    } else {
                        format!(
                            "{} has {} instances, so it needs a replacement.",
                            definition.name,
                            instances.len()
                        )
                    },
                )
                .with_next_action(
                    "Pass `replacement` with the component its instances should become.",
                ));
            }
            None => {}
            Some(replacement_id) => {
                if replacement_id == &definition.id {
                    return Err(invalid_op(
                        "replacement",
                        "A component cannot replace itself.",
                    ));
                }
                let replacement = self.component_or_err(replacement_id, "replacement")?;
                for node_id in instances {
                    let Some(node) = self.node(&node_id) else {
                        continue;
                    };
                    let swapped = swap_instance(&node, &replacement).map_err(|error| {
                        let mut error = error;
                        error.details.path = Some("replacement".to_owned());
                        error
                    })?;
                    self.set_node_unchecked(swapped);
                }
            }
        }
        self.remove_component(&definition.id);
        Ok(())
    }

    // ---- Assets ----

    pub(crate) fn add_asset(&mut self, op: &AddAsset) -> Result<()> {
        let asset = op.asset.clone();
        if !asset.id.is_valid() || self.asset(&asset.id).is_some() {
            return Err(invalid_op(
                "asset.id",
                format!("`{}` is not a free asset ID.", asset.id),
            ));
        }
        check_name(&asset.name, "asset.name", "asset")?;
        let sha_ok = asset.sha256.len() == 64
            && asset
                .sha256
                .bytes()
                .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b));
        if !sha_ok {
            return Err(invalid_op(
                "asset.sha256",
                "`sha256` must be 64 lowercase hex characters.",
            ));
        }
        if asset.mime.trim().is_empty() {
            return Err(invalid_op("asset.mime", "The asset needs a MIME type."));
        }
        self.record_created(EntityKind::Asset, asset.id.to_string());
        self.set_asset(asset);
        Ok(())
    }

    pub(crate) fn rename_asset(&mut self, op: &RenameAsset) -> Result<()> {
        let Some(mut asset) = self.asset(&op.asset_id) else {
            return Err(not_found(
                "assetId",
                format!("The asset {} does not exist.", op.asset_id),
            ));
        };
        check_name(&op.name, "name", "asset")?;
        asset.name = op.name.clone();
        self.set_asset(asset);
        Ok(())
    }

    pub(crate) fn delete_asset(&mut self, op: &DeleteAsset) -> Result<()> {
        let Some(asset) = self.asset(&op.asset_id) else {
            return Err(not_found(
                "assetId",
                format!("The asset {} does not exist.", op.asset_id),
            ));
        };
        let users = self.asset_users(&asset.id);
        if !users.is_empty() {
            return Err(at(
                ErrorCode::ReferencedByOthers,
                "assetId",
                format!("{} is used by {} layers.", asset.name, users.len()),
            )
            .with_next_action("Point those layers at another asset, or delete them, first."));
        }
        self.remove_asset(&asset.id);
        Ok(())
    }

    // ---- Policy and exceptions ----

    pub(crate) fn set_policy_op(&mut self, op: &SetPolicy) -> Result<()> {
        if self.ctx.role != Role::Maintainer {
            return Err(at(
                ErrorCode::PermissionDenied,
                "",
                "Only a project maintainer can change the policy.",
            ));
        }
        let mut seen = BTreeSet::new();
        for (index, rule) in op.policy.rules.iter().enumerate() {
            if rule.rule.trim().is_empty() || !seen.insert(rule.rule.as_str()) {
                return Err(invalid_op(
                    format!("policy.rules[{index}].rule"),
                    "Each rule appears once and has a name.",
                ));
            }
        }
        self.set_policy(op.policy.clone());
        Ok(())
    }

    pub(crate) fn record_exception(&mut self, op: &RecordException) -> Result<()> {
        let id = op.id.clone().unwrap_or_else(ExceptionId::generate);
        if !id.is_valid() || self.exception(&id).is_some() {
            return Err(invalid_op(
                "id",
                format!("`{id}` is not a free exception ID."),
            ));
        }
        if op.rule.trim().is_empty() {
            return Err(invalid_op("rule", "Name the rule this exception is for."));
        }
        if op.reason.trim().is_empty() {
            return Err(invalid_op("reason", "Say why the exception is needed."));
        }
        let scope = &op.scope;
        if scope.artboard_id.is_none() && scope.node_id.is_none() && scope.component_id.is_none() {
            return Err(invalid_op(
                "scope",
                "An exception applies to an artboard, a layer or a component.",
            ));
        }
        if let Some(artboard_id) = &scope.artboard_id {
            self.artboard_or_err(artboard_id, "scope.artboardId")?;
        }
        if let Some(node_id) = &scope.node_id {
            self.node_or_err(node_id, "scope.nodeId")?;
        }
        if let Some(component_id) = &scope.component_id {
            self.component_or_err(component_id, "scope.componentId")?;
        }
        self.record_created(EntityKind::Exception, id.to_string());
        self.set_exception(PolicyException {
            id,
            rule: op.rule.clone(),
            scope: op.scope.clone(),
            reason: op.reason.clone(),
            actor_id: self.ctx.actor.id.clone(),
            revision: 0,
            created_at: self.ctx.now.clone(),
        });
        Ok(())
    }

    pub(crate) fn remove_exception_op(&mut self, op: &RemoveException) -> Result<()> {
        if self.exception(&op.exception_id).is_none() {
            return Err(not_found(
                "exceptionId",
                format!("The exception {} does not exist.", op.exception_id),
            ));
        }
        self.remove_exception(&op.exception_id);
        Ok(())
    }
}

/// An instance after a definition change, following the migration. Fails
/// with `migration_required` when the instance uses something the new
/// definition removed and the migration does not say what replaces it.
pub(crate) fn migrate_instance(
    node: &Node,
    definition: &ComponentDefinition,
    migration: &ComponentMigration,
) -> Result<Node> {
    let mut node = node.clone();
    let Some(instance) = node.instance.as_mut() else {
        return Ok(node);
    };
    let required = |what: String| {
        at(
            ErrorCode::MigrationRequired,
            "migration",
            format!("{what} Add it to `migration`, or dry run the change to see the affected instances."),
        )
        .with_next_action("Retry `updateComponent` with a `migration` for every removed option and new required property.")
    };
    let mut variants = BTreeMap::new();
    for (axis_name, option) in &instance.variants {
        let mapped = migration
            .variant_options
            .get(axis_name)
            .and_then(|options| options.get(option))
            .unwrap_or(option);
        match definition
            .variants
            .iter()
            .find(|axis| &axis.name == axis_name)
        {
            Some(axis) if axis.options.iter().any(|known| &known.name == mapped) => {
                variants.insert(axis_name.clone(), mapped.clone());
            }
            Some(_) => {
                return Err(required(format!(
                    "{} uses `{axis_name}: {option}`, which {} no longer has.",
                    node.name, definition.name
                )));
            }
            None if migration.variant_options.contains_key(axis_name) => {}
            None => {
                return Err(required(format!(
                    "{} uses the `{axis_name}` variant, which {} no longer has.",
                    node.name, definition.name
                )));
            }
        }
    }
    instance.variants = variants;
    let mut props = BTreeMap::new();
    for (name, value) in &instance.props {
        let Some(property) = definition.properties.iter().find(|p| &p.name == name) else {
            continue;
        };
        if scalar_fits(property, value) {
            props.insert(name.clone(), value.clone());
        } else if let Some(migrated) = migration.property_values.get(name) {
            props.insert(name.clone(), migrated.clone());
        } else if property.required && property.default_value.is_none() {
            return Err(required(format!(
                "{} has a `{name}` value the new {} property type does not accept.",
                node.name, definition.name
            )));
        }
    }
    for property in &definition.properties {
        if property.required
            && property.default_value.is_none()
            && !props.contains_key(&property.name)
        {
            match migration.property_values.get(&property.name) {
                Some(value) => {
                    props.insert(property.name.clone(), value.clone());
                }
                None => {
                    return Err(required(format!(
                        "{} now requires `{}`, and {} has no value for it.",
                        definition.name, property.name, node.name
                    )));
                }
            }
        }
    }
    for (name, value) in &props {
        if let Some(property) = definition.properties.iter().find(|p| &p.name == name)
            && !scalar_fits(property, value)
        {
            return Err(at(
                ErrorCode::TypeMismatch,
                format!("migration.propertyValues.{name}"),
                format!("The migrated `{name}` value does not fit its property type."),
            ));
        }
    }
    instance.props = props;
    node.props
        .retain(|key, _| check_override(definition, key, "").is_ok());
    Ok(node)
}

/// An instance moved to another definition: keeps the variants and values
/// that still fit, fills required properties from defaults.
pub(crate) fn swap_instance(node: &Node, replacement: &ComponentDefinition) -> Result<Node> {
    let mut node = node.clone();
    let Some(instance) = node.instance.as_mut() else {
        return Ok(node);
    };
    instance.component_id = replacement.id.clone();
    instance.variants.retain(|axis, option| {
        replacement
            .variants
            .iter()
            .any(|known| &known.name == axis && known.options.iter().any(|o| o.name == *option))
    });
    instance.props.retain(|name, value| {
        replacement
            .properties
            .iter()
            .any(|property| &property.name == name && scalar_fits(property, value))
    });
    if let Some(missing) = replacement.properties.iter().find(|property| {
        property.required
            && property.default_value.is_none()
            && !instance.props.contains_key(&property.name)
    }) {
        return Err(at(
            ErrorCode::MigrationRequired,
            "",
            format!(
                "{} requires `{}`, which {} has no value for.",
                replacement.name, missing.name, node.name
            ),
        ));
    }
    node.props
        .retain(|key, _| check_override(replacement, key, "").is_ok());
    Ok(node)
}
