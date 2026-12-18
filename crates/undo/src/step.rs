//! Undo steps: what one write, or one gesture of several writes, changed.

use crate::record::{Entity, Record};
use crate::snapshot::Snapshot;
use delight_protocol::{Actor, Generation, OperationId, ProjectId};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};

/// One entity as a step found it and left it. `before` is `None` for
/// something the step created, `after` for something it deleted.
#[derive(Clone, Debug, PartialEq)]
pub struct Touch {
    pub entity: Entity,
    pub before: Option<Record>,
    pub after: Option<Record>,
}

/// One field's value before and after a step; `None` where it was absent.
pub type FieldChange = (Option<Value>, Option<Value>);

impl Touch {
    pub fn created(&self) -> bool {
        self.before.is_none() && self.after.is_some()
    }

    pub fn deleted(&self) -> bool {
        self.before.is_some() && self.after.is_none()
    }

    /// The fields this step changed. A created or deleted record changed
    /// every field it has.
    pub fn changed_fields(&self) -> BTreeMap<String, FieldChange> {
        let before = self.before.as_ref().map(Record::fields).unwrap_or_default();
        let after = self.after.as_ref().map(Record::fields).unwrap_or_default();
        let names: BTreeSet<&String> = before.keys().chain(after.keys()).collect();
        names
            .into_iter()
            .filter_map(|name| {
                let old = before.get(name);
                let new = after.get(name);
                (old != new).then(|| (name.clone(), (old.cloned(), new.cloned())))
            })
            .collect()
    }

    /// The record's name, from whichever side has it.
    pub fn name(&self) -> &str {
        self.after
            .as_ref()
            .or(self.before.as_ref())
            .map_or("", Record::name)
    }
}

/// How a step came about.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StepKind {
    /// An ordinary write, or several merged into one gesture.
    Write,
    /// The write an undo made. It sits on the redo stack.
    Undo,
    /// The write a redo made. It goes back on the undo stack.
    Redo,
}

/// What one actor's write, or one gesture of writes, changed.
#[derive(Clone, Debug, PartialEq)]
pub struct Step {
    /// Unique within the service.
    pub id: u64,
    pub kind: StepKind,
    pub project_id: ProjectId,
    /// The project generation the step was made in. A restore makes it
    /// stale.
    pub generation: Generation,
    /// The writes the step covers, oldest first.
    pub operation_ids: Vec<OperationId>,
    /// The label of the original write, without "Undo: " or "Redo: ".
    pub label: Option<String>,
    /// Who made it, as they were when they wrote.
    pub actor: Actor,
    /// Milliseconds since the Unix epoch, of the latest write it covers.
    pub at_ms: u64,
    pub touches: Vec<Touch>,
    /// Why this step cannot be undone, when it cannot.
    pub refused: Option<String>,
}

impl Step {
    /// The newest write the step covers.
    pub fn last_operation_id(&self) -> &OperationId {
        self.operation_ids
            .last()
            .expect("a step covers at least one write")
    }

    /// How the step reads in messages: its label, or "your last change".
    pub fn title(&self) -> String {
        self.label
            .clone()
            .unwrap_or_else(|| "your last change".to_owned())
    }

    /// Every field the step changed, by entity: what a merge compares.
    pub fn footprint(&self) -> BTreeSet<(Entity, String)> {
        self.touches
            .iter()
            .flat_map(|touch| {
                touch
                    .changed_fields()
                    .into_keys()
                    .map(|field| (touch.entity.clone(), field))
                    .collect::<Vec<_>>()
            })
            .collect()
    }

    /// Whether `newer` continues this step's gesture: the same actor
    /// changing exactly the same fields again within `window_ms`, like the
    /// writes of a drag or of typing into one field.
    pub fn continues_with(&self, newer: &Step, window_ms: u64) -> bool {
        self.kind == StepKind::Write
            && newer.kind == StepKind::Write
            && self.refused.is_none()
            && newer.refused.is_none()
            && self.actor.id == newer.actor.id
            && self.project_id == newer.project_id
            && self.generation == newer.generation
            && self.label == newer.label
            && newer.at_ms >= self.at_ms
            && newer.at_ms - self.at_ms <= window_ms
            && !self.touches.is_empty()
            && self.footprint() == newer.footprint()
    }

    /// One step from this one and the next write of its gesture: each
    /// entity as this step found it and as `newer` left it.
    pub fn merged_with(&self, newer: Step) -> Step {
        let mut touches: BTreeMap<Entity, Touch> = self
            .touches
            .iter()
            .map(|touch| (touch.entity.clone(), touch.clone()))
            .collect();
        for touch in newer.touches {
            match touches.get_mut(&touch.entity) {
                Some(existing) => existing.after = touch.after,
                None => {
                    touches.insert(touch.entity.clone(), touch);
                }
            }
        }
        let mut operation_ids = self.operation_ids.clone();
        operation_ids.extend(newer.operation_ids);
        Step {
            id: self.id,
            kind: self.kind,
            project_id: self.project_id.clone(),
            generation: self.generation,
            operation_ids,
            label: self.label.clone(),
            actor: newer.actor,
            at_ms: newer.at_ms,
            // A record created and changed back to nothing is no change.
            touches: touches
                .into_values()
                .filter(|touch| match (&touch.before, &touch.after) {
                    (None, None) => false,
                    (Some(before), Some(after)) => before.differs(after),
                    _ => true,
                })
                .collect(),
            refused: None,
        }
    }
}

/// What changed between two snapshots of the same project.
///
/// Node and variable records are compared wherever both snapshots read
/// them (a node on an artboard read on only one side counts as created or
/// deleted, which is right for artboards that were created or deleted in
/// between). Pages, artboard records and the project name are compared
/// only when `outline` is set.
pub fn diff(before: &Snapshot, after: &Snapshot, outline: bool) -> Vec<Touch> {
    let mut touches = Vec::new();
    let mut push = |entity: Entity, old: Option<Record>, new: Option<Record>| {
        let changed = match (&old, &new) {
            (None, None) => false,
            (Some(old), Some(new)) => old.differs(new),
            _ => true,
        };
        if changed {
            touches.push(Touch {
                entity,
                before: old,
                after: new,
            });
        }
    };

    if outline {
        push(
            Entity::Project,
            Some(Record::Project(before.project.clone())),
            Some(Record::Project(after.project.clone())),
        );
        let pages: BTreeSet<_> = before.pages.keys().chain(after.pages.keys()).collect();
        for id in pages {
            push(
                Entity::Page(id.clone()),
                before.pages.get(id).cloned().map(Record::Page),
                after.pages.get(id).cloned().map(Record::Page),
            );
        }
        let artboards: BTreeSet<_> = before
            .artboards
            .keys()
            .chain(after.artboards.keys())
            .collect();
        for id in artboards {
            push(
                Entity::Artboard(id.clone()),
                before.artboards.get(id).cloned().map(Record::Artboard),
                after.artboards.get(id).cloned().map(Record::Artboard),
            );
        }
    }

    let old_nodes: BTreeMap<_, _> = before
        .nodes
        .values()
        .flat_map(|nodes| nodes.iter())
        .collect();
    let new_nodes: BTreeMap<_, _> = after
        .nodes
        .values()
        .flat_map(|nodes| nodes.iter())
        .collect();
    let ids: BTreeSet<_> = old_nodes.keys().chain(new_nodes.keys()).copied().collect();
    for id in ids {
        push(
            Entity::Node(id.clone()),
            old_nodes.get(id).map(|node| Record::Node((*node).clone())),
            new_nodes.get(id).map(|node| Record::Node((*node).clone())),
        );
    }

    if let (Some(old), Some(new)) = (&before.variables, &after.variables) {
        let ids: BTreeSet<_> = old.keys().chain(new.keys()).collect();
        for id in ids {
            push(
                Entity::Variable(id.clone()),
                old.get(id).cloned().map(Record::Variable),
                new.get(id).cloned().map(Record::Variable),
            );
        }
    }
    touches.sort_by(|a, b| a.entity.cmp(&b.entity));
    touches
}
