//! Node operations.

use crate::errors::{Result, at, invalid_op, join};
use crate::prototype::{check_interactions, normalized, resolve_tsx};
use crate::read::{DocumentRead, sorted_children};
use crate::staged::{Siblings, Staged, bounds, new_keys};
use crate::tokens::{literal_prop, resolve_variable};
use crate::tsx::TsxDraft;
use crate::validate::{
    check_can_hold_children, check_instance, check_node, check_prop, check_prop_key, check_slot,
    resolve_slot, scalar_fits,
};
use delight_protocol::{
    Artboard, ArtboardId, DEFAULT_SLOT, DeleteNodes, DuplicateNodes, EntityKind, ErrorCode,
    InsertNodes, InsertTsx, InstanceData, Interaction, MoveNodes, NewNode, Node, NodeId, NodeKind,
    Parent, PatchNode, Position, PropKey, PropValue, ReplaceTsx, SetInstance, UnbindProps,
    UnwrapNode, WrapNodes, remap_interactions,
};
use std::collections::{BTreeMap, BTreeSet};

/// A node to create, with its children.
pub(crate) struct Draft {
    pub id: NodeId,
    pub kind: NodeKind,
    pub name: String,
    pub props: BTreeMap<PropKey, PropValue>,
    pub instance: Option<InstanceData>,
    pub slot: Option<String>,
    pub children: Vec<Draft>,
    /// Normalized, with screens written by name already resolved.
    pub interactions: Vec<Interaction>,
    /// Where errors about this draft point.
    pub path: String,
}

/// A layer whose new interactions are checked once the whole op is placed,
/// so an interaction may name a layer written later in the same markup.
struct PendingCheck {
    id: NodeId,
    before: Vec<Interaction>,
    path: String,
}

fn siblings_of(nodes: &[Node]) -> Siblings {
    nodes
        .iter()
        .map(|node| (node.id.to_string(), node.order.clone()))
        .collect()
}

impl Staged<'_> {
    /// Checks a parent for new or moved nodes and returns its artboard and
    /// node.
    pub(crate) fn check_parent(
        &self,
        parent: &Parent,
        path: &str,
    ) -> Result<(Artboard, Option<Node>)> {
        let artboard = self.open_artboard(&parent.artboard_id, &join(path, "artboardId"))?;
        let Some(node_id) = &parent.node_id else {
            return Ok((artboard, None));
        };
        let node_path = join(path, "nodeId");
        let node = self.node_or_err(node_id, &node_path)?;
        if node.artboard_id != artboard.id {
            return Err(invalid_op(
                node_path,
                format!("The layer {} is not on {}.", node.name, artboard.name),
            ));
        }
        if node.locked {
            return Err(crate::errors::locked(
                node_path,
                format!("The layer {} is locked.", node.name),
            ));
        }
        check_can_hold_children(&node, &node_path)?;
        Ok((artboard, Some(node)))
    }

    /// New drafts from a flat list of new nodes, nested by `parentId`.
    fn drafts_from_new_nodes(&self, nodes: &[NewNode], path: &str) -> Result<Vec<Draft>> {
        if nodes.is_empty() {
            return Err(invalid_op(path, "Add at least one layer."));
        }
        let mut ids: Vec<NodeId> = Vec::with_capacity(nodes.len());
        let mut index_of: BTreeMap<NodeId, usize> = BTreeMap::new();
        let mut parent_index: Vec<Option<usize>> = Vec::with_capacity(nodes.len());
        for (index, node) in nodes.iter().enumerate() {
            let node_path = format!("{path}[{index}]");
            let id = node.id.clone().unwrap_or_else(NodeId::generate);
            self.check_new_node_id(&id, &join(&node_path, "id"))?;
            if index_of.contains_key(&id) {
                return Err(invalid_op(
                    join(&node_path, "id"),
                    format!("The layer ID {id} appears twice in this op."),
                ));
            }
            let parent = match &node.parent_id {
                None => None,
                Some(parent_id) => match index_of.get(parent_id) {
                    Some(parent) => Some(*parent),
                    None => {
                        return Err(invalid_op(
                            join(&node_path, "parentId"),
                            format!(
                                "{parent_id} is not a new layer listed earlier in this op; \
                                 use the op's `parent` to place layers under existing ones."
                            ),
                        ));
                    }
                },
            };
            index_of.insert(id.clone(), index);
            ids.push(id);
            parent_index.push(parent);
        }
        let mut children: Vec<Vec<usize>> = vec![Vec::new(); nodes.len()];
        let mut roots = Vec::new();
        for (index, parent) in parent_index.iter().enumerate() {
            match parent {
                Some(parent) => children[*parent].push(index),
                None => roots.push(index),
            }
        }
        fn build(
            index: usize,
            nodes: &[NewNode],
            ids: &[NodeId],
            children: &[Vec<usize>],
            path: &str,
        ) -> Draft {
            let node = &nodes[index];
            Draft {
                id: ids[index].clone(),
                kind: node.kind,
                name: node.name.clone(),
                props: node.props.clone(),
                instance: node.instance.clone(),
                slot: node.slot.clone(),
                children: children[index]
                    .iter()
                    .map(|child| build(*child, nodes, ids, children, path))
                    .collect(),
                interactions: normalized(&node.interactions),
                path: format!("{path}[{index}]"),
            }
        }
        Ok(roots
            .into_iter()
            .map(|root| build(root, nodes, &ids, &children, path))
            .collect())
    }

    /// New drafts from compiled TSX. Every `data-id` must be unused. Screens
    /// written by name resolve against `artboard_id`'s page first.
    fn drafts_from_tsx(
        &self,
        drafts: Vec<TsxDraft>,
        path: &str,
        seen: &mut BTreeSet<NodeId>,
        artboard_id: &ArtboardId,
    ) -> Result<Vec<Draft>> {
        drafts
            .into_iter()
            .map(|draft| {
                let id = match draft.id {
                    Some(id) => {
                        self.check_new_node_id(&id, path)?;
                        if !seen.insert(id.clone()) {
                            return Err(invalid_op(
                                path,
                                format!("The layer ID {id} appears twice in the markup."),
                            ));
                        }
                        id
                    }
                    None => NodeId::generate(),
                };
                Ok(Draft {
                    id,
                    kind: draft.kind,
                    name: draft.name,
                    props: draft.props,
                    instance: draft.instance,
                    slot: draft.slot,
                    interactions: resolve_tsx(self, draft.interactions, artboard_id)?,
                    children: self.drafts_from_tsx(draft.children, path, seen, artboard_id)?,
                    path: path.to_owned(),
                })
            })
            .collect()
    }

    /// Inserts drafts under a parent at a position.
    fn insert_drafts(
        &mut self,
        parent: &Parent,
        position: &Position,
        drafts: Vec<Draft>,
    ) -> Result<()> {
        let (artboard, parent_node) = self.check_parent(parent, "parent")?;
        let siblings = sorted_children(self, &artboard.id, parent.node_id.as_ref());
        let (before, after) = bounds(&siblings_of(&siblings), position, "position")?;
        let keys = new_keys(before.as_deref(), after.as_deref(), drafts.len())?;
        let mut pending = Vec::new();
        for (draft, key) in drafts.into_iter().zip(keys) {
            self.place_draft(draft, &artboard.id, parent_node.as_ref(), key, &mut pending)?;
        }
        self.check_pending(pending)
    }

    /// Checks the interactions of layers an op placed, now that every layer
    /// of the op exists.
    fn check_pending(&self, pending: Vec<PendingCheck>) -> Result<()> {
        for check in pending {
            if let Some(node) = self.node(&check.id) {
                check_interactions(self, &node, &check.before, &check.path)?;
            }
        }
        Ok(())
    }

    fn place_draft(
        &mut self,
        draft: Draft,
        artboard_id: &ArtboardId,
        parent: Option<&Node>,
        order: String,
        pending: &mut Vec<PendingCheck>,
    ) -> Result<()> {
        // Inside an instance a layer fills the default slot unless it names
        // one; `check_node` rejects a slot the parent does not declare.
        let slot = match (draft.slot, parent) {
            (None, Some(parent)) if parent.kind == NodeKind::Instance => {
                Some(DEFAULT_SLOT.to_owned())
            }
            (slot, _) => slot,
        };
        let node = Node {
            id: draft.id,
            artboard_id: artboard_id.clone(),
            parent_id: parent.map(|parent| parent.id.clone()),
            order,
            kind: draft.kind,
            name: draft.name,
            visible: true,
            locked: false,
            props: draft.props,
            instance: draft.instance,
            slot,
            last_edited_by: None,
            last_edited_revision: 0,
            interactions: draft.interactions,
        };
        check_node(self, &node, parent, &draft.path)?;
        if !draft.children.is_empty() {
            check_can_hold_children(&node, &draft.path)?;
        }
        if !node.interactions.is_empty() {
            pending.push(PendingCheck {
                id: node.id.clone(),
                before: Vec::new(),
                path: join(&draft.path, "interactions"),
            });
        }
        self.record_created(EntityKind::Node, node.id.to_string());
        self.set_node(node.clone())?;
        let keys = new_keys(None, None, draft.children.len())?;
        for (child, key) in draft.children.into_iter().zip(keys) {
            self.place_draft(child, artboard_id, Some(&node), key, pending)?;
        }
        Ok(())
    }

    pub(crate) fn insert_nodes(&mut self, op: &InsertNodes) -> Result<()> {
        let drafts = self.drafts_from_new_nodes(&op.nodes, "nodes")?;
        self.insert_drafts(&op.parent, &op.position, drafts)
    }

    pub(crate) fn insert_tsx(&mut self, op: &InsertTsx) -> Result<()> {
        let compiled = self.tsx.compile(&op.tsx, self).map_err(tsx_error)?;
        if compiled.is_empty() {
            return Err(at(
                ErrorCode::InvalidTsx,
                "tsx",
                "The markup has no elements.",
            ));
        }
        let drafts = self.drafts_from_tsx(
            compiled,
            "tsx",
            &mut BTreeSet::new(),
            &op.parent.artboard_id,
        )?;
        self.insert_drafts(&op.parent, &op.position, drafts)
    }

    pub(crate) fn patch_node(&mut self, op: &PatchNode) -> Result<()> {
        let mut node = self.node_or_err(&op.node_id, "nodeId")?;
        self.open_artboard(&node.artboard_id, "nodeId")?;
        let only_lock = op.name.is_none()
            && op.visible.is_none()
            && op.set.is_empty()
            && op.unset.is_empty()
            && op.interactions.is_none();
        if node.locked && !only_lock {
            return Err(crate::errors::locked(
                "nodeId",
                format!("The layer {} is locked.", node.name),
            ));
        }
        for (index, key) in op.unset.iter().enumerate() {
            let path = format!("unset[{index}]");
            check_prop_key(key, &path)?;
            if op.set.contains_key(key) {
                return Err(invalid_op(
                    path,
                    format!("`{}` is both set and unset.", key.as_str()),
                ));
            }
        }
        for (key, value) in &op.set {
            check_prop(self, key, value, &format!("set.{}", key.as_str()))?;
        }
        if let Some(name) = &op.name {
            node.name = name.clone();
        }
        if let Some(visible) = op.visible {
            node.visible = visible;
        }
        if let Some(locked) = op.locked {
            node.locked = locked;
        }
        for (key, value) in &op.set {
            node.props.insert(key.clone(), value.clone());
        }
        for key in &op.unset {
            node.props.remove(key);
        }
        let before = node.interactions.clone();
        if let Some(interactions) = &op.interactions {
            node.interactions = normalized(interactions);
        }
        let parent = node.parent_id.as_ref().and_then(|id| self.node(id));
        check_node(self, &node, parent.as_ref(), "")?;
        if op.interactions.is_some() {
            check_interactions(self, &node, &before, "interactions")?;
        }
        self.set_node(node)
    }

    pub(crate) fn move_nodes(&mut self, op: &MoveNodes) -> Result<()> {
        if op.node_ids.is_empty() {
            return Err(invalid_op("nodeIds", "Name at least one layer to move."));
        }
        let (artboard, new_parent) = self.check_parent(&op.parent, "parent")?;
        let mut moving: Vec<Node> = Vec::with_capacity(op.node_ids.len());
        let mut ids = BTreeSet::new();
        for (index, id) in op.node_ids.iter().enumerate() {
            let path = format!("nodeIds[{index}]");
            let node = self.open_node(id, &path)?;
            if !ids.insert(id.clone()) {
                return Err(invalid_op(path, format!("{id} is listed twice.")));
            }
            if let Some(parent) = &new_parent
                && self.is_within(&parent.id, id)
            {
                return Err(invalid_op(
                    "parent.nodeId",
                    format!("{} cannot move inside itself.", node.name),
                ));
            }
            moving.push(node);
        }
        let siblings: Vec<Node> = sorted_children(self, &artboard.id, op.parent.node_id.as_ref())
            .into_iter()
            .filter(|node| !ids.contains(&node.id))
            .collect();
        let (before, after) = bounds(&siblings_of(&siblings), &op.position, "position")?;
        let keys = new_keys(before.as_deref(), after.as_deref(), moving.len())?;
        for (mut node, key) in moving.into_iter().zip(keys) {
            let crosses = node.artboard_id != artboard.id;
            let descendants = if crosses {
                self.subtree(&node).into_iter().skip(1).collect()
            } else {
                Vec::new()
            };
            node.parent_id = op.parent.node_id.clone();
            node.order = key;
            node.artboard_id = artboard.id.clone();
            node.slot = resolve_slot(self, new_parent.as_ref(), node.slot.as_deref());
            check_slot(self, new_parent.as_ref(), &node, "")?;
            self.set_node(node)?;
            for mut descendant in descendants {
                descendant.artboard_id = artboard.id.clone();
                self.set_node(descendant)?;
            }
        }
        Ok(())
    }

    pub(crate) fn wrap_nodes(&mut self, op: &WrapNodes) -> Result<()> {
        if op.node_ids.is_empty() {
            return Err(invalid_op("nodeIds", "Name at least one layer to wrap."));
        }
        let mut nodes: Vec<Node> = Vec::with_capacity(op.node_ids.len());
        let mut ids = BTreeSet::new();
        for (index, id) in op.node_ids.iter().enumerate() {
            let path = format!("nodeIds[{index}]");
            let node = self.open_node(id, &path)?;
            if !ids.insert(id.clone()) {
                return Err(invalid_op(path, format!("{id} is listed twice.")));
            }
            if let Some(first) = nodes.first()
                && (first.artboard_id != node.artboard_id || first.parent_id != node.parent_id)
            {
                return Err(invalid_op(
                    path,
                    "Only layers that share a parent can be wrapped together.",
                ));
            }
            nodes.push(node);
        }
        if !matches!(
            op.wrapper.kind,
            NodeKind::Frame | NodeKind::Group | NodeKind::Instance
        ) {
            return Err(invalid_op(
                "wrapper.kind",
                "A wrapper must be a frame, a group or an instance.",
            ));
        }
        nodes.sort_by(|a, b| a.order.cmp(&b.order).then_with(|| a.id.cmp(&b.id)));
        let first = nodes[0].clone();
        let id = op.wrapper.id.clone().unwrap_or_else(NodeId::generate);
        self.check_new_node_id(&id, "wrapper.id")?;
        let parent = first.parent_id.as_ref().and_then(|id| self.node(id));
        let slot_hint = op.wrapper.slot.as_deref().or(first.slot.as_deref());
        let wrapper = Node {
            id,
            artboard_id: first.artboard_id.clone(),
            parent_id: first.parent_id.clone(),
            order: first.order.clone(),
            kind: op.wrapper.kind,
            name: op.wrapper.name.clone(),
            visible: true,
            locked: false,
            props: op.wrapper.props.clone(),
            instance: op.wrapper.instance.clone(),
            slot: resolve_slot(self, parent.as_ref(), slot_hint),
            last_edited_by: None,
            last_edited_revision: 0,
            interactions: normalized(&op.wrapper.interactions),
        };
        check_node(self, &wrapper, parent.as_ref(), "wrapper")?;
        check_interactions(self, &wrapper, &[], "wrapper.interactions")?;
        self.record_created(EntityKind::Node, wrapper.id.to_string());
        let keys = new_keys(None, None, nodes.len())?;
        // Move the wrapped layers first so the wrapper can take the first
        // one's place without two siblings sharing an order key.
        let mut moved = Vec::with_capacity(nodes.len());
        for (mut node, key) in nodes.into_iter().zip(keys) {
            node.parent_id = Some(wrapper.id.clone());
            node.order = key;
            node.slot = resolve_slot(self, Some(&wrapper), node.slot.as_deref());
            check_slot(self, Some(&wrapper), &node, "")?;
            moved.push(node);
        }
        self.set_node(wrapper)?;
        for node in moved {
            self.set_node(node)?;
        }
        Ok(())
    }

    pub(crate) fn unwrap_node(&mut self, op: &UnwrapNode) -> Result<()> {
        let node = self.open_node(&op.node_id, "nodeId")?;
        if !matches!(node.kind, NodeKind::Frame | NodeKind::Group) {
            return Err(invalid_op(
                "nodeId",
                format!(
                    "Only frames and groups can be unwrapped, and {} is not one.",
                    node.name
                ),
            ));
        }
        let parent = node.parent_id.as_ref().and_then(|id| self.node(id));
        let siblings = sorted_children(self, &node.artboard_id, node.parent_id.as_ref());
        let index = siblings
            .iter()
            .position(|sibling| sibling.id == node.id)
            .unwrap_or(siblings.len());
        let before = index
            .checked_sub(1)
            .and_then(|i| siblings.get(i))
            .map(|sibling| sibling.order.clone());
        let after = siblings.get(index + 1).map(|sibling| sibling.order.clone());
        let children = sorted_children(self, &node.artboard_id, Some(&node.id));
        let keys = new_keys(before.as_deref(), after.as_deref(), children.len())?;
        self.remove_node(&node.id)?;
        for (mut child, key) in children.into_iter().zip(keys) {
            child.parent_id = node.parent_id.clone();
            child.order = key;
            child.slot = resolve_slot(self, parent.as_ref(), child.slot.as_deref());
            check_slot(self, parent.as_ref(), &child, "")?;
            self.set_node(child)?;
        }
        Ok(())
    }

    pub(crate) fn delete_nodes(&mut self, op: &DeleteNodes) -> Result<()> {
        if op.node_ids.is_empty() {
            return Err(invalid_op("nodeIds", "Name at least one layer to delete."));
        }
        let mut removed = BTreeSet::new();
        for (index, id) in op.node_ids.iter().enumerate() {
            if removed.contains(id) {
                continue;
            }
            let node = self.open_node(id, &format!("nodeIds[{index}]"))?;
            for doomed in self.subtree(&node) {
                if doomed.locked {
                    return Err(crate::errors::locked(
                        format!("nodeIds[{index}]"),
                        format!("{} holds the locked layer {}.", node.name, doomed.name),
                    ));
                }
                self.remove_node(&doomed.id)?;
                removed.insert(doomed.id);
            }
        }
        Ok(())
    }

    pub(crate) fn duplicate_nodes(&mut self, op: &DuplicateNodes) -> Result<()> {
        if op.node_ids.is_empty() {
            return Err(invalid_op(
                "nodeIds",
                "Name at least one layer to duplicate.",
            ));
        }
        for (index, id) in op.node_ids.iter().enumerate() {
            let path = format!("nodeIds[{index}]");
            let original = self.node_or_err(id, &path)?;
            let (artboard_id, parent, before, after) = match &op.parent {
                Some(target) => {
                    let (artboard, parent) = self.check_parent(target, "parent")?;
                    let siblings = sorted_children(self, &artboard.id, target.node_id.as_ref());
                    let before = siblings.last().map(|sibling| sibling.order.clone());
                    (artboard.id, parent, before, None)
                }
                None => {
                    self.open_artboard(&original.artboard_id, &path)?;
                    let parent = original.parent_id.as_ref().and_then(|id| self.node(id));
                    let siblings =
                        sorted_children(self, &original.artboard_id, original.parent_id.as_ref());
                    let after = siblings
                        .iter()
                        .find(|sibling| sibling.order > original.order)
                        .map(|sibling| sibling.order.clone());
                    (
                        original.artboard_id.clone(),
                        parent,
                        Some(original.order.clone()),
                        after,
                    )
                }
            };
            let key = new_keys(before.as_deref(), after.as_deref(), 1)?.remove(0);
            let subtree = self.subtree(&original);
            let mut new_ids: BTreeMap<NodeId, NodeId> = BTreeMap::new();
            for node in &subtree {
                new_ids.insert(node.id.clone(), NodeId::generate());
            }
            for (position, node) in subtree.into_iter().enumerate() {
                let mut copy = node.clone();
                copy.id = new_ids[&node.id].clone();
                copy.artboard_id = artboard_id.clone();
                copy.locked = false;
                // Interactions on a layer inside the copy work on the copy.
                remap_interactions(&mut copy.interactions, &new_ids);
                if position == 0 {
                    copy.parent_id = parent.as_ref().map(|parent| parent.id.clone());
                    copy.order = key.clone();
                    copy.slot = resolve_slot(self, parent.as_ref(), node.slot.as_deref());
                    if let Some(offset) = &op.offset {
                        shift(&mut copy, "x", offset.x);
                        shift(&mut copy, "y", offset.y);
                    }
                    check_slot(self, parent.as_ref(), &copy, &path)?;
                } else {
                    copy.parent_id = node.parent_id.as_ref().map(|parent| {
                        new_ids
                            .get(parent)
                            .cloned()
                            .unwrap_or_else(|| parent.clone())
                    });
                }
                self.record_created(EntityKind::Node, copy.id.to_string());
                self.set_node(copy)?;
            }
        }
        Ok(())
    }

    pub(crate) fn set_instance(&mut self, op: &SetInstance) -> Result<()> {
        let mut node = self.open_node(&op.node_id, "nodeId")?;
        let Some(mut instance) = node.instance.clone() else {
            return Err(invalid_op(
                "nodeId",
                format!("{} is not an instance of a component.", node.name),
            ));
        };
        if let Some(component_id) = &op.component_id
            && component_id != &instance.component_id
        {
            let definition = self.component_or_err(component_id, "componentId")?;
            instance.component_id = component_id.clone();
            instance.variants.retain(|axis, option| {
                definition.variants.iter().any(|known| {
                    &known.name == axis && known.options.iter().any(|o| o.name == *option)
                })
            });
            instance.props.retain(|name, value| {
                definition
                    .properties
                    .iter()
                    .any(|property| &property.name == name && scalar_fits(property, value))
            });
        }
        for (axis, option) in &op.variants {
            instance.variants.insert(axis.clone(), option.clone());
        }
        for (name, value) in &op.props {
            instance.props.insert(name.clone(), value.clone());
        }
        if op.reset_all {
            node.props.clear();
        }
        for (index, key) in op.reset.iter().enumerate() {
            check_prop_key(key, &format!("reset[{index}]"))?;
            node.props.remove(key);
        }
        check_instance(self, &instance, "")?;
        node.instance = Some(instance);
        // A swap can leave overrides the new definition does not allow.
        if let Some(definition) = node
            .instance
            .as_ref()
            .and_then(|instance| self.component(&instance.component_id))
        {
            node.props
                .retain(|key, _| crate::validate::check_override(&definition, key, "").is_ok());
        }
        let parent = node.parent_id.as_ref().and_then(|id| self.node(id));
        check_node(self, &node, parent.as_ref(), "")?;
        self.set_node(node)
    }

    pub(crate) fn unbind_props(&mut self, op: &UnbindProps) -> Result<()> {
        let mut node = self.open_node(&op.node_id, "nodeId")?;
        let artboard = self.artboard_or_err(&node.artboard_id, "nodeId")?;
        if op.keys.is_empty() {
            return Err(invalid_op("keys", "Name at least one property to unbind."));
        }
        for (index, key) in op.keys.iter().enumerate() {
            let path = format!("keys[{index}]");
            let Some(PropValue::Token(token)) = node.props.get(key).cloned() else {
                return Err(invalid_op(
                    path,
                    format!(
                        "`{}` is not bound to a variable on {}.",
                        key.as_str(),
                        node.name
                    ),
                ));
            };
            let value = resolve_variable(self, &token.variable_id, &artboard.modes)
                .map_err(|error| relocate(error, &path))?;
            let Some(literal) = literal_prop(value) else {
                return Err(invalid_op(
                    path,
                    format!(
                        "`{}` is bound to a typography style, which has no single value to keep.",
                        key.as_str()
                    ),
                ));
            };
            check_prop(self, key, &literal, &path)?;
            node.props.insert(key.clone(), literal);
        }
        self.set_node(node)
    }

    pub(crate) fn replace_tsx(&mut self, op: &ReplaceTsx) -> Result<()> {
        let root = self.open_node(&op.node_id, "nodeId")?;
        let mut compiled = self.tsx.compile(&op.tsx, self).map_err(tsx_error)?;
        if compiled.len() != 1 {
            return Err(at(
                ErrorCode::InvalidTsx,
                "tsx",
                "replaceTsx takes markup with exactly one root element.",
            ));
        }
        let draft = compiled.remove(0);
        if let Some(id) = &draft.id
            && id != &root.id
        {
            return Err(invalid_op(
                "tsx",
                format!(
                    "The root element names {id}, but this op replaces {}.",
                    root.id
                ),
            ));
        }
        let existing: BTreeMap<NodeId, Node> = self
            .subtree(&root)
            .into_iter()
            .map(|node| (node.id.clone(), node))
            .collect();
        let parent = root.parent_id.as_ref().and_then(|id| self.node(id));
        let mut kept = BTreeSet::new();
        let mut pending = Vec::new();
        self.replace_draft(
            draft,
            root.id.clone(),
            parent.as_ref(),
            root.order.clone(),
            &existing,
            &mut kept,
            &mut pending,
        )?;
        for id in existing.keys() {
            if !kept.contains(id) {
                self.remove_node(id)?;
            }
        }
        self.check_pending(pending)
    }

    #[allow(clippy::too_many_arguments)]
    fn replace_draft(
        &mut self,
        draft: TsxDraft,
        id: NodeId,
        parent: Option<&Node>,
        order: String,
        existing: &BTreeMap<NodeId, Node>,
        kept: &mut BTreeSet<NodeId>,
        pending: &mut Vec<PendingCheck>,
    ) -> Result<()> {
        let base = existing.get(&id);
        kept.insert(id.clone());
        let artboard_id = existing
            .values()
            .next()
            .map(|node| node.artboard_id.clone())
            .or_else(|| parent.map(|parent| parent.artboard_id.clone()))
            .ok_or_else(|| crate::errors::internal("The replaced layer has no artboard."))?;
        let slot = match &draft.slot {
            Some(slot) => Some(slot.clone()),
            None => resolve_slot(self, parent, base.and_then(|base| base.slot.as_deref())),
        };
        let before: Vec<Interaction> = base
            .map(|base| base.interactions.clone())
            .unwrap_or_default();
        // Text written straight inside an element has no tag to carry
        // `<Interaction>`s, so markup leaves its stored ones as they are.
        let bare_text =
            draft.kind == NodeKind::Text && !draft.props.contains_key(&PropKey::new("tag"));
        let interactions = if bare_text && draft.interactions.is_empty() {
            before.clone()
        } else {
            resolve_tsx(self, draft.interactions, &artboard_id)?
        };
        let node = Node {
            id: id.clone(),
            artboard_id: artboard_id.clone(),
            parent_id: parent.map(|parent| parent.id.clone()),
            order,
            kind: draft.kind,
            name: draft.name,
            visible: base.is_none_or(|base| base.visible),
            locked: base.is_some_and(|base| base.locked),
            props: draft.props,
            instance: draft.instance,
            slot,
            last_edited_by: base.and_then(|base| base.last_edited_by.clone()),
            last_edited_revision: base.map_or(0, |base| base.last_edited_revision),
            interactions,
        };
        check_node(self, &node, parent, "tsx")?;
        if node.interactions != before {
            pending.push(PendingCheck {
                id: id.clone(),
                before,
                path: "tsx.interactions".to_owned(),
            });
        }
        if !draft.children.is_empty() {
            check_can_hold_children(&node, "tsx")?;
        }
        if base.is_none() {
            self.record_created(EntityKind::Node, id.to_string());
        }
        self.set_node(node.clone())?;

        let mut child_ids = Vec::with_capacity(draft.children.len());
        for child in &draft.children {
            let child_id = match &child.id {
                Some(child_id) => {
                    if kept.contains(child_id) || child_ids.contains(child_id) {
                        return Err(invalid_op(
                            "tsx",
                            format!("The layer ID {child_id} appears twice in the markup."),
                        ));
                    }
                    if !existing.contains_key(child_id) {
                        if self.node(child_id).is_some() {
                            return Err(invalid_op(
                                "tsx",
                                format!(
                                    "{child_id} belongs to a layer outside the one being replaced."
                                ),
                            ));
                        }
                        self.check_new_node_id(child_id, "tsx")?;
                    }
                    child_id.clone()
                }
                None => NodeId::generate(),
            };
            child_ids.push(child_id);
        }
        let current: Vec<NodeId> = match base {
            Some(_) => sorted_children(self, &artboard_id, Some(&id))
                .into_iter()
                .map(|child| child.id)
                .collect(),
            None => Vec::new(),
        };
        let orders: Vec<String> = if current == child_ids {
            child_ids
                .iter()
                .map(|child| {
                    existing
                        .get(child)
                        .map(|node| node.order.clone())
                        .unwrap_or_default()
                })
                .collect()
        } else {
            new_keys(None, None, child_ids.len())?
        };
        for ((child, child_id), child_order) in
            draft.children.into_iter().zip(child_ids).zip(orders)
        {
            self.replace_draft(
                child,
                child_id,
                Some(&node),
                child_order,
                existing,
                kept,
                pending,
            )?;
        }
        Ok(())
    }
}

/// Adds an offset to an absolute coordinate, when the node has one.
fn shift(node: &mut Node, key: &str, by: f64) {
    if let Some(PropValue::Number(number)) = node.props.get_mut(&PropKey::new(key)) {
        number.value += by;
    }
}

/// TSX errors keep their line and column and point at the op's `tsx`.
fn tsx_error(mut error: delight_protocol::ProtocolError) -> delight_protocol::ProtocolError {
    error.details.path = Some(match error.details.path.take() {
        Some(path) if !path.is_empty() => join("tsx", &path),
        _ => "tsx".to_owned(),
    });
    error
}

/// Points an error raised deeper down at a field of the op.
fn relocate(
    mut error: delight_protocol::ProtocolError,
    path: &str,
) -> delight_protocol::ProtocolError {
    error.details.path = Some(path.to_owned());
    error
}
