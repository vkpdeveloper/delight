//! Planning an undo: check that nobody changed what a step left behind,
//! then build the write that puts back what the step found.
//!
//! The write touches only the fields the step changed. Someone else's
//! edit to another field of the same layer stays. When someone else
//! changed one of the step's fields later, the plan stops with a
//! [`Blocked`] that names them, so undo never quietly throws away another
//! actor's work.

use crate::capture::at_index;
use crate::record::{Entity, Record, describe_field};
use crate::snapshot::{Snapshot, Source};
use crate::step::{Step, Touch};
use delight_protocol::{
    Action, ActorId, ArtboardId, CreateArtboard, CreatePage, CreateVariable, DeleteArtboard,
    DeleteNodes, DeletePage, DeleteVariable, ErrorCode, Expectations, InsertNodes, Interaction,
    MoveArtboard, MoveNodes, MovePage, NewNode, Node, NodeId, Op, OpScope, PageId, Parent,
    PatchNode, PropKey, ProtocolError, RenamePage, RenameProject, SetInstance, UpdateArtboard,
    UpdateVariable,
};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap};

/// Fields that say where a record sits. They change together, so undo
/// treats them as one.
const PLACE_FIELDS: [&str; 4] = ["page", "artboard", "parent", "order"];

/// Why a step can't be undone right now.
#[derive(Clone, Debug, PartialEq)]
pub enum Blocked {
    /// Someone changed a field the step changed, after it.
    ChangedLater {
        entity: Entity,
        name: String,
        field: String,
        by: Option<ActorId>,
    },
    /// Something the step changed was deleted after it.
    DeletedLater { entity: Entity, name: String },
    /// Something the step deleted is back, and differs from how it was.
    Restored { entity: Entity, name: String },
    /// What the step deleted sat inside something that's gone now.
    ParentGone { entity: Entity, name: String },
    /// Someone put something inside what the step created.
    AddedInside {
        entity: Entity,
        name: String,
        child: String,
        by: Option<ActorId>,
    },
    /// The step changed something undo can't put back yet.
    Unsupported {
        entity: Entity,
        name: String,
        what: String,
    },
    /// A checkpoint was restored after the step.
    Generation,
    /// The step was recorded as not undoable.
    Refused(String),
}

/// The write that undoes a step.
#[derive(Clone, Debug, PartialEq)]
pub struct Plan {
    /// Empty when everything the step changed is already back.
    pub ops: Vec<Op>,
    pub expect: Expectations,
}

/// Plans the write that undoes `step` against the project as it is now.
pub fn plan<S: Source + ?Sized>(
    source: &S,
    step: &Step,
) -> Result<Result<Plan, Blocked>, ProtocolError> {
    if let Some(reason) = &step.refused {
        return Ok(Err(Blocked::Refused(reason.clone())));
    }
    let snapshot = snapshot_for(source, step)?;
    if snapshot.project.generation != step.generation {
        return Ok(Err(Blocked::Generation));
    }
    let builder = Builder::new(step, &snapshot);
    Ok(builder.and_then(Builder::build))
}

/// Reads what checking and undoing `step` needs.
pub fn snapshot_for<S: Source + ?Sized>(
    source: &S,
    step: &Step,
) -> Result<Snapshot, ProtocolError> {
    let mut snapshot = Snapshot::outline(source)?;
    let mut created_pages = BTreeSet::new();
    for touch in &step.touches {
        match &touch.entity {
            Entity::Node(id) => {
                for record in [&touch.before, &touch.after].into_iter().flatten() {
                    if let Record::Node(node) = record {
                        snapshot.load_artboard(source, &node.artboard_id)?;
                        if let Some(parent) = &node.parent_id {
                            snapshot.find_node(source, parent)?;
                        }
                    }
                }
                // Undo writes an interaction back only while the layer it
                // names exists, so it has to know where those layers are,
                // and only while a `set` or `toggle` still fits its
                // instance, so it reads those instances' definitions.
                if let Some(Record::Node(node)) = &touch.before {
                    for target in node.interactions.iter().filter_map(Interaction::node) {
                        snapshot.find_node(source, target)?;
                    }
                    for interaction in &node.interactions {
                        if !matches!(interaction.action, Action::Set(_) | Action::Toggle(_)) {
                            continue;
                        }
                        let target = match interaction.node() {
                            None => Some(node.clone()),
                            Some(id) => snapshot.node(id).cloned(),
                        };
                        let component = target
                            .as_ref()
                            .and_then(|target| target.instance.as_ref())
                            .map(|instance| instance.component_id.clone());
                        if let Some(id) = component
                            && !snapshot.components.contains_key(&id)
                            && let Some(definition) = source.component(&id)?
                        {
                            snapshot.components.insert(id, definition);
                        }
                    }
                }
                snapshot.find_node(source, id)?;
            }
            Entity::Artboard(id) => snapshot.load_artboard(source, id)?,
            Entity::Page(id) if touch.created() => {
                created_pages.insert(id.clone());
            }
            Entity::Variable(_) => snapshot.load_variables(source)?,
            _ => {}
        }
    }
    let on_created_pages: Vec<ArtboardId> = snapshot
        .artboards
        .values()
        .filter(|artboard| created_pages.contains(&artboard.page_id))
        .map(|artboard| artboard.id.clone())
        .collect();
    for id in on_created_pages {
        snapshot.load_artboard(source, &id)?;
    }
    Ok(snapshot)
}

/// Where an item sits among its siblings.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
enum Slot {
    Pages,
    Page(PageId),
    Root(ArtboardId),
    Inside(NodeId),
}

/// Sibling lists as the undo write will leave them, op by op, so each
/// move and insert gets the index that lands it back in its old place.
struct Lists<'a> {
    snapshot: &'a Snapshot,
    lists: HashMap<Slot, Vec<(String, String)>>,
}

impl<'a> Lists<'a> {
    fn new(snapshot: &'a Snapshot) -> Self {
        Self {
            snapshot,
            lists: HashMap::new(),
        }
    }

    fn list(&mut self, slot: &Slot) -> &mut Vec<(String, String)> {
        let snapshot = self.snapshot;
        self.lists
            .entry(slot.clone())
            .or_insert_with(|| match slot {
                Slot::Pages => snapshot
                    .sorted_pages()
                    .into_iter()
                    .map(|page| (page.order.clone(), page.id.0.clone()))
                    .collect(),
                Slot::Page(page) => snapshot
                    .artboards_on(page)
                    .into_iter()
                    .map(|artboard| (artboard.order.clone(), artboard.id.0.clone()))
                    .collect(),
                Slot::Root(artboard) => snapshot
                    .children(artboard, None)
                    .into_iter()
                    .map(|node| (node.order.clone(), node.id.0.clone()))
                    .collect(),
                Slot::Inside(parent) => match snapshot.node(parent) {
                    Some(node) => snapshot
                        .children(&node.artboard_id, Some(parent))
                        .into_iter()
                        .map(|node| (node.order.clone(), node.id.0.clone()))
                        .collect(),
                    None => Vec::new(),
                },
            })
    }

    fn remove(&mut self, slot: &Slot, id: &str) {
        self.list(slot).retain(|(_, item)| item != id);
    }

    /// Puts `id` into `slot` by its old order key and returns its index.
    fn place(&mut self, slot: &Slot, id: &str, order: &str) -> usize {
        let list = self.list(slot);
        list.retain(|(_, item)| item != id);
        let key = (order.to_owned(), id.to_owned());
        let index = list.iter().take_while(|entry| **entry < key).count();
        list.insert(index, key);
        index
    }
}

/// Where nodes sit during the undo write: parents and artboards as the
/// ops so far leave them.
struct Tree<'a> {
    snapshot: &'a Snapshot,
    parent: HashMap<NodeId, Option<NodeId>>,
    root_artboard: HashMap<NodeId, ArtboardId>,
}

impl<'a> Tree<'a> {
    fn new(snapshot: &'a Snapshot) -> Self {
        Self {
            snapshot,
            parent: HashMap::new(),
            root_artboard: HashMap::new(),
        }
    }

    fn parent_of(&self, id: &NodeId) -> Option<NodeId> {
        match self.parent.get(id) {
            Some(parent) => parent.clone(),
            None => self
                .snapshot
                .node(id)
                .and_then(|node| node.parent_id.clone()),
        }
    }

    fn artboard_of(&self, id: &NodeId) -> Option<ArtboardId> {
        let mut current = id.clone();
        for _ in 0..10_000 {
            match self.parent_of(&current) {
                Some(parent) => current = parent,
                None => {
                    return self
                        .root_artboard
                        .get(&current)
                        .cloned()
                        .or_else(|| self.snapshot.node(&current).map(|n| n.artboard_id.clone()));
                }
            }
        }
        None
    }

    fn slot_of(&self, id: &NodeId) -> Option<Slot> {
        match self.parent_of(id) {
            Some(parent) => Some(Slot::Inside(parent)),
            None => self.artboard_of(id).map(Slot::Root),
        }
    }

    fn set(&mut self, id: &NodeId, parent: Option<NodeId>, artboard: &ArtboardId) {
        self.parent.insert(id.clone(), parent);
        self.root_artboard.insert(id.clone(), artboard.clone());
    }
}

/// What the undo write does to each kind of thing, before ops are laid
/// out in order.
struct Builder<'a> {
    step: &'a Step,
    snapshot: &'a Snapshot,
    touches: BTreeMap<Entity, &'a Touch>,
}

fn node(record: &Option<Record>) -> Option<&Node> {
    match record {
        Some(Record::Node(node)) => Some(node),
        _ => None,
    }
}

impl<'a> Builder<'a> {
    fn new(step: &'a Step, snapshot: &'a Snapshot) -> Result<Self, Blocked> {
        let builder = Self {
            step,
            snapshot,
            touches: step
                .touches
                .iter()
                .map(|touch| (touch.entity.clone(), touch))
                .collect(),
        };
        builder.check()?;
        Ok(builder)
    }

    fn current(&self, entity: &Entity) -> Option<Record> {
        self.snapshot.record(entity)
    }

    fn created(&self, entity: &Entity) -> bool {
        self.touches
            .get(entity)
            .is_some_and(|touch| touch.created())
    }

    /// Whether the entity exists once the undo is done.
    fn exists_after_undo(&self, entity: &Entity) -> bool {
        match self.touches.get(entity) {
            Some(touch) => touch.before.is_some(),
            None => self.current(entity).is_some(),
        }
    }

    /// The interactions of `old` undo can write back: the ones still
    /// stored, and the ones whose screen and layer exist once the undo is
    /// done. A link to something deleted since can't be written again, so
    /// it stays out rather than stopping the whole undo.
    fn restorable_interactions(&self, old: &Node, now: Option<&Node>) -> Vec<Interaction> {
        old.interactions
            .iter()
            .filter(|interaction| {
                let kept = now.is_some_and(|now| now.interactions.contains(interaction));
                let screen = interaction
                    .artboard()
                    .is_none_or(|id| self.exists_after_undo(&Entity::Artboard(id.clone())));
                let layer = interaction
                    .node()
                    .is_none_or(|id| self.exists_after_undo(&Entity::Node(id.clone())));
                kept || (screen && layer && self.value_change_fits(old, interaction))
            })
            .cloned()
            .collect()
    }

    /// Whether a `set` or `toggle` still fits the instance it changes, as
    /// the write engine will check. Other interactions always fit.
    fn value_change_fits(&self, old: &Node, interaction: &Interaction) -> bool {
        let (name, value) = match &interaction.action {
            Action::Set(action) => (&action.name, Some(&action.value)),
            Action::Toggle(action) => (&action.name, None),
            _ => return true,
        };
        let target = match interaction.node() {
            None => Some(old.clone()),
            Some(id) => match self.touches.get(&Entity::Node(id.clone())) {
                Some(touch) => node(&touch.before).cloned(),
                None => self.snapshot.node(id).cloned(),
            },
        };
        let Some(definition) = target
            .as_ref()
            .and_then(|target| target.instance.as_ref())
            .and_then(|instance| self.snapshot.components.get(&instance.component_id))
        else {
            return false;
        };
        match value {
            Some(value) => delight_protocol::set_fits(definition, name, value),
            None => delight_protocol::toggle_fits(definition, name),
        }
    }

    // ---- Checks ----

    fn check(&self) -> Result<(), Blocked> {
        for touch in &self.step.touches {
            self.check_touch(touch)?;
        }
        Ok(())
    }

    fn check_touch(&self, touch: &Touch) -> Result<(), Blocked> {
        let entity = &touch.entity;
        let name = touch.name().to_owned();
        let current = self.current(entity);
        match (&touch.before, &touch.after, &current) {
            (_, Some(_), None) if touch.created() => Ok(()),
            (_, Some(_), None) => Err(Blocked::DeletedLater {
                entity: entity.clone(),
                name,
            }),
            (Some(before), None, Some(now)) => {
                if before.differs(now) {
                    Err(Blocked::Restored {
                        entity: entity.clone(),
                        name,
                    })
                } else {
                    Ok(())
                }
            }
            (Some(before), None, None) => self.check_restorable(entity, before),
            (_, Some(after), Some(now)) => {
                self.check_fields(touch, after, now)?;
                self.check_supported(touch)?;
                if touch.created() {
                    self.check_nothing_inside(entity, &name)?;
                }
                Ok(())
            }
            (None, None, _) => Ok(()),
        }
    }

    fn check_fields(&self, touch: &Touch, after: &Record, now: &Record) -> Result<(), Blocked> {
        let after_fields = after.fields();
        let now_fields = now.fields();
        let before_fields = touch
            .before
            .as_ref()
            .map(Record::fields)
            .unwrap_or_default();
        let changed = touch.changed_fields();
        let moved = changed
            .keys()
            .any(|field| PLACE_FIELDS.contains(&field.as_str()));
        let place = |fields: &BTreeMap<String, Value>| -> Vec<Option<Value>> {
            PLACE_FIELDS
                .iter()
                .map(|field| fields.get(*field).cloned())
                .collect()
        };
        let blocked = |field: &str| Blocked::ChangedLater {
            entity: touch.entity.clone(),
            name: touch.name().to_owned(),
            field: field.to_owned(),
            by: now.edited_by().cloned(),
        };
        if moved {
            let now_place = place(&now_fields);
            if now_place != place(&after_fields) && now_place != place(&before_fields) {
                return Err(blocked("order"));
            }
        }
        for field in changed.keys() {
            if PLACE_FIELDS.contains(&field.as_str()) {
                continue;
            }
            let now_value = now_fields.get(field);
            if now_value != after_fields.get(field) && now_value != before_fields.get(field) {
                return Err(blocked(field));
            }
        }
        // Something the step created must be as the step left it in every
        // field, or deleting it would throw away someone's edit.
        if touch.created() && after.differs(now) {
            let field = after_fields
                .keys()
                .chain(now_fields.keys())
                .find(|field| after_fields.get(*field) != now_fields.get(*field))
                .cloned()
                .unwrap_or_default();
            return Err(blocked(&field));
        }
        Ok(())
    }

    fn check_supported(&self, touch: &Touch) -> Result<(), Blocked> {
        let (Some(before), Some(after)) = (&touch.before, &touch.after) else {
            return Ok(());
        };
        let unsupported = |what: &str| Blocked::Unsupported {
            entity: touch.entity.clone(),
            name: touch.name().to_owned(),
            what: what.to_owned(),
        };
        match (before, after) {
            (Record::Node(old), Record::Node(new)) => {
                if old.kind != new.kind {
                    return Err(unsupported("its layer type"));
                }
                match (&old.instance, &new.instance) {
                    (None, None) => {}
                    (Some(old), Some(new)) => {
                        let extra_variants =
                            new.variants.keys().any(|k| !old.variants.contains_key(k));
                        let extra_props = new.props.keys().any(|k| !old.props.contains_key(k));
                        if extra_variants || extra_props {
                            return Err(unsupported("its component settings"));
                        }
                    }
                    _ => return Err(unsupported("whether it's a component instance")),
                }
            }
            (Record::Variable(old), Record::Variable(new)) => {
                if old.collection_id != new.collection_id
                    || old.value_type != new.value_type
                    || old.tier != new.tier
                {
                    return Err(unsupported("its collection, type or tier"));
                }
                if new.values.keys().any(|mode| !old.values.contains_key(mode)) {
                    return Err(unsupported("a value it added for a mode"));
                }
            }
            _ => {}
        }
        Ok(())
    }

    /// What the step deleted can come back only where it was.
    fn check_restorable(&self, entity: &Entity, before: &Record) -> Result<(), Blocked> {
        let gone = |entity: &Entity| !self.exists_after_undo(entity);
        let parent_gone = match before {
            Record::Node(node) => match &node.parent_id {
                Some(parent) => gone(&Entity::Node(parent.clone())),
                None => gone(&Entity::Artboard(node.artboard_id.clone())),
            },
            Record::Artboard(artboard) => gone(&Entity::Page(artboard.page_id.clone())),
            _ => false,
        };
        if parent_gone {
            return Err(Blocked::ParentGone {
                entity: entity.clone(),
                name: before.name().to_owned(),
            });
        }
        Ok(())
    }

    /// Nothing that someone else put inside what the step created may be
    /// deleted with it.
    fn check_nothing_inside(&self, entity: &Entity, name: &str) -> Result<(), Blocked> {
        let added = |child: Entity, child_name: &str, by: Option<ActorId>| Blocked::AddedInside {
            entity: entity.clone(),
            name: name.to_owned(),
            child: format!("{} {}", child.kind_word(), child_name),
            by,
        };
        // A child stays only if the step neither created it nor moves it
        // back out.
        let stays = |child: &Entity| {
            !self.created(child) && !self.exists_elsewhere_after_undo(child, entity)
        };
        match entity {
            Entity::Node(id) => {
                let Some(node) = self.snapshot.node(id) else {
                    return Ok(());
                };
                for child in self.snapshot.children(&node.artboard_id, Some(id)) {
                    let child_entity = Entity::Node(child.id.clone());
                    if stays(&child_entity) {
                        return Err(added(
                            child_entity,
                            &child.name,
                            child.last_edited_by.clone(),
                        ));
                    }
                }
            }
            Entity::Artboard(id) => {
                if let Some(nodes) = self.snapshot.nodes.get(id) {
                    for child in nodes.values() {
                        let child_entity = Entity::Node(child.id.clone());
                        if stays(&child_entity) {
                            return Err(added(
                                child_entity,
                                &child.name,
                                child.last_edited_by.clone(),
                            ));
                        }
                    }
                }
            }
            Entity::Page(id) => {
                for artboard in self.snapshot.artboards_on(id) {
                    let child_entity = Entity::Artboard(artboard.id.clone());
                    if stays(&child_entity) {
                        return Err(added(
                            child_entity,
                            &artboard.name,
                            artboard.last_edited_by.clone(),
                        ));
                    }
                }
            }
            _ => {}
        }
        Ok(())
    }

    /// Whether the undo moves `child` out of `container`, where the step
    /// put it.
    fn exists_elsewhere_after_undo(&self, child: &Entity, container: &Entity) -> bool {
        let Some(touch) = self.touches.get(child) else {
            return false;
        };
        match (&touch.before, container) {
            (Some(Record::Node(node)), Entity::Node(id)) => node.parent_id.as_ref() != Some(id),
            (Some(Record::Node(node)), Entity::Artboard(id)) => node.artboard_id != *id,
            (Some(Record::Artboard(artboard)), Entity::Page(id)) => artboard.page_id != *id,
            _ => false,
        }
    }

    // ---- Ops ----

    fn build(self) -> Result<Plan, Blocked> {
        let mut out = Ops::default();
        let mut lists = Lists::new(self.snapshot);
        let mut tree = Tree::new(self.snapshot);

        self.restore_pages(&mut out, &mut lists);
        self.restore_artboards(&mut out, &mut lists);
        self.restore_page_fields(&mut out, &mut lists);
        self.restore_artboard_fields(&mut out, &mut lists);
        self.restore_variables(&mut out);
        self.restore_nodes(&mut out, &mut lists, &mut tree);
        self.move_nodes_back(&mut out, &mut lists, &mut tree);
        self.patch_nodes(&mut out);
        self.delete_created(&mut out);
        self.restore_project(&mut out);
        Ok(out.finish(self))
    }

    fn restore_pages(&self, out: &mut Ops, lists: &mut Lists) {
        for touch in self.deleted_of(|entity| matches!(entity, Entity::Page(_))) {
            let Some(Record::Page(page)) = &touch.before else {
                continue;
            };
            let index = lists.place(&Slot::Pages, page.id.as_str(), &page.order);
            out.main.push(Op::CreatePage(CreatePage {
                id: Some(page.id.clone()),
                name: page.name.clone(),
                position: at_index(index),
            }));
        }
    }

    fn restore_artboards(&self, out: &mut Ops, lists: &mut Lists) {
        for touch in self.deleted_of(|entity| matches!(entity, Entity::Artboard(_))) {
            let Some(Record::Artboard(artboard)) = &touch.before else {
                continue;
            };
            out.main.push(Op::CreateArtboard(CreateArtboard {
                id: Some(artboard.id.clone()),
                page_id: artboard.page_id.clone(),
                name: artboard.name.clone(),
                x: artboard.x,
                y: artboard.y,
                width: artboard.width,
                height: artboard.height,
                modes: artboard.modes.clone(),
            }));
            let slot = Slot::Page(artboard.page_id.clone());
            let index = lists.place(&slot, artboard.id.as_str(), &artboard.order);
            out.main.push(Op::MoveArtboard(MoveArtboard {
                artboard_id: artboard.id.clone(),
                page_id: artboard.page_id.clone(),
                position: at_index(index),
            }));
            if let Some(flow) = &artboard.flow {
                out.main.push(Op::UpdateArtboard(UpdateArtboard {
                    flow: Some(flow.clone()),
                    ..update_artboard(&artboard.id)
                }));
            }
            if artboard.locked {
                out.lock_artboards.insert(artboard.id.clone());
            }
        }
    }

    fn restore_page_fields(&self, out: &mut Ops, lists: &mut Lists) {
        for touch in self.changed_of(|entity| matches!(entity, Entity::Page(_))) {
            let (Some(Record::Page(page)), Some(Record::Page(now))) =
                (&touch.before, self.current(&touch.entity))
            else {
                continue;
            };
            let changed = touch.changed_fields();
            if changed.contains_key("name") && now.name != page.name {
                out.main.push(Op::RenamePage(RenamePage {
                    page_id: page.id.clone(),
                    name: page.name.clone(),
                }));
            }
            if changed.contains_key("order") && now.order != page.order {
                let index = lists.place(&Slot::Pages, page.id.as_str(), &page.order);
                out.main.push(Op::MovePage(MovePage {
                    page_id: page.id.clone(),
                    position: at_index(index),
                }));
            }
        }
    }

    fn restore_artboard_fields(&self, out: &mut Ops, lists: &mut Lists) {
        for touch in self.changed_of(|entity| matches!(entity, Entity::Artboard(_))) {
            let (Some(Record::Artboard(old)), Some(Record::Artboard(now))) =
                (&touch.before, self.current(&touch.entity))
            else {
                continue;
            };
            let changed = touch.changed_fields();
            let field = |name: &str| changed.contains_key(name);
            let flow_back = field("flow") && now.flow != old.flow;
            let update = UpdateArtboard {
                artboard_id: old.id.clone(),
                name: (field("name") && now.name != old.name).then(|| old.name.clone()),
                x: (field("x") && now.x != old.x).then_some(old.x),
                y: (field("y") && now.y != old.y).then_some(old.y),
                width: (field("width") && now.width != old.width).then_some(old.width),
                height: (field("height") && now.height != old.height).then_some(old.height),
                modes: (field("modes") && now.modes != old.modes).then(|| old.modes.clone()),
                locked: None,
                flow: if flow_back { old.flow.clone() } else { None },
                remove_flow: flow_back && old.flow.is_none(),
            };
            let any = update.name.is_some()
                || update.x.is_some()
                || update.y.is_some()
                || update.width.is_some()
                || update.height.is_some()
                || update.modes.is_some()
                || flow_back;
            if any {
                out.open_artboards.insert(old.id.clone());
                out.main.push(Op::UpdateArtboard(update));
            }
            if (field("page") || field("order"))
                && (now.page_id != old.page_id || now.order != old.order)
            {
                lists.remove(&Slot::Page(now.page_id.clone()), old.id.as_str());
                let slot = Slot::Page(old.page_id.clone());
                let index = lists.place(&slot, old.id.as_str(), &old.order);
                out.main.push(Op::MoveArtboard(MoveArtboard {
                    artboard_id: old.id.clone(),
                    page_id: old.page_id.clone(),
                    position: at_index(index),
                }));
            }
            self.plan_lock(out, &touch.entity, old.locked, now.locked, field("locked"));
        }
    }

    fn restore_variables(&self, out: &mut Ops) {
        for touch in &self.step.touches {
            if !matches!(touch.entity, Entity::Variable(_)) {
                continue;
            }
            let current = self.current(&touch.entity);
            match (&touch.before, &touch.after, &current) {
                (Some(Record::Variable(old)), None, None) => {
                    out.main.push(Op::CreateVariable(CreateVariable {
                        id: Some(old.id.clone()),
                        collection_id: old.collection_id.clone(),
                        name: old.name.clone(),
                        value_type: old.value_type,
                        tier: old.tier,
                        values: old.values.clone(),
                        css_name: Some(old.css_name.clone()),
                        description: old.description.clone(),
                    }));
                }
                (Some(Record::Variable(old)), Some(_), Some(Record::Variable(now))) => {
                    let changed = touch.changed_fields();
                    let field = |name: &str| changed.contains_key(name);
                    let values: BTreeMap<_, _> = old
                        .values
                        .iter()
                        .filter(|(mode, value)| {
                            field(&format!("values.{}", mode.as_str()))
                                && now.values.get(*mode) != Some(*value)
                        })
                        .map(|(mode, value)| (mode.clone(), value.clone()))
                        .collect();
                    let update = UpdateVariable {
                        variable_id: old.id.clone(),
                        name: (field("name") && now.name != old.name).then(|| old.name.clone()),
                        css_name: (field("cssName") && now.css_name != old.css_name)
                            .then(|| old.css_name.clone()),
                        description: (field("description") && now.description != old.description)
                            .then(|| old.description.clone()),
                        values,
                    };
                    if update.name.is_some()
                        || update.css_name.is_some()
                        || update.description.is_some()
                        || !update.values.is_empty()
                    {
                        out.main.push(Op::UpdateVariable(update));
                    }
                }
                (None, Some(_), Some(Record::Variable(now))) => {
                    out.late.push(Op::DeleteVariable(DeleteVariable {
                        variable_id: now.id.clone(),
                        replacement: None,
                    }));
                }
                _ => {}
            }
        }
    }

    /// Inserts what the step deleted, each deleted subtree in one insert,
    /// where it was.
    fn restore_nodes(&self, out: &mut Ops, lists: &mut Lists, tree: &mut Tree) {
        let deleted: BTreeMap<&NodeId, &Node> = self
            .step
            .touches
            .iter()
            .filter(|touch| touch.deleted() && self.current(&touch.entity).is_none())
            .filter_map(|touch| node(&touch.before))
            .map(|node| (&node.id, node))
            .collect();
        let mut children: BTreeMap<&NodeId, Vec<&Node>> = BTreeMap::new();
        let mut roots: Vec<&Node> = Vec::new();
        for node in deleted.values().copied() {
            match &node.parent_id {
                Some(parent) if deleted.contains_key(parent) => {
                    children.entry(parent).or_default().push(node);
                }
                _ => roots.push(node),
            }
        }
        for list in children.values_mut() {
            list.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));
        }
        roots.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));

        for root in roots {
            let artboard = match &root.parent_id {
                Some(parent) => tree.artboard_of(parent),
                None => Some(root.artboard_id.clone()),
            };
            let Some(artboard) = artboard else {
                continue;
            };
            let slot = match &root.parent_id {
                Some(parent) => Slot::Inside(parent.clone()),
                None => Slot::Root(artboard.clone()),
            };
            let index = lists.place(&slot, root.id.as_str(), &root.order);
            let mut nodes = Vec::new();
            let mut stack = vec![root];
            while let Some(node) = stack.pop() {
                let nested = node.id != root.id;
                nodes.push(NewNode {
                    id: Some(node.id.clone()),
                    parent_id: if nested { node.parent_id.clone() } else { None },
                    kind: node.kind,
                    name: node.name.clone(),
                    props: node.props.clone(),
                    instance: node.instance.clone(),
                    slot: node.slot.clone(),
                    // Written once every layer is back, so a link may name
                    // a layer another insert of this undo brings back.
                    interactions: Vec::new(),
                });
                tree.set(&node.id, node.parent_id.clone(), &artboard);
                if nested && let Some(parent) = &node.parent_id {
                    lists.place(&Slot::Inside(parent.clone()), node.id.as_str(), &node.order);
                }
                let interactions = self.restorable_interactions(node, None);
                if !node.visible || !interactions.is_empty() {
                    out.after_insert.push(Op::PatchNode(PatchNode {
                        visible: (!node.visible).then_some(false),
                        interactions: (!interactions.is_empty()).then_some(interactions),
                        ..patch_node(&node.id)
                    }));
                }
                if node.locked {
                    out.lock_nodes.insert(node.id.clone());
                }
                if let Some(kids) = children.get(&node.id) {
                    // Depth first, so each parent precedes its children
                    // and siblings keep their order.
                    stack.extend(kids.iter().rev().copied());
                }
            }
            out.open_artboards.insert(artboard.clone());
            if let Some(parent) = &root.parent_id {
                out.open_nodes.insert(parent.clone());
            }
            out.main.push(Op::InsertNodes(InsertNodes {
                parent: Parent {
                    artboard_id: artboard,
                    node_id: root.parent_id.clone(),
                },
                position: at_index(index),
                nodes,
            }));
        }
    }

    /// Moves what the step moved back where it was, parents first.
    fn move_nodes_back(&self, out: &mut Ops, lists: &mut Lists, tree: &mut Tree) {
        let mut moves: Vec<(usize, &Node)> = Vec::new();
        for touch in self.changed_of(|entity| matches!(entity, Entity::Node(_))) {
            let (Some(old), Some(Record::Node(now))) =
                (node(&touch.before), self.current(&touch.entity))
            else {
                continue;
            };
            let changed = touch.changed_fields();
            let parent_moved = changed.contains_key("parent") || changed.contains_key("order");
            let root_moved = changed.contains_key("artboard") && old.parent_id.is_none();
            let away = now.parent_id != old.parent_id
                || now.order != old.order
                || (old.parent_id.is_none() && now.artboard_id != old.artboard_id);
            if (parent_moved || root_moved) && away {
                moves.push((self.depth(old), old));
            }
        }
        moves.sort_by(|a, b| {
            a.0.cmp(&b.0)
                .then_with(|| a.1.order.cmp(&b.1.order))
                .then_with(|| a.1.id.cmp(&b.1.id))
        });
        for (_, old) in moves {
            let artboard = match &old.parent_id {
                Some(parent) => tree.artboard_of(parent),
                None => Some(old.artboard_id.clone()),
            };
            let Some(artboard) = artboard else {
                continue;
            };
            if let Some(from) = tree.slot_of(&old.id) {
                lists.remove(&from, old.id.as_str());
                if let Slot::Inside(parent) = &from {
                    out.open_nodes.insert(parent.clone());
                }
            }
            if let Some(from) = tree.artboard_of(&old.id) {
                out.open_artboards.insert(from);
            }
            let slot = match &old.parent_id {
                Some(parent) => Slot::Inside(parent.clone()),
                None => Slot::Root(artboard.clone()),
            };
            let index = lists.place(&slot, old.id.as_str(), &old.order);
            tree.set(&old.id, old.parent_id.clone(), &artboard);
            out.open_artboards.insert(artboard.clone());
            out.open_nodes.insert(old.id.clone());
            if let Some(parent) = &old.parent_id {
                out.open_nodes.insert(parent.clone());
            }
            out.main.push(Op::MoveNodes(MoveNodes {
                node_ids: vec![old.id.clone()],
                parent: Parent {
                    artboard_id: artboard,
                    node_id: old.parent_id.clone(),
                },
                position: at_index(index),
            }));
        }
    }

    /// How deep a node sat before the step, following its old parents.
    fn depth(&self, node: &Node) -> usize {
        let mut depth = 0;
        let mut parent = node.parent_id.clone();
        while let Some(id) = parent {
            depth += 1;
            if depth > 10_000 {
                break;
            }
            parent = match self.touches.get(&Entity::Node(id.clone())) {
                Some(touch) => match &touch.before {
                    Some(Record::Node(old)) => old.parent_id.clone(),
                    _ => None,
                },
                None => self.snapshot.node(&id).and_then(|n| n.parent_id.clone()),
            };
        }
        depth
    }

    /// Puts back names, visibility, properties and component settings.
    fn patch_nodes(&self, out: &mut Ops) {
        for touch in self.changed_of(|entity| matches!(entity, Entity::Node(_))) {
            let (Some(old), Some(Record::Node(now))) =
                (node(&touch.before), self.current(&touch.entity))
            else {
                continue;
            };
            let changed = touch.changed_fields();
            let field = |name: &str| changed.contains_key(name);

            if field("instance")
                && now.instance != old.instance
                && let Some(instance) = &old.instance
            {
                out.open_nodes.insert(old.id.clone());
                out.main.push(Op::SetInstance(SetInstance {
                    node_id: old.id.clone(),
                    component_id: Some(instance.component_id.clone()),
                    variants: instance.variants.clone(),
                    props: instance.props.clone(),
                    reset: Vec::new(),
                    reset_all: false,
                }));
            }

            let mut set = BTreeMap::new();
            let mut unset: Vec<PropKey> = Vec::new();
            for name in changed.keys() {
                let Some(key) = name.strip_prefix("props.") else {
                    continue;
                };
                let key = PropKey::new(key);
                let was = old.props.get(&key);
                if now.props.get(&key) == was {
                    continue;
                }
                match was {
                    Some(value) => {
                        set.insert(key, value.clone());
                    }
                    None => unset.push(key),
                }
            }
            let interactions = (field("interactions") && now.interactions != old.interactions)
                .then(|| self.restorable_interactions(old, Some(&now)))
                .filter(|list| *list != now.interactions);
            let patch = PatchNode {
                node_id: old.id.clone(),
                name: (field("name") && now.name != old.name).then(|| old.name.clone()),
                visible: (field("visible") && now.visible != old.visible).then_some(old.visible),
                locked: None,
                set,
                unset,
                interactions,
            };
            if patch.name.is_some()
                || patch.visible.is_some()
                || !patch.set.is_empty()
                || !patch.unset.is_empty()
                || patch.interactions.is_some()
            {
                out.open_nodes.insert(old.id.clone());
                out.open_artboards.insert(now.artboard_id.clone());
                out.main.push(Op::PatchNode(patch));
            }
            self.plan_lock(out, &touch.entity, old.locked, now.locked, field("locked"));
        }
    }

    /// Deletes what the step created: layers first, then artboards and
    /// pages, each only once with whatever it holds.
    fn delete_created(&self, out: &mut Ops) {
        let created_now = |entity: &Entity| self.created(entity) && self.current(entity).is_some();

        let mut roots: Vec<&Node> = Vec::new();
        for touch in &self.step.touches {
            if !matches!(touch.entity, Entity::Node(_)) || !created_now(&touch.entity) {
                continue;
            }
            let Some(Record::Node(now)) = self.current(&touch.entity) else {
                continue;
            };
            let Some(current) = self.snapshot.node(&now.id) else {
                continue;
            };
            if current.locked {
                out.open_nodes.insert(current.id.clone());
            }
            let inside_created = current
                .parent_id
                .as_ref()
                .is_some_and(|parent| self.created(&Entity::Node(parent.clone())));
            let on_created_artboard = created_now(&Entity::Artboard(current.artboard_id.clone()));
            if !inside_created && !on_created_artboard {
                roots.push(current);
            }
        }
        roots.sort_by(|a, b| a.id.cmp(&b.id));
        if !roots.is_empty() {
            for root in &roots {
                out.open_artboards.insert(root.artboard_id.clone());
                if let Some(parent) = &root.parent_id {
                    out.open_nodes.insert(parent.clone());
                }
            }
            out.late.push(Op::DeleteNodes(DeleteNodes {
                node_ids: roots.iter().map(|node| node.id.clone()).collect(),
            }));
        }

        for touch in &self.step.touches {
            let Entity::Artboard(id) = &touch.entity else {
                continue;
            };
            if !created_now(&touch.entity) {
                continue;
            }
            let Some(artboard) = self.snapshot.artboards.get(id) else {
                continue;
            };
            out.open_artboards.insert(id.clone());
            if let Some(nodes) = self.snapshot.nodes.get(id) {
                for node in nodes.values().filter(|node| node.locked) {
                    out.open_nodes.insert(node.id.clone());
                }
            }
            if !created_now(&Entity::Page(artboard.page_id.clone())) {
                out.late.push(Op::DeleteArtboard(DeleteArtboard {
                    artboard_id: id.clone(),
                }));
            }
        }

        for touch in &self.step.touches {
            let Entity::Page(id) = &touch.entity else {
                continue;
            };
            if !created_now(&touch.entity) {
                continue;
            }
            for artboard in self.snapshot.artboards_on(id) {
                out.open_artboards.insert(artboard.id.clone());
            }
            out.late.push(Op::DeletePage(DeletePage {
                page_id: id.clone(),
            }));
        }
    }

    fn restore_project(&self, out: &mut Ops) {
        let Some(touch) = self.touches.get(&Entity::Project) else {
            return;
        };
        if let (Some(Record::Project(old)), Some(Record::Project(now))) =
            (&touch.before, self.current(&Entity::Project))
            && old.name != now.name
        {
            out.late.push(Op::RenameProject(RenameProject {
                name: old.name.clone(),
            }));
        }
    }

    /// Notes the lock an existing layer or artboard should end with.
    fn plan_lock(&self, out: &mut Ops, entity: &Entity, was: bool, now: bool, changed: bool) {
        if !changed || was == now {
            return;
        }
        match (entity, was) {
            (Entity::Node(id), true) => {
                out.lock_nodes.insert(id.clone());
            }
            (Entity::Node(id), false) => {
                out.open_nodes.insert(id.clone());
                out.keep_open_nodes.insert(id.clone());
            }
            (Entity::Artboard(id), true) => {
                out.lock_artboards.insert(id.clone());
            }
            (Entity::Artboard(id), false) => {
                out.open_artboards.insert(id.clone());
                out.keep_open_artboards.insert(id.clone());
            }
            _ => {}
        }
    }

    /// Touches of one kind that the step deleted, in order.
    fn deleted_of(&self, kind: impl Fn(&Entity) -> bool) -> Vec<&'a Touch> {
        let mut touches: Vec<&Touch> = self
            .step
            .touches
            .iter()
            .filter(|touch| kind(&touch.entity) && touch.deleted())
            .filter(|touch| self.current(&touch.entity).is_none())
            .collect();
        touches.sort_by_key(|touch| order_key(&touch.before));
        touches
    }

    /// Touches of one kind that exist on both sides, in order.
    fn changed_of(&self, kind: impl Fn(&Entity) -> bool) -> Vec<&'a Touch> {
        let mut touches: Vec<&Touch> = self
            .step
            .touches
            .iter()
            .filter(|touch| kind(&touch.entity) && touch.before.is_some() && touch.after.is_some())
            .collect();
        touches.sort_by_key(|touch| order_key(&touch.before));
        touches
    }
}

fn order_key(record: &Option<Record>) -> (String, String) {
    match record {
        Some(Record::Page(page)) => (page.order.clone(), page.id.0.clone()),
        Some(Record::Artboard(artboard)) => (artboard.order.clone(), artboard.id.0.clone()),
        Some(Record::Node(node)) => (node.order.clone(), node.id.0.clone()),
        Some(record) => (String::new(), record.entity().id_str().to_owned()),
        None => (String::new(), String::new()),
    }
}

/// The undo write's ops by phase, and what has to be unlocked for them.
#[derive(Default)]
struct Ops {
    main: Vec<Op>,
    after_insert: Vec<Op>,
    late: Vec<Op>,
    /// Artboards and layers the write edits. Locked ones are unlocked
    /// first and locked again after.
    open_artboards: BTreeSet<ArtboardId>,
    open_nodes: BTreeSet<NodeId>,
    /// Ones the step locked: they stay unlocked.
    keep_open_artboards: BTreeSet<ArtboardId>,
    keep_open_nodes: BTreeSet<NodeId>,
    /// Ones to lock at the end: the step unlocked them, or they come back
    /// locked.
    lock_artboards: BTreeSet<ArtboardId>,
    lock_nodes: BTreeSet<NodeId>,
}

impl Ops {
    fn finish(mut self, builder: Builder) -> Plan {
        let snapshot = builder.snapshot;
        // A layer can be unlocked or locked only on an open artboard.
        for id in self.open_nodes.iter().chain(&self.lock_nodes) {
            if let Some(node) = snapshot.node(id) {
                self.open_artboards.insert(node.artboard_id.clone());
            }
        }
        // Tokens go last, once no layer the undo deletes still uses them.
        let (tokens, mut late): (Vec<Op>, Vec<Op>) = std::mem::take(&mut self.late)
            .into_iter()
            .partition(|op| matches!(op, Op::DeleteVariable(_)));
        late.extend(tokens);
        self.late = late;
        let mut ops = Vec::new();
        let mut relock_artboards = self.lock_artboards.clone();
        let mut relock_nodes = self.lock_nodes.clone();
        let deleted_later: BTreeSet<Entity> = self
            .late
            .iter()
            .flat_map(|op| match op {
                Op::DeleteNodes(delete) => delete
                    .node_ids
                    .iter()
                    .map(|id| Entity::Node(id.clone()))
                    .collect::<Vec<_>>(),
                Op::DeleteArtboard(delete) => vec![Entity::Artboard(delete.artboard_id.clone())],
                Op::DeletePage(delete) => vec![Entity::Page(delete.page_id.clone())],
                _ => Vec::new(),
            })
            .collect();

        for id in &self.open_artboards {
            if snapshot
                .artboards
                .get(id)
                .is_some_and(|artboard| artboard.locked)
            {
                ops.push(Op::UpdateArtboard(UpdateArtboard {
                    locked: Some(false),
                    ..update_artboard(id)
                }));
                let stays = !self.keep_open_artboards.contains(id)
                    && !builder.created(&Entity::Artboard(id.clone()))
                    && !deleted_later.contains(&Entity::Artboard(id.clone()));
                if stays {
                    relock_artboards.insert(id.clone());
                }
            }
        }
        for id in &self.open_nodes {
            if snapshot.node(id).is_some_and(|node| node.locked) {
                ops.push(Op::PatchNode(PatchNode {
                    locked: Some(false),
                    ..patch_node(id)
                }));
                let stays = !self.keep_open_nodes.contains(id)
                    && !builder.created(&Entity::Node(id.clone()))
                    && !deleted_later.contains(&Entity::Node(id.clone()));
                if stays {
                    relock_nodes.insert(id.clone());
                }
            }
        }
        ops.extend(self.main);
        ops.extend(self.after_insert);
        ops.extend(self.late);
        for id in relock_nodes {
            ops.push(Op::PatchNode(PatchNode {
                locked: Some(true),
                ..patch_node(&id)
            }));
        }
        for id in relock_artboards {
            ops.push(Op::UpdateArtboard(UpdateArtboard {
                locked: Some(true),
                ..update_artboard(&id)
            }));
        }

        let expect = expectations(snapshot, &ops);
        Plan { ops, expect }
    }
}

/// An artboard update that changes nothing yet.
fn update_artboard(id: &ArtboardId) -> UpdateArtboard {
    UpdateArtboard {
        artboard_id: id.clone(),
        name: None,
        x: None,
        y: None,
        width: None,
        height: None,
        modes: None,
        locked: None,
        flow: None,
        remove_flow: false,
    }
}

/// A layer patch that changes nothing yet.
fn patch_node(id: &NodeId) -> PatchNode {
    PatchNode {
        node_id: id.clone(),
        name: None,
        visible: None,
        locked: None,
        set: BTreeMap::new(),
        unset: Vec::new(),
        interactions: None,
    }
}

/// The revisions the undo write is made against: every artboard undo read
/// that still exists, and the document and library where the write
/// changes them.
fn expectations(snapshot: &Snapshot, ops: &[Op]) -> Expectations {
    let needs = |scope: OpScope| ops.iter().any(|op| op.scope() == scope);
    Expectations {
        generation: snapshot.project.generation,
        artboards: snapshot
            .nodes
            .keys()
            .filter_map(|id| snapshot.artboards.get(id))
            .map(|artboard| (artboard.id.clone(), artboard.revision))
            .collect(),
        document: needs(OpScope::Document).then_some(snapshot.project.document_revision),
        library: needs(OpScope::Library).then_some(snapshot.project.library_revision),
    }
}

// ---- Explaining a block ----

/// Turns a block into the error undo returns, naming whoever made the
/// change that stopped it.
pub fn explain<S: Source + ?Sized>(source: &S, step: &Step, blocked: &Blocked) -> ProtocolError {
    let title = step.title();
    let who = |by: &Option<ActorId>| -> String {
        match by {
            Some(id) if *id == step.actor.id => "You".to_owned(),
            Some(id) => source
                .actor(id)
                .map(|actor| actor.display_name)
                .unwrap_or_else(|| "Someone else".to_owned()),
            None => "Someone else".to_owned(),
        }
    };
    let lead = format!("Can't undo “{title}”: ");
    match blocked {
        Blocked::ChangedLater {
            entity,
            name,
            field,
            by,
        } => {
            let who = who(by);
            let what = describe_field(field);
            let thing = named(entity, name);
            let mut error = ProtocolError::new(
                ErrorCode::Conflict,
                format!(
                    "{lead}{who} changed {what} on {thing} after it, so undo stops here and keeps \
                     their change."
                ),
            )
            .with_path(field_path(entity, field));
            error = if who == "You" || who == "Someone else" {
                error.with_next_action(format!(
                    "Change {what} on {thing} by hand if you still want to."
                ))
            } else {
                error.with_next_action(format!(
                    "Change {what} on {thing} by hand if you still want to, or ask {who} first."
                ))
            };
            error
        }
        Blocked::DeletedLater { entity, name } => ProtocolError::new(
            ErrorCode::Conflict,
            format!(
                "{lead}{} was deleted after it, so undo stops here.",
                named(entity, name)
            ),
        )
        .with_path(entity_path(entity))
        .with_next_action("Bring it back first, or restore a checkpoint."),
        Blocked::Restored { entity, name } => ProtocolError::new(
            ErrorCode::Conflict,
            format!(
                "{lead}{} was brought back and changed after it, so undo stops here.",
                named(entity, name)
            ),
        )
        .with_path(entity_path(entity))
        .with_next_action("Change it by hand if you still want it the old way."),
        Blocked::ParentGone { entity, name } => ProtocolError::new(
            ErrorCode::Conflict,
            format!(
                "{lead}what held {} was deleted after it, so there's nowhere to put it back.",
                named(entity, name)
            ),
        )
        .with_path(entity_path(entity))
        .with_next_action("Bring back what held it first, or restore a checkpoint."),
        Blocked::AddedInside {
            entity,
            name,
            child,
            by,
        } => {
            let who = who(by);
            ProtocolError::new(
                ErrorCode::Conflict,
                format!(
                    "{lead}{who} put the {child} inside {} after it, so undo stops here instead \
                     of deleting their work.",
                    named(entity, name)
                ),
            )
            .with_path(entity_path(entity))
            .with_next_action(format!(
                "Move the {child} out first if you still want to undo."
            ))
        }
        Blocked::Unsupported { entity, name, what } => ProtocolError::new(
            ErrorCode::Conflict,
            format!(
                "{lead}it changed {what} on {}, which undo can't put back yet.",
                named(entity, name)
            ),
        )
        .with_path(entity_path(entity))
        .with_next_action("Restore a checkpoint to go back."),
        Blocked::Generation => ProtocolError::new(
            ErrorCode::Conflict,
            format!("{lead}a checkpoint was restored after it, so undo starts fresh from here."),
        )
        .with_path("generation")
        .with_next_action("Restore another checkpoint to go further back."),
        Blocked::Refused(reason) => {
            ProtocolError::new(ErrorCode::Conflict, format!("{lead}{reason}"))
                .with_next_action("Undo again to go further back.")
        }
    }
}

fn named(entity: &Entity, name: &str) -> String {
    if name.is_empty() {
        format!("the {}", entity.kind_word())
    } else {
        format!("the {} {name}", entity.kind_word())
    }
}

fn entity_path(entity: &Entity) -> String {
    match entity {
        Entity::Project => "project".to_owned(),
        Entity::Page(id) => format!("pages.{id}"),
        Entity::Artboard(id) => format!("artboards.{id}"),
        Entity::Node(id) => format!("nodes.{id}"),
        Entity::Variable(id) => format!("variables.{id}"),
    }
}

fn field_path(entity: &Entity, field: &str) -> String {
    format!("{}.{field}", entity_path(entity))
}
