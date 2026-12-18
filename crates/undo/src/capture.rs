//! Capturing what one write changes: read the parts it can touch before it
//! commits, read them again after, and keep the difference as a [`Step`].
//!
//! A capture never fails a write. When undo cannot tell exactly what a
//! write changed, the step it records is refused with a reason, so undo
//! explains itself instead of guessing.

use crate::record::Entity;
use crate::snapshot::{Scope, Snapshot, Source};
use crate::step::{Step, StepKind, Touch, diff};
use delight_protocol::{
    Actor, ArtboardId, EntityKind, NodeId, Op, OpScope, Position, ProjectId, ProtocolError,
    WriteRequest, WriteResult,
};
use std::collections::BTreeSet;

/// Why a write of library structure is not undoable.
pub const LIBRARY_REFUSAL: &str = "Changes to token collections, modes, components, assets and \
     rules can't be undone yet. Restore a checkpoint to go back.";

/// Why a write that swapped one token for another is not undoable.
pub const SWAP_REFUSAL: &str = "Swapping one token for another can't be undone yet. Restore a \
     checkpoint to go back.";

/// Why a write whose effect could not be read exactly is not undoable.
pub const RACE_REFUSAL: &str = "Someone else changed the same part of the project at the same \
     moment, so undo couldn't tell which changes were yours.";

/// Why a write that could not be read is not undoable.
pub const READ_REFUSAL: &str =
    "Undo couldn't read the project around this change, so it can't take it back.";

/// What a capture needs to read, worked out from a write's ops.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Needs {
    pub scope: Scope,
    /// Whether pages, artboard records or the project name can change.
    pub outline: bool,
    /// Artboards whose record (not their layers) can change without the
    /// rest of the outline changing.
    pub artboard_records: BTreeSet<ArtboardId>,
    /// Artboards the write adds layers to or moves layers onto, without
    /// reading their other layers.
    pub targets: BTreeSet<ArtboardId>,
    /// Why the write can't be undone, if a kind of op rules it out.
    pub refused: Option<&'static str>,
}

/// Works out what a write can change.
///
/// A write reads only the layers it names: a patched layer on its own, a
/// moved, wrapped, replaced or deleted layer with everything under it.
/// Layers it creates are read after it commits. Ordering never renumbers
/// siblings, so no other layer can change.
pub fn needs<S: Source + ?Sized>(source: &S, ops: &[Op]) -> Result<Needs, ProtocolError> {
    let mut needs = Needs::default();
    for op in ops {
        if op.scope() == OpScope::Document {
            needs.outline = true;
        }
        match op {
            Op::InsertNodes(op) => {
                needs.targets.insert(op.parent.artboard_id.clone());
            }
            Op::InsertTsx(op) => {
                needs.targets.insert(op.parent.artboard_id.clone());
            }
            Op::PatchNode(op) => {
                needs.scope.nodes.insert(op.node_id.clone());
            }
            Op::UnbindProps(op) => {
                needs.scope.nodes.insert(op.node_id.clone());
            }
            Op::SetInstance(op) => {
                needs.scope.subtrees.insert(op.node_id.clone());
            }
            Op::ReplaceTsx(op) => {
                needs.scope.subtrees.insert(op.node_id.clone());
            }
            Op::UnwrapNode(op) => {
                needs.scope.subtrees.insert(op.node_id.clone());
            }
            Op::MoveNodes(op) => {
                needs.targets.insert(op.parent.artboard_id.clone());
                needs.scope.subtrees.extend(op.node_ids.iter().cloned());
            }
            Op::WrapNodes(op) => {
                needs.scope.subtrees.extend(op.node_ids.iter().cloned());
            }
            Op::DeleteNodes(op) => {
                needs.scope.subtrees.extend(op.node_ids.iter().cloned());
            }
            Op::DuplicateNodes(op) => {
                if let Some(parent) = &op.parent {
                    needs.targets.insert(parent.artboard_id.clone());
                }
            }
            Op::UpdateArtboard(op) => {
                needs.artboard_records.insert(op.artboard_id.clone());
            }
            Op::DeleteArtboard(op) => {
                needs.scope.artboards.insert(op.artboard_id.clone());
            }
            Op::DeletePage(op) => {
                for artboard in source.artboards()? {
                    if artboard.page_id == op.page_id {
                        needs.scope.artboards.insert(artboard.id);
                    }
                }
            }
            Op::CreateArtboard(_)
            | Op::MoveArtboard(_)
            | Op::DuplicateArtboard(_)
            | Op::CreatePage(_)
            | Op::RenamePage(_)
            | Op::MovePage(_)
            | Op::DuplicatePage(_)
            | Op::RenameProject(_) => {}
            Op::CreateVariable(_) | Op::UpdateVariable(_) | Op::DuplicateVariable(_) => {
                needs.scope.variables = true;
            }
            Op::DeleteVariable(op) => {
                needs.scope.variables = true;
                if op.replacement.is_some() {
                    refuse(&mut needs, SWAP_REFUSAL);
                }
            }
            Op::ReplaceVariable(_) => refuse(&mut needs, SWAP_REFUSAL),
            Op::CreateCollection(_)
            | Op::UpdateCollection(_)
            | Op::DeleteCollection(_)
            | Op::AddMode(_)
            | Op::RenameMode(_)
            | Op::RemoveMode(_)
            | Op::CreateComponent(_)
            | Op::UpdateComponent(_)
            | Op::DeleteComponent(_)
            | Op::AddAsset(_)
            | Op::RenameAsset(_)
            | Op::DeleteAsset(_)
            | Op::SetPolicy(_)
            | Op::RecordException(_)
            | Op::RemoveException(_) => refuse(&mut needs, LIBRARY_REFUSAL),
        }
    }
    Ok(needs)
}

/// How the service marks a captured step.
#[derive(Clone, Debug, PartialEq)]
pub struct Stamp {
    /// Unique within the service.
    pub id: u64,
    pub kind: StepKind,
    /// Overrides the request's label: undo and redo keep the original one.
    pub label: Option<String>,
    /// Milliseconds since the Unix epoch.
    pub at_ms: u64,
}

/// A write being captured: what it looked like before it committed.
#[derive(Clone, Debug)]
pub struct Capture {
    project_id: ProjectId,
    label: Option<String>,
    needs: Needs,
    before: Result<Snapshot, &'static str>,
    expect: delight_protocol::Expectations,
}

impl Capture {
    /// Reads what `request` can change, before it commits. Call it right
    /// before the write, without other writes from the same caller in
    /// between.
    pub fn before<S: Source + ?Sized>(source: &S, request: &WriteRequest) -> Self {
        let needs = needs(source, &request.ops);
        let (needs, before) = match needs {
            Ok(needs) if needs.refused.is_some() => {
                let reason = needs_refusal(&needs);
                (needs, Err(reason))
            }
            Ok(needs) => {
                let snapshot = Snapshot::load(source, &needs.scope).map_err(|_| READ_REFUSAL);
                (needs, snapshot)
            }
            Err(_) => (Needs::default(), Err(READ_REFUSAL)),
        };
        Self {
            project_id: request.project_id.clone(),
            label: request.label.clone(),
            needs,
            before,
            expect: request.expect.clone(),
        }
    }

    /// Turns the capture into a step, reading the project again after the
    /// write committed with `result`.
    pub fn finish<S: Source + ?Sized>(
        self,
        source: &S,
        actor: &Actor,
        result: &WriteResult,
        stamp: Stamp,
        max_records: usize,
    ) -> Step {
        let mut step = Step {
            id: stamp.id,
            kind: stamp.kind,
            project_id: self.project_id.clone(),
            generation: result.generation,
            operation_ids: vec![result.operation_id.clone()],
            label: stamp.label.or(self.label.clone()),
            actor: actor.clone(),
            at_ms: stamp.at_ms,
            touches: Vec::new(),
            refused: None,
        };
        let created = result
            .created
            .iter()
            .filter(|entity| entity.kind == EntityKind::Node)
            .count();
        let read = self.before.as_ref().map_or(0, |before| {
            before
                .nodes
                .values()
                .map(|nodes| nodes.len())
                .sum::<usize>()
        });
        if created + read > max_records {
            // Too big to keep: don't read it again only to drop it.
            step.refused = Some(crate::service::TOO_BIG_REFUSAL.to_owned());
            return step;
        }
        match self.touches(source, result) {
            Ok(touches) => step.touches = touches,
            Err(reason) => step.refused = Some(reason.to_owned()),
        }
        step
    }

    fn touches<S: Source + ?Sized>(
        &self,
        source: &S,
        result: &WriteResult,
    ) -> Result<Vec<Touch>, &'static str> {
        let before = self.before.as_ref().map_err(|reason| *reason)?;
        if before.project.generation != result.generation
            || before.project.generation != self.expect.generation
        {
            return Err(RACE_REFUSAL);
        }

        // Artboards the write created, changed or deleted.
        let created: BTreeSet<ArtboardId> = result
            .created
            .iter()
            .filter(|entity| entity.kind == EntityKind::Artboard)
            .map(|entity| ArtboardId(entity.id.clone()))
            .collect();
        let mut changed: BTreeSet<ArtboardId> = result.artboards.keys().cloned().collect();
        changed.extend(created.iter().cloned());

        // Artboards whose layers this capture watches: those it read layers
        // of, and those the write adds layers to.
        let mut watched: BTreeSet<ArtboardId> = before.nodes.keys().cloned().collect();
        watched.extend(self.needs.targets.iter().cloned());

        // The before snapshot is exact for an artboard the write changed
        // only when the write was made against the revision it read.
        for id in &watched {
            if !changed.contains(id) {
                continue;
            }
            let Some(artboard) = before.artboards.get(id) else {
                continue;
            };
            if self.expect.artboards.get(id) != Some(&artboard.revision) {
                return Err(RACE_REFUSAL);
            }
        }
        if self.needs.outline && self.expect.document != Some(before.project.document_revision) {
            return Err(RACE_REFUSAL);
        }
        if self.needs.scope.variables
            && self.expect.library != Some(before.project.library_revision)
        {
            return Err(RACE_REFUSAL);
        }

        // Read again: the same layers, wherever they are now, everything
        // still under the layers read with their subtrees, and the layers
        // the write created.
        let mut scope = Scope {
            artboards: before.full.iter().cloned().collect(),
            subtrees: self.needs.scope.subtrees.clone(),
            nodes: before
                .nodes
                .values()
                .flat_map(|nodes| nodes.keys().cloned())
                .collect(),
            variables: self.needs.scope.variables,
        };
        scope.artboards.extend(created.iter().cloned());
        scope
            .artboards
            .extend(self.needs.scope.artboards.iter().cloned());
        scope.nodes.extend(
            result
                .created
                .iter()
                .filter(|entity| entity.kind == EntityKind::Node)
                .map(|entity| NodeId(entity.id.clone())),
        );
        let after = Snapshot::load(source, &scope).map_err(|_| READ_REFUSAL)?;
        if after.project.generation != result.generation {
            return Err(RACE_REFUSAL);
        }
        for (id, revision) in &result.artboards {
            if (after.has_nodes_of(id) || watched.contains(id))
                && after.artboards.get(id).map(|artboard| artboard.revision) != Some(*revision)
            {
                return Err(RACE_REFUSAL);
            }
        }
        if self.needs.outline && after.project.document_revision != result.document_revision {
            return Err(RACE_REFUSAL);
        }
        if self.needs.scope.variables && after.project.library_revision != result.library_revision {
            return Err(RACE_REFUSAL);
        }
        // Artboards read before but unchanged must read the same after,
        // or someone else's write landed in between and belongs to them.
        let unchanged: BTreeSet<&ArtboardId> = watched
            .iter()
            .filter(|id| !changed.contains(*id) && after.artboards.contains_key(*id))
            .collect();

        let outline = self.needs.outline || !self.needs.artboard_records.is_empty();
        let touches = diff(before, &after, outline)
            .into_iter()
            .filter(|touch| match &touch.entity {
                Entity::Project | Entity::Page(_) => self.needs.outline,
                Entity::Artboard(id) => {
                    self.needs.outline || self.needs.artboard_records.contains(id)
                }
                Entity::Node(_) => !node_on(touch, &unchanged),
                Entity::Variable(_) => true,
            })
            .collect();
        Ok(touches)
    }
}

/// Whether a node touch lies wholly on artboards the write did not change.
fn node_on(touch: &Touch, artboards: &BTreeSet<&ArtboardId>) -> bool {
    use crate::record::Record;
    let on = |record: &Option<Record>| match record {
        Some(Record::Node(node)) => artboards.contains(&node.artboard_id),
        _ => true,
    };
    on(&touch.before) && on(&touch.after)
}

/// Keeps the first reason a write can't be undone.
fn refuse(needs: &mut Needs, reason: &'static str) {
    if needs.refused.is_none() {
        needs.refused = Some(reason);
    }
}

fn needs_refusal(needs: &Needs) -> &'static str {
    needs.refused.unwrap_or(READ_REFUSAL)
}

/// An index position, for inverse writes.
pub(crate) fn at_index(index: usize) -> Position {
    Position::Index(delight_protocol::IndexPosition {
        index: u32::try_from(index).unwrap_or(u32::MAX),
    })
}
