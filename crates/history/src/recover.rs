//! Recovering one idea: copying one historical artboard into a current page.
//!
//! The copy is returned as a write batch ([`Recovery::ops`]) for the write
//! engine, so it is validated, attributed and published like any other
//! write. Dependencies are handled in one of two ways:
//!
//! - [`RecoverMode::UseCurrentLibrary`] binds the copy to today's library.
//!   Only dependencies that no longer exist are imported.
//! - [`RecoverMode::PreserveAppearance`] also imports every dependency that
//!   changed since the checkpoint (and every variable that aliases one), so
//!   the copy looks exactly as it did.
//!
//! Imported dependencies always get new IDs and, where a name is taken, a
//! distinct name. The live library is never overwritten. Every binding that
//! differs from today's library is listed, imports first.

use crate::History;
use crate::error::{HistoryError, Result};
use crate::state::{ArtboardSnapshot, ProjectState};
use crate::store::SnapshotStore;
use delight_protocol::{
    AddAsset, Asset, AssetId, CollectionId, ComponentDefinition, ComponentId, CreateArtboard,
    CreateCollection, CreateComponent, CreateVariable, Expectations, InsertNodes, InstanceData,
    Interaction, Library, ModeId, NewMode, NewNode, Node, NodeId, Op, OperationId, PageId, Parent,
    PatchNode, Position, ProjectId, PropKey, PropValue, RecoverMode, ShadowsValue, StringValue,
    TokenRef, Typography, UpdateArtboard, Variable, VariableId, VariableValue, WriteRequest,
};
use delight_protocol::{ArtboardId, CheckpointId};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

/// Gap between the recovered artboard and the rightmost artboard on the
/// destination page, in canvas pixels.
pub const RECOVER_GAP: f64 = 80.0;

/// What to recover.
#[derive(Clone, Debug, PartialEq)]
pub struct RecoverRequest {
    pub checkpoint_id: CheckpointId,
    /// The artboard as it was in the checkpoint.
    pub artboard_id: ArtboardId,
    /// The current page to copy it into.
    pub page_id: PageId,
    pub mode: RecoverMode,
}

/// The kind of a dependency.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DependencyKind {
    Collection,
    Mode,
    Variable,
    Asset,
    Component,
}

/// How a historical binding differs from today's library.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BindingStatus {
    /// It no longer exists.
    Missing,
    /// It exists with a different value or definition.
    Changed,
}

/// What recover did about a differing binding.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BindingAction {
    /// Imported under a new ID; the copy uses the import.
    Imported,
    /// The copy uses today's version.
    UsesCurrent,
    /// Left out: an artboard mode choice whose mode or collection is gone,
    /// so the collection's default mode applies.
    Dropped,
}

/// A binding of the historical artboard that differs from today's library.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BindingDifference {
    pub kind: DependencyKind,
    /// The ID in the checkpoint.
    pub id: String,
    pub name: String,
    pub status: BindingStatus,
    pub action: BindingAction,
    /// The new ID, when imported.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub imported_id: Option<String>,
    /// The name the import was given, when it differs from `name`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub imported_name: Option<String>,
}

/// A recovery, ready to send through the write engine.
#[derive(Clone, Debug, PartialEq)]
pub struct Recovery {
    pub checkpoint_id: CheckpointId,
    pub source_artboard_id: ArtboardId,
    /// The ID of the copy.
    pub artboard_id: ArtboardId,
    pub page_id: PageId,
    pub mode: RecoverMode,
    /// Imports first, then the artboard, its nodes and their visibility and
    /// lock state.
    pub ops: Vec<Op>,
    /// Revisions the batch is made against.
    pub expect: Expectations,
    /// Bindings that differ from today's library, imports first.
    pub bindings: Vec<BindingDifference>,
    /// Historical node ID to the copy's node ID.
    pub node_ids: BTreeMap<NodeId, NodeId>,
}

impl Recovery {
    /// The write batch for this recovery.
    pub fn write_request(
        &self,
        project_id: ProjectId,
        operation_id: OperationId,
        label: Option<String>,
    ) -> WriteRequest {
        WriteRequest {
            project_id,
            operation_id,
            expect: self.expect.clone(),
            ops: self.ops.clone(),
            dry_run: false,
            label,
        }
    }

    /// The differing bindings that were imported.
    pub fn imported(&self) -> impl Iterator<Item = &BindingDifference> {
        self.bindings
            .iter()
            .filter(|binding| binding.action == BindingAction::Imported)
    }
}

impl<S: SnapshotStore> History<S> {
    /// Plans copying one historical artboard into a current page. Nothing is
    /// written: send [`Recovery::write_request`] through the write engine.
    pub fn recover(&self, request: &RecoverRequest, current: &ProjectState) -> Result<Recovery> {
        let record = self.record(&request.checkpoint_id)?;
        let manifest = self.manifest(&record)?;
        let key = manifest
            .artboards
            .get(&request.artboard_id)
            .ok_or_else(|| {
                HistoryError::not_found(format!(
                    "Checkpoint `{}` has no artboard `{}`.",
                    request.checkpoint_id, request.artboard_id
                ))
                .with_path("artboardId")
            })?;
        let source: ArtboardSnapshot = self.decode(key)?;
        let historical = self.library_from(&manifest)?;
        if current.page(&request.page_id).is_none() {
            return Err(HistoryError::not_found(format!(
                "There is no page `{}` to recover into.",
                request.page_id
            ))
            .with_path("pageId"));
        }
        let mut planner = Planner::new(&historical, current, request.mode);
        planner.collect(&source);
        Ok(planner.finish(request, &record.checkpoint.name, &source))
    }
}

/// Builds a recovery.
struct Planner<'a> {
    historical: &'a Library,
    current: &'a ProjectState,
    mode: RecoverMode,
    /// Dependency variables in dependency order: alias targets first.
    variable_order: Vec<VariableId>,
    /// Whether each dependency variable is imported.
    variable_import: BTreeMap<VariableId, bool>,
    visiting: BTreeSet<VariableId>,
    components: BTreeSet<ComponentId>,
    assets: BTreeSet<AssetId>,
}

impl<'a> Planner<'a> {
    fn new(historical: &'a Library, current: &'a ProjectState, mode: RecoverMode) -> Self {
        Self {
            historical,
            current,
            mode,
            variable_order: Vec::new(),
            variable_import: BTreeMap::new(),
            visiting: BTreeSet::new(),
            components: BTreeSet::new(),
            assets: BTreeSet::new(),
        }
    }

    /// Finds every dependency of the artboard and decides what to import.
    fn collect(&mut self, source: &ArtboardSnapshot) {
        for node in &source.nodes {
            for (key, value) in &node.props {
                match value {
                    PropValue::Token(token) => {
                        self.visit_variable(&token.variable_id);
                    }
                    PropValue::Shadows(shadows) => {
                        for token in shadow_tokens(shadows) {
                            self.visit_variable(&token.variable_id);
                        }
                    }
                    PropValue::String(text) if key.base() == "assetId" => {
                        if let Ok(id) = AssetId::parse(&text.value) {
                            self.assets.insert(id);
                        }
                    }
                    _ => {}
                }
            }
            if let Some(instance) = &node.instance {
                self.components.insert(instance.component_id.clone());
            }
        }
    }

    fn base_import(&self, status: Option<BindingStatus>) -> bool {
        match status {
            Some(BindingStatus::Missing) => true,
            Some(BindingStatus::Changed) => self.mode == RecoverMode::PreserveAppearance,
            None => false,
        }
    }

    /// Visits a variable and its alias targets. Returns whether it is
    /// imported: when it is missing, when it changed and appearance is
    /// preserved, or when anything it aliases is imported.
    fn visit_variable(&mut self, id: &VariableId) -> bool {
        if let Some(import) = self.variable_import.get(id) {
            return *import;
        }
        if !self.visiting.insert(id.clone()) {
            return false;
        }
        let historical = self.historical;
        let Some(variable) = historical.variables.iter().find(|v| &v.id == id) else {
            self.visiting.remove(id);
            return false;
        };
        let mut import = self.base_import(self.variable_status(variable));
        for target in variable_refs(variable) {
            if self.visit_variable(&target) {
                import = true;
            }
        }
        self.visiting.remove(id);
        self.variable_import.insert(id.clone(), import);
        self.variable_order.push(id.clone());
        import
    }

    fn variable_status(&self, historical: &Variable) -> Option<BindingStatus> {
        match self.current.variable(&historical.id) {
            None => Some(BindingStatus::Missing),
            Some(current)
                if current.values != historical.values
                    || current.value_type != historical.value_type =>
            {
                Some(BindingStatus::Changed)
            }
            Some(_) => None,
        }
    }

    fn component_status(&self, historical: &ComponentDefinition) -> Option<BindingStatus> {
        match self.current.component(&historical.id) {
            None => Some(BindingStatus::Missing),
            Some(current) if looks_different(current, historical) => Some(BindingStatus::Changed),
            Some(_) => None,
        }
    }

    fn asset_status(&self, historical: &Asset) -> Option<BindingStatus> {
        match self.current.asset(&historical.id) {
            None => Some(BindingStatus::Missing),
            Some(current)
                if current.sha256 != historical.sha256 || current.kind != historical.kind =>
            {
                Some(BindingStatus::Changed)
            }
            Some(_) => None,
        }
    }

    fn finish(
        self,
        request: &RecoverRequest,
        checkpoint_name: &str,
        source: &ArtboardSnapshot,
    ) -> Recovery {
        let historical = self.historical;
        let current = self.current;
        let mut names = TakenNames::new(&current.library);
        let mut remap = Remap::default();
        let mut imports: Vec<BindingDifference> = Vec::new();
        let mut kept: Vec<BindingDifference> = Vec::new();
        let mut ops: Vec<Op> = Vec::new();

        // Variables to import, in dependency order, and the collections they
        // need.
        let imported_variables: Vec<&Variable> = self
            .variable_order
            .iter()
            .filter(|id| self.variable_import.get(*id).copied().unwrap_or(false))
            .filter_map(|id| historical.variables.iter().find(|v| &v.id == id))
            .collect();
        let needed_collections: BTreeSet<&CollectionId> = imported_variables
            .iter()
            .map(|variable| &variable.collection_id)
            .filter(|id| current.collection(id).is_none())
            .collect();
        for id in needed_collections {
            let Some(collection) = historical.collections.iter().find(|c| &c.id == id) else {
                continue;
            };
            let new_id = CollectionId::generate();
            let name = names.collection(&collection.name);
            let mut modes: Vec<NewMode> = Vec::with_capacity(collection.modes.len());
            let default_first = collection
                .modes
                .iter()
                .filter(|mode| mode.id == collection.default_mode_id)
                .chain(
                    collection
                        .modes
                        .iter()
                        .filter(|mode| mode.id != collection.default_mode_id),
                );
            for mode in default_first {
                let new_mode = ModeId::generate();
                remap.modes.insert(mode.id.clone(), new_mode.clone());
                modes.push(NewMode {
                    id: Some(new_mode),
                    name: mode.name.clone(),
                });
            }
            remap
                .collections
                .insert(collection.id.clone(), new_id.clone());
            ops.push(Op::CreateCollection(CreateCollection {
                id: Some(new_id.clone()),
                name: name.clone(),
                modes,
            }));
            imports.push(difference(
                DependencyKind::Collection,
                collection.id.as_str(),
                &collection.name,
                BindingStatus::Missing,
                Some((new_id.to_string(), name)),
            ));
        }

        // Every imported variable gets its new ID before any value is
        // remapped, so aliases between imports point at the imports.
        for variable in &imported_variables {
            remap
                .variables
                .insert(variable.id.clone(), VariableId::generate());
        }
        for variable in &imported_variables {
            let status = self
                .variable_status(variable)
                .unwrap_or(BindingStatus::Changed);
            let new_id = remap.variables[&variable.id].clone();
            let name = names.variable(&variable.name);
            let css_name = names.css(&variable.css_name);
            let (collection_id, values) = self.import_values(variable, &remap);
            ops.push(Op::CreateVariable(CreateVariable {
                id: Some(new_id.clone()),
                collection_id,
                name: name.clone(),
                value_type: variable.value_type,
                tier: variable.tier,
                values,
                css_name: Some(css_name),
                description: variable.description.clone(),
            }));
            imports.push(difference(
                DependencyKind::Variable,
                variable.id.as_str(),
                &variable.name,
                status,
                Some((new_id.to_string(), name)),
            ));
        }
        for id in &self.variable_order {
            if self.variable_import.get(id).copied().unwrap_or(false) {
                continue;
            }
            let Some(variable) = historical.variables.iter().find(|v| &v.id == id) else {
                continue;
            };
            if let Some(status) = self.variable_status(variable) {
                kept.push(difference(
                    DependencyKind::Variable,
                    variable.id.as_str(),
                    &variable.name,
                    status,
                    None,
                ));
            }
        }

        // Assets.
        for id in &self.assets {
            let Some(asset) = historical.assets.iter().find(|a| &a.id == id) else {
                continue;
            };
            let Some(status) = self.asset_status(asset) else {
                continue;
            };
            if self.base_import(Some(status)) {
                let new_id = AssetId::generate();
                remap.assets.insert(asset.id.clone(), new_id.clone());
                let mut copy = asset.clone();
                copy.id = new_id.clone();
                ops.push(Op::AddAsset(AddAsset { asset: copy }));
                imports.push(difference(
                    DependencyKind::Asset,
                    asset.id.as_str(),
                    &asset.name,
                    status,
                    Some((new_id.to_string(), asset.name.clone())),
                ));
            } else {
                kept.push(difference(
                    DependencyKind::Asset,
                    asset.id.as_str(),
                    &asset.name,
                    status,
                    None,
                ));
            }
        }

        // Components. New IDs first, so slot rules between imports point at
        // the imports.
        let component_plan: Vec<(&ComponentDefinition, BindingStatus, bool)> = self
            .components
            .iter()
            .filter_map(|id| historical.components.iter().find(|c| &c.id == id))
            .filter_map(|component| {
                self.component_status(component)
                    .map(|status| (component, status, self.base_import(Some(status))))
            })
            .collect();
        for (component, _, import) in &component_plan {
            if *import {
                remap
                    .components
                    .insert(component.id.clone(), ComponentId::generate());
            }
        }
        for (component, status, import) in component_plan {
            if !import {
                kept.push(difference(
                    DependencyKind::Component,
                    component.id.as_str(),
                    &component.name,
                    status,
                    None,
                ));
                continue;
            }
            let new_id = remap.components[&component.id].clone();
            let name = names.component(&component.name);
            let mut copy = component.clone();
            copy.id = new_id.clone();
            copy.name = name.clone();
            copy.specimen_artboard_id = None;
            copy.protected = false;
            copy.revision = 0;
            for slot in &mut copy.slots {
                for allowed in &mut slot.allowed_components {
                    *allowed = remap.component(allowed);
                }
            }
            ops.push(Op::CreateComponent(CreateComponent {
                definition: Box::new(copy),
            }));
            imports.push(difference(
                DependencyKind::Component,
                component.id.as_str(),
                &component.name,
                status,
                Some((new_id.to_string(), name)),
            ));
        }

        // The artboard's mode choices.
        let mut modes = BTreeMap::new();
        for (collection_id, mode_id) in &source.artboard.modes {
            if let Some(new_collection) = remap.collections.get(collection_id) {
                if let Some(new_mode) = remap.modes.get(mode_id) {
                    modes.insert(new_collection.clone(), new_mode.clone());
                }
                continue;
            }
            let live = current.collection(collection_id);
            let mode_exists = live.is_some_and(|c| c.modes.iter().any(|m| &m.id == mode_id));
            if mode_exists {
                modes.insert(collection_id.clone(), mode_id.clone());
                continue;
            }
            let historical_collection = historical
                .collections
                .iter()
                .find(|c| &c.id == collection_id);
            let (kind, id, name) = match (live, historical_collection) {
                (None, Some(collection)) => (
                    DependencyKind::Collection,
                    collection_id.to_string(),
                    collection.name.clone(),
                ),
                (None, None) => (
                    DependencyKind::Collection,
                    collection_id.to_string(),
                    collection_id.to_string(),
                ),
                (Some(_), collection) => (
                    DependencyKind::Mode,
                    mode_id.to_string(),
                    collection
                        .and_then(|c| c.modes.iter().find(|m| &m.id == mode_id))
                        .map_or_else(|| mode_id.to_string(), |m| m.name.clone()),
                ),
            };
            kept.push(BindingDifference {
                kind,
                id,
                name,
                status: BindingStatus::Missing,
                action: BindingAction::Dropped,
                imported_id: None,
                imported_name: None,
            });
        }

        // The artboard itself, placed right of the destination page's
        // rightmost artboard.
        let artboard = &source.artboard;
        let new_artboard = ArtboardId::generate();
        let (x, y) = placement(current, &request.page_id, artboard.x, artboard.y);
        ops.push(Op::CreateArtboard(CreateArtboard {
            id: Some(new_artboard.clone()),
            page_id: request.page_id.clone(),
            name: format!("{} ({checkpoint_name})", artboard.name),
            x,
            y,
            width: artboard.width,
            height: artboard.height,
            modes,
        }));
        if artboard.locked {
            ops.push(Op::UpdateArtboard(UpdateArtboard {
                artboard_id: new_artboard.clone(),
                name: None,
                x: None,
                y: None,
                width: None,
                height: None,
                modes: None,
                locked: Some(true),
                flow: None,
                remove_flow: false,
            }));
        }

        // Its nodes, parents first and siblings in order, with new IDs.
        let ordered = ordered_nodes(&source.nodes);
        let node_ids: BTreeMap<NodeId, NodeId> = ordered
            .iter()
            .map(|(node, _)| (node.id.clone(), NodeId::generate()))
            .collect();
        let new_nodes: Vec<NewNode> = ordered
            .iter()
            .map(|(node, parent)| NewNode {
                id: Some(node_ids[&node.id].clone()),
                parent_id: parent.map(|parent| node_ids[parent].clone()),
                kind: node.kind,
                name: node.name.clone(),
                props: node
                    .props
                    .iter()
                    .map(|(key, value)| (key.clone(), remap.prop(key, value)))
                    .collect(),
                instance: node.instance.as_ref().map(|instance| InstanceData {
                    component_id: remap.component(&instance.component_id),
                    variants: instance.variants.clone(),
                    props: instance.props.clone(),
                }),
                slot: node.slot.clone(),
                interactions: recovered_interactions(
                    node,
                    &node_ids,
                    &artboard.id,
                    &new_artboard,
                    self.current,
                    &ValueTargets {
                        recovered: &source.nodes,
                        historical: self.historical,
                        remap: &remap,
                    },
                ),
            })
            .collect();
        if !new_nodes.is_empty() {
            ops.push(Op::InsertNodes(InsertNodes {
                parent: Parent {
                    artboard_id: new_artboard.clone(),
                    node_id: None,
                },
                position: Position::End,
                nodes: new_nodes,
            }));
        }
        for (node, _) in &ordered {
            if node.visible && !node.locked {
                continue;
            }
            ops.push(Op::PatchNode(PatchNode {
                node_id: node_ids[&node.id].clone(),
                name: None,
                visible: (!node.visible).then_some(false),
                locked: node.locked.then_some(true),
                set: BTreeMap::new(),
                unset: Vec::new(),
                interactions: None,
            }));
        }

        let imports_library = !imports.is_empty();
        imports.extend(kept);
        Recovery {
            checkpoint_id: request.checkpoint_id.clone(),
            source_artboard_id: artboard.id.clone(),
            artboard_id: new_artboard,
            page_id: request.page_id.clone(),
            mode: request.mode,
            ops,
            expect: Expectations {
                generation: current.project.generation,
                artboards: BTreeMap::new(),
                library: imports_library.then_some(current.project.library_revision),
                document: Some(current.project.document_revision),
            },
            bindings: imports,
            node_ids,
        }
    }

    /// The collection an imported variable goes into and its values per mode
    /// of that collection.
    fn import_values(
        &self,
        variable: &Variable,
        remap: &Remap,
    ) -> (CollectionId, BTreeMap<ModeId, VariableValue>) {
        if let Some(new_collection) = remap.collections.get(&variable.collection_id) {
            let values = variable
                .values
                .iter()
                .filter_map(|(mode, value)| {
                    remap
                        .modes
                        .get(mode)
                        .map(|new_mode| (new_mode.clone(), remap.variable_value(value)))
                })
                .collect();
            return (new_collection.clone(), values);
        }
        // The collection still exists: give every one of its modes today a
        // value, taking the historical value for modes that existed then and
        // the historical default mode's value for new ones.
        let live = self.current.collection(&variable.collection_id);
        let historical_default = self
            .historical
            .collections
            .iter()
            .find(|c| c.id == variable.collection_id)
            .and_then(|c| variable.values.get(&c.default_mode_id))
            .or_else(|| variable.values.values().next());
        let values = match live {
            Some(collection) => collection
                .modes
                .iter()
                .filter_map(|mode| {
                    variable
                        .values
                        .get(&mode.id)
                        .or(historical_default)
                        .map(|value| (mode.id.clone(), remap.variable_value(value)))
                })
                .collect(),
            None => variable
                .values
                .iter()
                .map(|(mode, value)| (mode.clone(), remap.variable_value(value)))
                .collect(),
        };
        (variable.collection_id.clone(), values)
    }
}

/// Historical IDs to imported IDs.
#[derive(Default)]
struct Remap {
    collections: BTreeMap<CollectionId, CollectionId>,
    modes: BTreeMap<ModeId, ModeId>,
    variables: BTreeMap<VariableId, VariableId>,
    components: BTreeMap<ComponentId, ComponentId>,
    assets: BTreeMap<AssetId, AssetId>,
}

impl Remap {
    fn variable(&self, id: &VariableId) -> VariableId {
        self.variables.get(id).unwrap_or(id).clone()
    }

    fn component(&self, id: &ComponentId) -> ComponentId {
        self.components.get(id).unwrap_or(id).clone()
    }

    fn token(&self, value: &PropValue) -> PropValue {
        match value {
            PropValue::Token(token) => PropValue::Token(TokenRef {
                variable_id: self.variable(&token.variable_id),
            }),
            PropValue::Shadows(shadows) => PropValue::Shadows(self.shadows(shadows)),
            other => other.clone(),
        }
    }

    /// Shadows with their color tokens pointing at imports.
    fn shadows(&self, shadows: &ShadowsValue) -> ShadowsValue {
        ShadowsValue {
            value: shadows
                .value
                .iter()
                .map(|shadow| {
                    let mut copy = shadow.clone();
                    copy.color_token = shadow.color_token.as_ref().map(|token| TokenRef {
                        variable_id: self.variable(&token.variable_id),
                    });
                    copy
                })
                .collect(),
        }
    }

    fn prop(&self, key: &PropKey, value: &PropValue) -> PropValue {
        match value {
            PropValue::String(text) if key.base() == "assetId" => {
                let imported = AssetId::parse(&text.value)
                    .ok()
                    .and_then(|id| self.assets.get(&id));
                match imported {
                    Some(id) => PropValue::String(StringValue {
                        value: id.to_string(),
                    }),
                    None => value.clone(),
                }
            }
            other => self.token(other),
        }
    }

    fn variable_value(&self, value: &VariableValue) -> VariableValue {
        match value {
            VariableValue::Alias(token) => VariableValue::Alias(TokenRef {
                variable_id: self.variable(&token.variable_id),
            }),
            VariableValue::Typography(typography) => VariableValue::Typography(Typography {
                font_family: self.token(&typography.font_family),
                font_weight: self.token(&typography.font_weight),
                font_size: self.token(&typography.font_size),
                line_height: self.token(&typography.line_height),
                letter_spacing: self.token(&typography.letter_spacing),
            }),
            VariableValue::Shadow(shadows) => VariableValue::Shadow(self.shadows(shadows)),
            other => other.clone(),
        }
    }
}

/// Names already used in the live library, plus those given to imports.
struct TakenNames {
    collections: BTreeSet<String>,
    variables: BTreeSet<String>,
    css: BTreeSet<String>,
    components: BTreeSet<String>,
}

impl TakenNames {
    fn new(library: &Library) -> Self {
        Self {
            collections: library.collections.iter().map(|c| c.name.clone()).collect(),
            variables: library.variables.iter().map(|v| v.name.clone()).collect(),
            css: library
                .variables
                .iter()
                .map(|v| v.css_name.clone())
                .collect(),
            components: library.components.iter().map(|c| c.name.clone()).collect(),
        }
    }

    fn collection(&mut self, name: &str) -> String {
        unique(name, &mut self.collections, |base, n| {
            if n == 1 {
                format!("{base} (recovered)")
            } else {
                format!("{base} (recovered {n})")
            }
        })
    }

    fn variable(&mut self, name: &str) -> String {
        unique(name, &mut self.variables, |base, n| {
            if n == 1 {
                format!("{base}.recovered")
            } else {
                format!("{base}.recovered{n}")
            }
        })
    }

    fn css(&mut self, name: &str) -> String {
        unique(name, &mut self.css, |base, n| {
            if n == 1 {
                format!("{base}-recovered")
            } else {
                format!("{base}-recovered-{n}")
            }
        })
    }

    fn component(&mut self, name: &str) -> String {
        unique(name, &mut self.components, |base, n| {
            if n == 1 {
                format!("{base}Recovered")
            } else {
                format!("{base}Recovered{n}")
            }
        })
    }
}

fn unique(
    base: &str,
    taken: &mut BTreeSet<String>,
    variant: impl Fn(&str, usize) -> String,
) -> String {
    let mut candidate = base.to_owned();
    let mut n = 1;
    while taken.contains(&candidate) {
        candidate = variant(base, n);
        n += 1;
    }
    taken.insert(candidate.clone());
    candidate
}

fn difference(
    kind: DependencyKind,
    id: &str,
    name: &str,
    status: BindingStatus,
    imported: Option<(String, String)>,
) -> BindingDifference {
    let (action, imported_id, imported_name) = match imported {
        Some((new_id, new_name)) => {
            let renamed = (new_name != name).then_some(new_name);
            (BindingAction::Imported, Some(new_id), renamed)
        }
        None => (BindingAction::UsesCurrent, None, None),
    };
    BindingDifference {
        kind,
        id: id.to_owned(),
        name: name.to_owned(),
        status,
        action,
        imported_id,
        imported_name,
    }
}

/// Whether two definitions of a component would render differently.
fn looks_different(a: &ComponentDefinition, b: &ComponentDefinition) -> bool {
    a.base_classes != b.base_classes
        || a.variants != b.variants
        || a.tsx != b.tsx
        || a.properties != b.properties
        || a.slots != b.slots
        || a.override_rules != b.override_rules
}

/// Variables a variable refers to: alias targets and typography bindings.
fn variable_refs(variable: &Variable) -> Vec<VariableId> {
    let mut refs = Vec::new();
    for value in variable.values.values() {
        match value {
            VariableValue::Alias(token) => refs.push(token.variable_id.clone()),
            VariableValue::Typography(typography) => {
                for field in [
                    &typography.font_family,
                    &typography.font_weight,
                    &typography.font_size,
                    &typography.line_height,
                    &typography.letter_spacing,
                ] {
                    if let PropValue::Token(token) = field {
                        refs.push(token.variable_id.clone());
                    }
                }
            }
            VariableValue::Shadow(shadows) => {
                refs.extend(shadow_tokens(shadows).map(|token| token.variable_id.clone()));
            }
            _ => {}
        }
    }
    refs
}

/// The color tokens bound inside shadows.
fn shadow_tokens(shadows: &ShadowsValue) -> impl Iterator<Item = &TokenRef> {
    shadows
        .value
        .iter()
        .filter_map(|shadow| shadow.color_token.as_ref())
}

/// A recovered layer's prototype interactions. A link to a layer of the
/// recovered artboard points at its copy, and a link to the artboard itself
/// at the copy of the artboard. A link to a screen or layer that exists
/// neither in the copy nor in the project today is left out, since the
/// write would refuse it.
fn recovered_interactions(
    node: &Node,
    node_ids: &BTreeMap<NodeId, NodeId>,
    source: &ArtboardId,
    copy: &ArtboardId,
    current: &ProjectState,
    values: &ValueTargets<'_>,
) -> Vec<Interaction> {
    if node.interactions.is_empty() {
        return Vec::new();
    }
    let mut list: Vec<Interaction> = node
        .interactions
        .iter()
        .filter(|interaction| {
            let screen = interaction
                .artboard()
                .is_none_or(|id| id == source || current.artboard(id).is_some());
            let layer = match interaction.node() {
                None => true,
                Some(id) => {
                    node_ids.contains_key(id)
                        || current
                            .artboards
                            .iter()
                            .any(|snapshot| snapshot.node(id).is_some())
                }
            };
            screen && layer && values.fits(node, interaction, current)
        })
        .cloned()
        .collect();
    delight_protocol::remap_interactions(&mut list, node_ids);
    delight_protocol::remap_screens(&mut list, &BTreeMap::from([(source.clone(), copy.clone())]));
    list
}

/// What a recovered `set` or `toggle` is checked against: the instance it
/// changes, from the recovered artboard or the project today, and the
/// definition that instance will link to after the write (an imported copy
/// of the historical one, or today's).
struct ValueTargets<'a> {
    recovered: &'a [Node],
    historical: &'a Library,
    remap: &'a Remap,
}

impl ValueTargets<'_> {
    /// Whether a `set` or `toggle` still fits; any other interaction does.
    fn fits(&self, node: &Node, interaction: &Interaction, current: &ProjectState) -> bool {
        let (name, value) = match &interaction.action {
            delight_protocol::Action::Set(action) => (&action.name, Some(&action.value)),
            delight_protocol::Action::Toggle(action) => (&action.name, None),
            _ => return true,
        };
        let target = match interaction.node() {
            None => Some(node),
            Some(id) => self.recovered.iter().find(|n| n.id == *id).or_else(|| {
                current
                    .artboards
                    .iter()
                    .find_map(|snapshot| snapshot.node(id))
            }),
        };
        let recovered = target.is_some_and(|t| self.recovered.iter().any(|n| n.id == t.id));
        let Some(component) = target
            .and_then(|target| target.instance.as_ref())
            .map(|instance| &instance.component_id)
        else {
            return false;
        };
        let definition = if recovered && self.remap.components.contains_key(component) {
            self.historical
                .components
                .iter()
                .find(|c| &c.id == component)
        } else {
            current
                .library
                .components
                .iter()
                .find(|c| &c.id == component)
        };
        match (definition, value) {
            (Some(definition), Some(value)) => delight_protocol::set_fits(definition, name, value),
            (Some(definition), None) => delight_protocol::toggle_fits(definition, name),
            (None, _) => false,
        }
    }
}

/// Where the copy goes: right of the rightmost artboard on the page, level
/// with the topmost, or where it was if the page is empty.
fn placement(current: &ProjectState, page_id: &PageId, x: f64, y: f64) -> (f64, f64) {
    let on_page: Vec<_> = current
        .artboards
        .iter()
        .map(|snapshot| &snapshot.artboard)
        .filter(|artboard| &artboard.page_id == page_id)
        .collect();
    if on_page.is_empty() {
        return (x, y);
    }
    let right = on_page
        .iter()
        .map(|artboard| artboard.x + artboard.width)
        .fold(f64::NEG_INFINITY, f64::max);
    let top = on_page
        .iter()
        .map(|artboard| artboard.y)
        .fold(f64::INFINITY, f64::min);
    (right + RECOVER_GAP, top)
}

/// Nodes with parents before children and siblings in order, each with the
/// parent it is inserted under. A node whose parent is missing, or that sits
/// in a parent cycle, goes directly in the artboard.
fn ordered_nodes(nodes: &[Node]) -> Vec<(&Node, Option<&NodeId>)> {
    let ids: BTreeSet<&NodeId> = nodes.iter().map(|node| &node.id).collect();
    let mut children: BTreeMap<Option<&NodeId>, Vec<&Node>> = BTreeMap::new();
    for node in nodes {
        let parent = node
            .parent_id
            .as_ref()
            .filter(|parent| ids.contains(parent));
        children.entry(parent).or_default().push(node);
    }
    for siblings in children.values_mut() {
        siblings.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));
    }
    let mut out: Vec<(&Node, Option<&NodeId>)> = Vec::with_capacity(nodes.len());
    let mut placed: BTreeSet<&NodeId> = BTreeSet::new();
    let mut stack: Vec<(&Node, Option<&NodeId>)> = Vec::new();
    let mut roots: Vec<&Node> = children.get(&None).cloned().unwrap_or_default();
    // Nodes unreachable from the artboard (a parent cycle) become roots too.
    let mut pending: Vec<&Node> = Vec::new();
    loop {
        for root in roots.drain(..).rev() {
            stack.push((root, None));
        }
        while let Some((node, parent)) = stack.pop() {
            if !placed.insert(&node.id) {
                continue;
            }
            out.push((node, parent));
            if let Some(kids) = children.get(&Some(&node.id)) {
                for kid in kids.iter().rev() {
                    stack.push((kid, Some(&node.id)));
                }
            }
        }
        if out.len() == nodes.len() {
            break;
        }
        pending.clear();
        pending.extend(nodes.iter().filter(|node| !placed.contains(&node.id)));
        pending.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));
        match pending.first() {
            Some(&first) => roots.push(first),
            None => break,
        }
    }
    out
}
