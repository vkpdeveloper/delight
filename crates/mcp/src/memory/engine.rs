//! The stand-in's write path: checks expectations, applies a batch to a copy
//! of the project and reports what changed. It covers the ops the tools'
//! walkthrough needs; the real engine (W1-03) covers all of them.
//!
//! TSX ops, wrapping, unbinding and some page and library ops answer
//! `invalid_op` with a note that the stand-in does not support them.

use super::order::keys_after;
use super::state::ProjectState;
use crate::util::now_rfc3339;
use delight_protocol::{
    Actor, Artboard, ArtboardId, AssetId, ChangeSummary, CreatedEntity, CurrentRevisions,
    DryRunReport, EntityKind, ErrorCode, ExceptionId, NewNode, Node, NodeId, NodeKind, Op, OpScope,
    Page, PageId, PolicyException, Position, PropKey, PropValue, ProtocolError, Variable,
    VariableId, WriteRequest,
};
use std::collections::{BTreeMap, BTreeSet};

/// A batch applied to a copy of the project.
pub struct Applied {
    pub state: ProjectState,
    pub created: Vec<CreatedEntity>,
    /// Artboards whose revision the batch advanced.
    pub artboards: BTreeMap<ArtboardId, u64>,
    /// Nodes created or changed, in op order (for the link and cursor).
    pub changed_nodes: Vec<NodeId>,
    /// The artboard of the first changed node or artboard.
    pub focus_artboard: Option<ArtboardId>,
    pub summary: ChangeSummary,
    pub report: DryRunReport,
}

fn op_error(index: usize, code: ErrorCode, message: impl Into<String>) -> ProtocolError {
    let mut error = ProtocolError::new(code, message);
    error.details.op_index = Some(index as u32);
    error
}

fn unsupported(index: usize, op: &str) -> ProtocolError {
    let mut error = op_error(
        index,
        ErrorCode::InvalidOp,
        format!("`{op}` is not supported by the in-memory stand-in."),
    );
    error.details.next_action =
        Some("Use node, artboard and page ops the stand-in supports.".into());
    error
}

/// The current revisions, for `stale_revision` errors.
pub fn current_revisions(state: &ProjectState) -> CurrentRevisions {
    CurrentRevisions {
        generation: state.project.generation,
        document_revision: state.project.document_revision,
        library_revision: state.project.library_revision,
        artboards: state
            .artboards
            .iter()
            .map(|artboard| (artboard.id.clone(), artboard.revision))
            .collect(),
    }
}

fn stale(state: &ProjectState, code: ErrorCode, message: String) -> ProtocolError {
    let mut error = ProtocolError::new(code, message);
    error.details.current = Some(current_revisions(state));
    error.details.next_action = Some(
        "Read the target again, rebase your change on it and retry with the new revisions.".into(),
    );
    error
}

/// Checks the batch's expectations against the current revisions.
pub fn check_expectations(
    state: &ProjectState,
    request: &WriteRequest,
) -> Result<(), ProtocolError> {
    let expect = &request.expect;
    if expect.generation != state.project.generation {
        return Err(stale(
            state,
            ErrorCode::StaleGeneration,
            format!(
                "A checkpoint was restored: the generation is {}, not {}.",
                state.project.generation, expect.generation
            ),
        ));
    }
    for (artboard_id, revision) in &expect.artboards {
        let Some(artboard) = state.artboard(artboard_id) else {
            return Err(crate::util::not_found("artboard", artboard_id.as_str()));
        };
        if artboard.revision != *revision {
            return Err(stale(
                state,
                ErrorCode::StaleRevision,
                format!(
                    "Artboard `{artboard_id}` is at revision {}, not {revision}.",
                    artboard.revision
                ),
            ));
        }
    }
    if let Some(document) = expect
        .document
        .filter(|document| *document != state.project.document_revision)
    {
        return Err(stale(
            state,
            ErrorCode::StaleRevision,
            format!(
                "The document is at revision {}, not {document}.",
                state.project.document_revision
            ),
        ));
    }
    if let Some(library) = expect
        .library
        .filter(|library| *library != state.project.library_revision)
    {
        return Err(stale(
            state,
            ErrorCode::StaleRevision,
            format!(
                "The library is at revision {}, not {library}.",
                state.project.library_revision
            ),
        ));
    }
    Ok(())
}

struct Batch<'a> {
    request: &'a WriteRequest,
    state: ProjectState,
    created: Vec<CreatedEntity>,
    touched: BTreeSet<ArtboardId>,
    new_artboards: BTreeSet<ArtboardId>,
    changed_nodes: Vec<NodeId>,
    focus_artboard: Option<ArtboardId>,
    document_changed: bool,
    library_changed: bool,
    summary: ChangeSummary,
    affected_variables: BTreeSet<VariableId>,
}

/// Applies `request` to a copy of `state` as `actor`.
pub fn apply(
    state: &ProjectState,
    request: &WriteRequest,
    actor: &Actor,
) -> Result<Applied, ProtocolError> {
    check_expectations(state, request)?;
    let mut batch = Batch {
        request,
        state: state.clone(),
        created: Vec::new(),
        touched: BTreeSet::new(),
        new_artboards: BTreeSet::new(),
        changed_nodes: Vec::new(),
        focus_artboard: None,
        document_changed: false,
        library_changed: false,
        summary: ChangeSummary::default(),
        affected_variables: BTreeSet::new(),
    };
    for (index, op) in request.ops.iter().enumerate() {
        batch.check_scope(index, op)?;
        batch.apply_op(index, op, actor)?;
    }
    Ok(batch.finish(actor))
}

impl Batch<'_> {
    fn check_scope(&self, index: usize, op: &Op) -> Result<(), ProtocolError> {
        let expect = &self.request.expect;
        match op.scope() {
            OpScope::Artboard => {
                let artboard = self.op_artboard(index, op)?;
                if self.new_artboards.contains(&artboard) {
                    return Ok(());
                }
                if !expect.artboards.contains_key(&artboard) {
                    let mut error = op_error(
                        index,
                        ErrorCode::InvalidRequest,
                        format!(
                            "This op changes artboard `{artboard}`; name its revision in `expect.artboards`."
                        ),
                    );
                    error.details.path = Some("expect.artboards".into());
                    error.details.next_action = Some(
                        "Read the artboard and pass the `artboardRevision` it returns.".into(),
                    );
                    return Err(error);
                }
                let locked = self.state.artboard(&artboard).is_some_and(|ab| ab.locked);
                let unlocking =
                    matches!(op, Op::UpdateArtboard(update) if update.locked == Some(false));
                if locked && !unlocking {
                    return Err(op_error(
                        index,
                        ErrorCode::Locked,
                        format!("Artboard `{artboard}` is locked."),
                    ));
                }
                Ok(())
            }
            OpScope::Document if expect.document.is_none() => {
                let mut error = op_error(
                    index,
                    ErrorCode::InvalidRequest,
                    "Page, artboard placement and project ops need `expect.document`.",
                );
                error.details.path = Some("expect.document".into());
                Err(error)
            }
            OpScope::Library if expect.library.is_none() => {
                let mut error = op_error(
                    index,
                    ErrorCode::InvalidRequest,
                    "Library ops need `expect.library`.",
                );
                error.details.path = Some("expect.library".into());
                Err(error)
            }
            _ => Ok(()),
        }
    }

    fn node_index(&self, index: usize, id: &NodeId) -> Result<usize, ProtocolError> {
        self.state
            .nodes
            .iter()
            .position(|node| node.id == *id)
            .ok_or_else(|| {
                let mut error = crate::util::not_found("node", id.as_str());
                error.details.op_index = Some(index as u32);
                error
            })
    }

    fn op_artboard(&self, index: usize, op: &Op) -> Result<ArtboardId, ProtocolError> {
        let node_artboard = |id: &NodeId| -> Result<ArtboardId, ProtocolError> {
            let position = self.node_index(index, id)?;
            Ok(self.state.nodes[position].artboard_id.clone())
        };
        let first = |ids: &[NodeId]| -> Result<ArtboardId, ProtocolError> {
            let id = ids
                .first()
                .ok_or_else(|| op_error(index, ErrorCode::InvalidOp, "The op names no nodes."))?;
            node_artboard(id)
        };
        match op {
            Op::InsertNodes(op) => Ok(op.parent.artboard_id.clone()),
            Op::InsertTsx(op) => Ok(op.parent.artboard_id.clone()),
            Op::MoveNodes(op) => Ok(op.parent.artboard_id.clone()),
            Op::PatchNode(op) => node_artboard(&op.node_id),
            Op::UnwrapNode(op) => node_artboard(&op.node_id),
            Op::ReplaceTsx(op) => node_artboard(&op.node_id),
            Op::SetInstance(op) => node_artboard(&op.node_id),
            Op::UnbindProps(op) => node_artboard(&op.node_id),
            Op::WrapNodes(op) => first(&op.node_ids),
            Op::DeleteNodes(op) => first(&op.node_ids),
            Op::DuplicateNodes(op) => match &op.parent {
                Some(parent) => Ok(parent.artboard_id.clone()),
                None => first(&op.node_ids),
            },
            Op::UpdateArtboard(op) => Ok(op.artboard_id.clone()),
            _ => Err(op_error(index, ErrorCode::Internal, "Not an artboard op.")),
        }
    }

    fn touch_node(&mut self, id: &NodeId, artboard: &ArtboardId) {
        self.touched.insert(artboard.clone());
        if self.focus_artboard.is_none() {
            self.focus_artboard = Some(artboard.clone());
        }
        if !self.changed_nodes.contains(id) {
            self.changed_nodes.push(id.clone());
        }
    }

    fn created(&mut self, kind: EntityKind, id: String) {
        self.summary.created += 1;
        self.created.push(CreatedEntity { kind, id });
    }

    fn check_props(
        index: usize,
        props: &BTreeMap<PropKey, PropValue>,
    ) -> Result<(), ProtocolError> {
        for key in props.keys() {
            if !key.is_valid() {
                let mut error = op_error(
                    index,
                    ErrorCode::UnknownProperty,
                    format!("`{}` is not a registered property.", key.as_str()),
                );
                error.details.path = Some(format!("ops[{index}].{}", key.as_str()));
                return Err(error);
            }
        }
        Ok(())
    }

    fn sibling_keys(
        &self,
        artboard: &ArtboardId,
        parent: Option<&NodeId>,
        skip: &[NodeId],
    ) -> Vec<(String, String)> {
        let mut siblings: Vec<(String, String)> = self
            .state
            .nodes
            .iter()
            .filter(|node| {
                node.artboard_id == *artboard
                    && node.parent_id.as_ref() == parent
                    && !skip.contains(&node.id)
            })
            .map(|node| (node.id.to_string(), node.order.clone()))
            .collect();
        siblings.sort_by(|a, b| a.1.cmp(&b.1));
        siblings
    }

    fn apply_op(&mut self, index: usize, op: &Op, actor: &Actor) -> Result<(), ProtocolError> {
        match op {
            Op::InsertNodes(insert) => {
                let parent = insert.parent.node_id.clone();
                if let Some(parent) = &parent {
                    self.node_index(index, parent)?;
                }
                self.insert_nodes(
                    index,
                    &insert.parent.artboard_id,
                    parent.as_ref(),
                    &insert.position,
                    &insert.nodes,
                )
            }
            Op::PatchNode(patch) => {
                Self::check_props(index, &patch.set)?;
                let position = self.node_index(index, &patch.node_id)?;
                let node = &mut self.state.nodes[position];
                if let Some(name) = &patch.name {
                    node.name.clone_from(name);
                }
                if let Some(visible) = patch.visible {
                    node.visible = visible;
                }
                if let Some(locked) = patch.locked {
                    node.locked = locked;
                }
                for (key, value) in &patch.set {
                    if let PropValue::Token(token) = value {
                        self.affected_variables.insert(token.variable_id.clone());
                    }
                    node.props.insert(key.clone(), value.clone());
                }
                for key in &patch.unset {
                    node.props.remove(key);
                }
                if let Some(interactions) = &patch.interactions {
                    node.interactions = interactions
                        .iter()
                        .map(delight_protocol::Interaction::normalized)
                        .collect();
                }
                let artboard = node.artboard_id.clone();
                self.summary.updated += 1;
                self.touch_node(&patch.node_id, &artboard);
                Ok(())
            }
            Op::MoveNodes(movement) => {
                let parent = movement.parent.node_id.clone();
                for id in &movement.node_ids {
                    self.node_index(index, id)?;
                }
                let siblings = self.sibling_keys(
                    &movement.parent.artboard_id,
                    parent.as_ref(),
                    &movement.node_ids,
                );
                let keys = keys_for(
                    index,
                    &siblings,
                    &movement.position,
                    movement.node_ids.len(),
                )?;
                for (id, key) in movement.node_ids.iter().zip(keys) {
                    let position = self.node_index(index, id)?;
                    let node = &mut self.state.nodes[position];
                    node.parent_id.clone_from(&parent);
                    node.artboard_id = movement.parent.artboard_id.clone();
                    node.order = key;
                    self.summary.updated += 1;
                    let artboard = movement.parent.artboard_id.clone();
                    self.touch_node(id, &artboard);
                }
                Ok(())
            }
            Op::DeleteNodes(delete) => {
                let mut doomed: BTreeSet<NodeId> = BTreeSet::new();
                for id in &delete.node_ids {
                    let position = self.node_index(index, id)?;
                    let artboard = self.state.nodes[position].artboard_id.clone();
                    self.touched.insert(artboard);
                    doomed.insert(id.clone());
                }
                loop {
                    let before = doomed.len();
                    for node in &self.state.nodes {
                        if node
                            .parent_id
                            .as_ref()
                            .is_some_and(|parent| doomed.contains(parent))
                        {
                            doomed.insert(node.id.clone());
                        }
                    }
                    if doomed.len() == before {
                        break;
                    }
                }
                self.summary.deleted += doomed.len() as u32;
                self.state.nodes.retain(|node| !doomed.contains(&node.id));
                self.changed_nodes.retain(|id| !doomed.contains(id));
                Ok(())
            }
            Op::DuplicateNodes(duplicate) => {
                for id in &duplicate.node_ids {
                    let position = self.node_index(index, id)?;
                    let original = self.state.nodes[position].clone();
                    let (artboard, parent) = match &duplicate.parent {
                        Some(parent) => (parent.artboard_id.clone(), parent.node_id.clone()),
                        None => (original.artboard_id.clone(), original.parent_id.clone()),
                    };
                    let siblings = self.sibling_keys(&artboard, parent.as_ref(), &[]);
                    let key = keys_for(index, &siblings, &Position::End, 1)?.remove(0);
                    let root = self.copy_subtree(&original.id, &artboard, parent, Some(key), true);
                    self.touch_node(&root, &artboard);
                }
                Ok(())
            }
            Op::SetInstance(set) => {
                let position = self.node_index(index, &set.node_id)?;
                let unknown = set.component_id.as_ref().filter(|component| {
                    !self
                        .state
                        .library
                        .components
                        .iter()
                        .any(|c| c.id == **component)
                });
                if let Some(component) = unknown {
                    return Err(op_error(
                        index,
                        ErrorCode::UnknownComponent,
                        format!("No component `{component}`."),
                    ));
                }
                let node = &mut self.state.nodes[position];
                let Some(instance) = node.instance.as_mut() else {
                    return Err(op_error(
                        index,
                        ErrorCode::InvalidOp,
                        format!("`{}` is not an instance.", set.node_id),
                    ));
                };
                if let Some(component) = &set.component_id {
                    instance.component_id = component.clone();
                }
                if set.reset_all {
                    instance.variants.clear();
                    instance.props.clear();
                    node.props.clear();
                }
                for key in &set.reset {
                    node.props.remove(key);
                }
                for (axis, option) in &set.variants {
                    instance.variants.insert(axis.clone(), option.clone());
                }
                for (name, value) in &set.props {
                    instance.props.insert(name.clone(), value.clone());
                }
                let artboard = node.artboard_id.clone();
                self.summary.updated += 1;
                self.touch_node(&set.node_id, &artboard);
                Ok(())
            }
            Op::CreateArtboard(create) => {
                if !self
                    .state
                    .pages
                    .iter()
                    .any(|page| page.id == create.page_id)
                {
                    return Err(op_error(
                        index,
                        ErrorCode::NotFound,
                        format!("No page `{}`.", create.page_id),
                    ));
                }
                let id = create.id.clone().unwrap_or_else(ArtboardId::generate);
                if self.state.artboard(&id).is_some() {
                    return Err(op_error(
                        index,
                        ErrorCode::InvalidOp,
                        format!("Artboard `{id}` already exists."),
                    ));
                }
                let order = self.next_artboard_order(&create.page_id);
                self.state.artboards.push(Artboard {
                    id: id.clone(),
                    page_id: create.page_id.clone(),
                    name: create.name.clone(),
                    order,
                    x: create.x,
                    y: create.y,
                    width: create.width,
                    height: create.height,
                    revision: 0,
                    modes: create.modes.clone(),
                    locked: false,
                    last_edited_by: Some(actor.id.clone()),
                    flow: None,
                });
                self.new_artboard(id.clone());
                self.created(EntityKind::Artboard, id.to_string());
                Ok(())
            }
            Op::UpdateArtboard(update) => {
                let artboard = self
                    .state
                    .artboards
                    .iter_mut()
                    .find(|artboard| artboard.id == update.artboard_id)
                    .ok_or_else(|| {
                        op_error(
                            index,
                            ErrorCode::NotFound,
                            format!("No artboard `{}`.", update.artboard_id),
                        )
                    })?;
                if let Some(name) = &update.name {
                    artboard.name.clone_from(name);
                }
                if let Some(x) = update.x {
                    artboard.x = x;
                }
                if let Some(y) = update.y {
                    artboard.y = y;
                }
                if let Some(width) = update.width {
                    artboard.width = width;
                }
                if let Some(height) = update.height {
                    artboard.height = height;
                }
                if let Some(modes) = &update.modes {
                    artboard.modes.clone_from(modes);
                }
                if let Some(locked) = update.locked {
                    artboard.locked = locked;
                }
                if update.remove_flow && update.flow.is_some() {
                    return Err(op_error(
                        index,
                        ErrorCode::InvalidOp,
                        "Give `flow` or `removeFlow`, not both.",
                    ));
                }
                if let Some(flow) = &update.flow {
                    artboard.flow = Some(flow.clone());
                }
                if update.remove_flow {
                    artboard.flow = None;
                }
                self.touched.insert(update.artboard_id.clone());
                if self.focus_artboard.is_none() {
                    self.focus_artboard = Some(update.artboard_id.clone());
                }
                self.summary.updated += 1;
                Ok(())
            }
            Op::MoveArtboard(movement) => {
                if !self
                    .state
                    .pages
                    .iter()
                    .any(|page| page.id == movement.page_id)
                {
                    return Err(op_error(
                        index,
                        ErrorCode::NotFound,
                        format!("No page `{}`.", movement.page_id),
                    ));
                }
                let siblings: Vec<(String, String)> = sorted_pairs(
                    self.state
                        .artboards
                        .iter()
                        .filter(|ab| {
                            ab.page_id == movement.page_id && ab.id != movement.artboard_id
                        })
                        .map(|ab| (ab.id.to_string(), ab.order.clone())),
                );
                let key = keys_for(index, &siblings, &movement.position, 1)?.remove(0);
                let artboard = self
                    .state
                    .artboards
                    .iter_mut()
                    .find(|artboard| artboard.id == movement.artboard_id)
                    .ok_or_else(|| {
                        op_error(
                            index,
                            ErrorCode::NotFound,
                            format!("No artboard `{}`.", movement.artboard_id),
                        )
                    })?;
                artboard.page_id = movement.page_id.clone();
                artboard.order = key;
                self.document_changed = true;
                self.summary.updated += 1;
                Ok(())
            }
            Op::DuplicateArtboard(duplicate) => {
                let original = self
                    .state
                    .artboard(&duplicate.artboard_id)
                    .cloned()
                    .ok_or_else(|| {
                        op_error(
                            index,
                            ErrorCode::NotFound,
                            format!("No artboard `{}`.", duplicate.artboard_id),
                        )
                    })?;
                let page_id = duplicate
                    .page_id
                    .clone()
                    .unwrap_or_else(|| original.page_id.clone());
                if !self.state.pages.iter().any(|page| page.id == page_id) {
                    return Err(op_error(
                        index,
                        ErrorCode::NotFound,
                        format!("No page `{page_id}`."),
                    ));
                }
                let id = duplicate.id.clone().unwrap_or_else(ArtboardId::generate);
                let order = self.next_artboard_order(&page_id);
                let same_page = page_id == original.page_id;
                let copy = Artboard {
                    id: id.clone(),
                    page_id,
                    name: duplicate
                        .name
                        .clone()
                        .unwrap_or_else(|| format!("{} copy", original.name)),
                    order,
                    x: duplicate.x.unwrap_or(if same_page {
                        original.x + original.width + 80.0
                    } else {
                        original.x
                    }),
                    y: duplicate.y.unwrap_or(original.y),
                    width: original.width,
                    height: original.height,
                    revision: 0,
                    modes: original.modes.clone(),
                    locked: false,
                    last_edited_by: Some(actor.id.clone()),
                    // A copy is another screen, not the start of the same flow.
                    flow: None,
                };
                self.state.artboards.push(copy);
                self.new_artboard(id.clone());
                self.created(EntityKind::Artboard, id.to_string());
                let roots: Vec<NodeId> = self
                    .state
                    .nodes
                    .iter()
                    .filter(|node| node.artboard_id == original.id && node.parent_id.is_none())
                    .map(|node| node.id.clone())
                    .collect();
                for root in roots {
                    self.copy_subtree(&root, &id, None, None, false);
                }
                Ok(())
            }
            Op::DeleteArtboard(delete) => {
                if self.state.artboard(&delete.artboard_id).is_none() {
                    return Err(op_error(
                        index,
                        ErrorCode::NotFound,
                        format!("No artboard `{}`.", delete.artboard_id),
                    ));
                }
                self.state
                    .artboards
                    .retain(|artboard| artboard.id != delete.artboard_id);
                self.state
                    .nodes
                    .retain(|node| node.artboard_id != delete.artboard_id);
                self.touched.remove(&delete.artboard_id);
                self.document_changed = true;
                self.summary.deleted += 1;
                self.summary.artboard_ids.push(delete.artboard_id.clone());
                Ok(())
            }
            Op::CreatePage(create) => {
                let id = create.id.clone().unwrap_or_else(PageId::generate);
                if self.state.pages.iter().any(|page| page.id == id) {
                    return Err(op_error(
                        index,
                        ErrorCode::InvalidOp,
                        format!("Page `{id}` already exists."),
                    ));
                }
                let siblings = sorted_pairs(
                    self.state
                        .pages
                        .iter()
                        .map(|page| (page.id.to_string(), page.order.clone())),
                );
                let order = keys_for(index, &siblings, &create.position, 1)?.remove(0);
                self.state.pages.push(Page {
                    id: id.clone(),
                    name: create.name.clone(),
                    order,
                });
                self.document_changed = true;
                self.created(EntityKind::Page, id.to_string());
                Ok(())
            }
            Op::RenamePage(rename) => {
                let page = self
                    .state
                    .pages
                    .iter_mut()
                    .find(|page| page.id == rename.page_id)
                    .ok_or_else(|| {
                        op_error(
                            index,
                            ErrorCode::NotFound,
                            format!("No page `{}`.", rename.page_id),
                        )
                    })?;
                page.name.clone_from(&rename.name);
                self.document_changed = true;
                self.summary.updated += 1;
                Ok(())
            }
            Op::DeletePage(delete) => {
                if !self
                    .state
                    .pages
                    .iter()
                    .any(|page| page.id == delete.page_id)
                {
                    return Err(op_error(
                        index,
                        ErrorCode::NotFound,
                        format!("No page `{}`.", delete.page_id),
                    ));
                }
                if self.state.pages.len() == 1 {
                    return Err(op_error(
                        index,
                        ErrorCode::InvalidOp,
                        "A project keeps at least one page.",
                    ));
                }
                let doomed: BTreeSet<ArtboardId> = self
                    .state
                    .artboards
                    .iter()
                    .filter(|artboard| artboard.page_id == delete.page_id)
                    .map(|artboard| artboard.id.clone())
                    .collect();
                self.state.pages.retain(|page| page.id != delete.page_id);
                self.state
                    .artboards
                    .retain(|artboard| !doomed.contains(&artboard.id));
                self.state
                    .nodes
                    .retain(|node| !doomed.contains(&node.artboard_id));
                self.document_changed = true;
                self.summary.deleted += 1;
                Ok(())
            }
            Op::RenameProject(rename) => {
                self.state.project.name.clone_from(&rename.name);
                self.document_changed = true;
                self.summary.updated += 1;
                Ok(())
            }
            Op::CreateVariable(create) => {
                let id = create.id.clone().unwrap_or_else(VariableId::generate);
                if self
                    .state
                    .library
                    .variables
                    .iter()
                    .any(|variable| variable.id == id)
                {
                    return Err(op_error(
                        index,
                        ErrorCode::InvalidOp,
                        format!("Variable `{id}` already exists."),
                    ));
                }
                if !self
                    .state
                    .library
                    .collections
                    .iter()
                    .any(|c| c.id == create.collection_id)
                {
                    return Err(op_error(
                        index,
                        ErrorCode::NotFound,
                        format!("No collection `{}`.", create.collection_id),
                    ));
                }
                self.state.library.variables.push(Variable {
                    id: id.clone(),
                    collection_id: create.collection_id.clone(),
                    name: create.name.clone(),
                    value_type: create.value_type,
                    tier: create.tier,
                    values: create.values.clone(),
                    css_name: create
                        .css_name
                        .clone()
                        .unwrap_or_else(|| format!("--{}", create.name.replace('/', "-"))),
                    description: create.description.clone(),
                    revision: 1,
                });
                self.library_changed = true;
                self.summary.variable_ids.push(id.clone());
                self.created(EntityKind::Variable, id.to_string());
                Ok(())
            }
            Op::UpdateVariable(update) => {
                let variable = self
                    .state
                    .library
                    .variables
                    .iter_mut()
                    .find(|variable| variable.id == update.variable_id)
                    .ok_or_else(|| {
                        op_error(
                            index,
                            ErrorCode::NotFound,
                            format!("No variable `{}`.", update.variable_id),
                        )
                    })?;
                if let Some(name) = &update.name {
                    variable.name.clone_from(name);
                }
                if let Some(css_name) = &update.css_name {
                    variable.css_name.clone_from(css_name);
                }
                if let Some(description) = &update.description {
                    variable.description.clone_from(description);
                }
                for (mode, value) in &update.values {
                    variable.values.insert(mode.clone(), value.clone());
                }
                variable.revision += 1;
                self.library_changed = true;
                self.summary.updated += 1;
                self.summary.variable_ids.push(update.variable_id.clone());
                self.affected_variables.insert(update.variable_id.clone());
                Ok(())
            }
            Op::DeleteVariable(delete) => {
                let bound = self.state.nodes.iter().any(|node| {
                    node.props.values().any(|value| {
                        matches!(value, PropValue::Token(token) if token.variable_id == delete.variable_id)
                    })
                });
                if bound && delete.replacement.is_none() {
                    return Err(op_error(
                        index,
                        ErrorCode::ReferencedByOthers,
                        format!(
                            "Variable `{}` is still bound; name a replacement.",
                            delete.variable_id
                        ),
                    ));
                }
                if let Some(replacement) = &delete.replacement {
                    for node in &mut self.state.nodes {
                        for value in node.props.values_mut() {
                            if matches!(value, PropValue::Token(token) if token.variable_id == delete.variable_id)
                            {
                                *value = PropValue::Token(delight_protocol::TokenRef {
                                    variable_id: replacement.clone(),
                                });
                            }
                        }
                    }
                }
                self.state
                    .library
                    .variables
                    .retain(|variable| variable.id != delete.variable_id);
                self.library_changed = true;
                self.summary.deleted += 1;
                Ok(())
            }
            Op::AddAsset(add) => {
                if self
                    .state
                    .library
                    .assets
                    .iter()
                    .any(|asset| asset.id == add.asset.id)
                {
                    return Err(op_error(
                        index,
                        ErrorCode::InvalidOp,
                        format!("Asset `{}` already exists.", add.asset.id),
                    ));
                }
                self.state.library.assets.push(add.asset.clone());
                self.library_changed = true;
                self.created(EntityKind::Asset, add.asset.id.to_string());
                Ok(())
            }
            Op::RenameAsset(rename) => {
                let asset = self.find_asset(index, &rename.asset_id)?;
                asset.name.clone_from(&rename.name);
                self.library_changed = true;
                self.summary.updated += 1;
                Ok(())
            }
            Op::DeleteAsset(delete) => {
                self.find_asset(index, &delete.asset_id)?;
                self.state
                    .library
                    .assets
                    .retain(|asset| asset.id != delete.asset_id);
                self.library_changed = true;
                self.summary.deleted += 1;
                Ok(())
            }
            Op::SetPolicy(set) => {
                self.state.policy = set.policy.clone();
                self.library_changed = true;
                self.summary.updated += 1;
                Ok(())
            }
            Op::RecordException(record) => {
                let id = record.id.clone().unwrap_or_else(ExceptionId::generate);
                self.state.exceptions.push(PolicyException {
                    id: id.clone(),
                    rule: record.rule.clone(),
                    scope: record.scope.clone(),
                    reason: record.reason.clone(),
                    actor_id: actor.id.clone(),
                    revision: self.state.project.library_revision + 1,
                    created_at: now_rfc3339(),
                });
                if let Some(issue_id) = &record.issue_id {
                    for issue in &mut self.state.issues {
                        if issue.id == *issue_id {
                            issue.status = delight_protocol::IssueStatus::Excepted;
                        }
                    }
                }
                self.library_changed = true;
                self.created(EntityKind::Exception, id.to_string());
                Ok(())
            }
            Op::RemoveException(remove) => {
                let before = self.state.exceptions.len();
                self.state
                    .exceptions
                    .retain(|exception| exception.id != remove.exception_id);
                if self.state.exceptions.len() == before {
                    return Err(op_error(
                        index,
                        ErrorCode::NotFound,
                        format!("No exception `{}`.", remove.exception_id),
                    ));
                }
                self.library_changed = true;
                self.summary.deleted += 1;
                Ok(())
            }
            Op::InsertTsx(_) => Err(unsupported(index, "insertTsx")),
            Op::ReplaceTsx(_) => Err(unsupported(index, "replaceTsx")),
            Op::WrapNodes(_) => Err(unsupported(index, "wrapNodes")),
            Op::UnwrapNode(_) => Err(unsupported(index, "unwrapNode")),
            Op::UnbindProps(_) => Err(unsupported(index, "unbindProps")),
            Op::MovePage(_) => Err(unsupported(index, "movePage")),
            Op::DuplicatePage(_) => Err(unsupported(index, "duplicatePage")),
            Op::CreateCollection(_)
            | Op::UpdateCollection(_)
            | Op::DeleteCollection(_)
            | Op::AddMode(_)
            | Op::RenameMode(_)
            | Op::RemoveMode(_)
            | Op::DuplicateVariable(_)
            | Op::ReplaceVariable(_)
            | Op::CreateComponent(_)
            | Op::UpdateComponent(_)
            | Op::DeleteComponent(_) => Err(unsupported(index, "this library op")),
        }
    }

    fn find_asset(
        &mut self,
        index: usize,
        id: &AssetId,
    ) -> Result<&mut delight_protocol::Asset, ProtocolError> {
        self.state
            .library
            .assets
            .iter_mut()
            .find(|asset| asset.id == *id)
            .ok_or_else(|| op_error(index, ErrorCode::NotFound, format!("No asset `{id}`.")))
    }

    fn new_artboard(&mut self, id: ArtboardId) {
        self.new_artboards.insert(id.clone());
        self.touched.insert(id.clone());
        self.summary.artboard_ids.push(id.clone());
        if self.focus_artboard.is_none() {
            self.focus_artboard = Some(id);
        }
        self.document_changed = true;
    }

    fn next_artboard_order(&self, page: &PageId) -> String {
        let last = self
            .state
            .artboards
            .iter()
            .filter(|artboard| artboard.page_id == *page)
            .map(|artboard| artboard.order.as_str())
            .max()
            .map(str::to_owned);
        keys_after(last.as_deref(), None, 1).remove(0)
    }

    fn insert_nodes(
        &mut self,
        index: usize,
        artboard: &ArtboardId,
        parent: Option<&NodeId>,
        position: &Position,
        nodes: &[NewNode],
    ) -> Result<(), ProtocolError> {
        if self.state.artboard(artboard).is_none() {
            return Err(op_error(
                index,
                ErrorCode::NotFound,
                format!("No artboard `{artboard}`."),
            ));
        }
        let ids: Vec<NodeId> = nodes
            .iter()
            .map(|node| node.id.clone().unwrap_or_else(NodeId::generate))
            .collect();
        let top_level = nodes.iter().filter(|node| node.parent_id.is_none()).count();
        let siblings = self.sibling_keys(artboard, parent, &[]);
        let mut top_keys = keys_for(index, &siblings, position, top_level)?.into_iter();
        let mut nested_last: BTreeMap<NodeId, String> = BTreeMap::new();
        for (new, id) in nodes.iter().zip(&ids) {
            Self::check_props(index, &new.props)?;
            if self.state.nodes.iter().any(|node| node.id == *id) {
                return Err(op_error(
                    index,
                    ErrorCode::InvalidOp,
                    format!("Node `{id}` already exists."),
                ));
            }
            let unknown = new.instance.as_ref().filter(|instance| {
                !self
                    .state
                    .library
                    .components
                    .iter()
                    .any(|c| c.id == instance.component_id)
            });
            if let Some(instance) = unknown {
                return Err(op_error(
                    index,
                    ErrorCode::UnknownComponent,
                    format!("No component `{}`.", instance.component_id),
                ));
            }
            if new.kind == NodeKind::Instance && new.instance.is_none() {
                return Err(op_error(
                    index,
                    ErrorCode::InvalidOp,
                    "An instance node needs `instance`.",
                ));
            }
            let (parent_id, order) = match &new.parent_id {
                None => (parent.cloned(), top_keys.next().unwrap_or_default()),
                Some(nested) => {
                    let after = nested_last.get(nested).cloned().or_else(|| {
                        self.state
                            .nodes
                            .iter()
                            .filter(|node| node.parent_id.as_ref() == Some(nested))
                            .map(|node| node.order.clone())
                            .max()
                    });
                    if !ids.contains(nested) {
                        self.node_index(index, nested)?;
                    }
                    let key = keys_after(after.as_deref(), None, 1).remove(0);
                    nested_last.insert(nested.clone(), key.clone());
                    (Some(nested.clone()), key)
                }
            };
            self.state.nodes.push(Node {
                id: id.clone(),
                artboard_id: artboard.clone(),
                parent_id,
                order,
                kind: new.kind,
                name: new.name.clone(),
                visible: true,
                locked: false,
                props: new.props.clone(),
                instance: new.instance.clone(),
                slot: new.slot.clone(),
                last_edited_by: None,
                last_edited_revision: 0,
                interactions: new
                    .interactions
                    .iter()
                    .map(delight_protocol::Interaction::normalized)
                    .collect(),
            });
            self.created(EntityKind::Node, id.to_string());
            self.touch_node(id, artboard);
        }
        Ok(())
    }

    /// Copies a node and its descendants; returns the new root's ID.
    fn copy_subtree(
        &mut self,
        root: &NodeId,
        artboard: &ArtboardId,
        parent: Option<NodeId>,
        order: Option<String>,
        report: bool,
    ) -> NodeId {
        let mut mapping: BTreeMap<NodeId, NodeId> = BTreeMap::new();
        let mut queue = vec![root.clone()];
        let mut copies = Vec::new();
        while let Some(id) = queue.pop() {
            let Some(original) = self.state.nodes.iter().find(|node| node.id == id).cloned() else {
                continue;
            };
            let new_id = NodeId::generate();
            mapping.insert(id.clone(), new_id.clone());
            let mut copy = original.clone();
            copy.id = new_id;
            copy.artboard_id = artboard.clone();
            if id == *root {
                copy.parent_id.clone_from(&parent);
                if let Some(order) = &order {
                    copy.order.clone_from(order);
                }
            }
            copies.push(copy);
            for child in self
                .state
                .nodes
                .iter()
                .filter(|node| node.parent_id.as_ref() == Some(&id))
            {
                queue.push(child.id.clone());
            }
        }
        let new_root = mapping[root].clone();
        for copy in copies.iter_mut().filter(|copy| copy.id != new_root) {
            let parent = copy
                .parent_id
                .as_ref()
                .and_then(|parent| mapping.get(parent))
                .cloned();
            if parent.is_some() {
                copy.parent_id = parent;
            }
        }
        // Interactions that name a layer inside the copy name its copy.
        for copy in &mut copies {
            delight_protocol::remap_interactions(&mut copy.interactions, &mapping);
        }
        for copy in copies {
            if report {
                self.created(EntityKind::Node, copy.id.to_string());
            }
            self.state.nodes.push(copy);
        }
        new_root
    }

    fn finish(mut self, actor: &Actor) -> Applied {
        let now = now_rfc3339();
        let mut artboards = BTreeMap::new();
        for artboard in &mut self.state.artboards {
            if self.touched.contains(&artboard.id) {
                artboard.revision += 1;
                artboard.last_edited_by = Some(actor.id.clone());
                artboards.insert(artboard.id.clone(), artboard.revision);
            }
        }
        for node in &mut self.state.nodes {
            if self.changed_nodes.contains(&node.id) {
                node.last_edited_by = Some(actor.id.clone());
                node.last_edited_revision = artboards.get(&node.artboard_id).copied().unwrap_or(0);
            }
        }
        if self.document_changed {
            self.state.project.document_revision += 1;
        }
        if self.library_changed {
            self.state.project.library_revision += 1;
            self.state.library.revision = self.state.project.library_revision;
        }
        self.state.project.updated_at = now;
        for id in artboards.keys() {
            if !self.summary.artboard_ids.contains(id) {
                self.summary.artboard_ids.push(id.clone());
            }
        }
        let affected_instances = self
            .state
            .nodes
            .iter()
            .filter(|node| node.instance.is_some() && self.changed_nodes.contains(&node.id))
            .count() as u64;
        let report = DryRunReport {
            affected_definitions: Vec::new(),
            affected_variables: self.affected_variables.iter().cloned().collect(),
            affected_artboards: artboards.keys().cloned().collect(),
            affected_instances,
            likely_conflicts: Vec::new(),
        };
        Applied {
            state: self.state,
            created: self.created,
            artboards,
            changed_nodes: self.changed_nodes,
            focus_artboard: self.focus_artboard,
            summary: self.summary,
            report,
        }
    }
}

fn sorted_pairs(pairs: impl Iterator<Item = (String, String)>) -> Vec<(String, String)> {
    let mut pairs: Vec<(String, String)> = pairs.collect();
    pairs.sort_by(|a, b| a.1.cmp(&b.1));
    pairs
}

/// Order keys for `count` new siblings placed at `position` among
/// `siblings` (ID and key pairs, sorted by key).
fn keys_for(
    index: usize,
    siblings: &[(String, String)],
    position: &Position,
    count: usize,
) -> Result<Vec<String>, ProtocolError> {
    let key = |i: usize| siblings.get(i).map(|(_, key)| key.as_str());
    let find = |id: &str| {
        siblings
            .iter()
            .position(|(sibling, _)| sibling == id)
            .ok_or_else(|| {
                op_error(
                    index,
                    ErrorCode::InvalidOp,
                    format!("`{id}` is not a sibling here."),
                )
            })
    };
    let (after, before) = match position {
        Position::End => (siblings.last().map(|(_, key)| key.as_str()), None),
        Position::Start => (None, key(0)),
        Position::Index(at) => {
            let at = (at.index as usize).min(siblings.len());
            (at.checked_sub(1).and_then(key), key(at))
        }
        Position::Before(sibling) => {
            let at = find(&sibling.sibling_id)?;
            (at.checked_sub(1).and_then(key), key(at))
        }
        Position::After(sibling) => {
            let at = find(&sibling.sibling_id)?;
            (key(at), key(at + 1))
        }
    };
    Ok(keys_after(after, before, count))
}
