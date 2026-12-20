//! A write in progress: the project as the batch has changed it so far,
//! layered over an unchanged base.

use crate::engine::{Notice, WriteContext};
use crate::errors::{Result, at, internal, invalid_op, not_found};
use crate::order::keys_between;
use crate::read::{DocumentRead, Receipt, sorted_children};
use crate::tsx::Tsx;
use crate::validate::node_binds;
use delight_protocol::{
    Artboard, ArtboardId, Asset, AssetId, CollectionId, ComponentDefinition, ComponentId,
    CreatedEntity, EntityKind, ErrorCode, ExceptionId, Expectations, Node, NodeId, OperationId,
    Page, PageId, Policy, PolicyException, Position, Project, PropKey, PropValue, Variable,
    VariableCollection, VariableId,
};
use std::collections::{BTreeMap, BTreeSet};

/// A record the batch touched, in the order it was first touched.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub(crate) enum Key {
    Page(PageId),
    Artboard(ArtboardId),
    Node(NodeId),
    Collection(CollectionId),
    Variable(VariableId),
    Component(ComponentId),
    Asset(AssetId),
    Exception(ExceptionId),
}

pub(crate) struct Staged<'a> {
    pub base: &'a dyn DocumentRead,
    pub ctx: &'a WriteContext,
    pub expect: &'a Expectations,
    pub tsx: &'a dyn Tsx,
    pub project: Project,
    pub policy: Option<Policy>,
    pub pages: BTreeMap<PageId, Option<Page>>,
    pub artboards: BTreeMap<ArtboardId, Option<Artboard>>,
    pub nodes: BTreeMap<NodeId, Option<Node>>,
    pub collections: BTreeMap<CollectionId, Option<VariableCollection>>,
    pub variables: BTreeMap<VariableId, Option<Variable>>,
    pub components: BTreeMap<ComponentId, Option<ComponentDefinition>>,
    pub assets: BTreeMap<AssetId, Option<Asset>>,
    pub exceptions: BTreeMap<ExceptionId, Option<PolicyException>>,
    pub touched: Vec<Key>,
    touched_set: BTreeSet<Key>,
    pub created: Vec<CreatedEntity>,
    pub notices: Vec<Notice>,
}

impl<'a> Staged<'a> {
    pub fn new(
        base: &'a dyn DocumentRead,
        ctx: &'a WriteContext,
        expect: &'a Expectations,
        tsx: &'a dyn Tsx,
    ) -> Self {
        Self {
            base,
            ctx,
            expect,
            tsx,
            project: base.project(),
            policy: None,
            pages: BTreeMap::new(),
            artboards: BTreeMap::new(),
            nodes: BTreeMap::new(),
            collections: BTreeMap::new(),
            variables: BTreeMap::new(),
            components: BTreeMap::new(),
            assets: BTreeMap::new(),
            exceptions: BTreeMap::new(),
            touched: Vec::new(),
            touched_set: BTreeSet::new(),
            created: Vec::new(),
            notices: Vec::new(),
        }
    }

    fn touch(&mut self, key: Key) {
        if self.touched_set.insert(key.clone()) {
            self.touched.push(key);
        }
    }

    pub fn record_created(&mut self, kind: EntityKind, id: impl Into<String>) {
        self.created.push(CreatedEntity {
            kind,
            id: id.into(),
        });
    }

    // ---- Lookups that fail with a precise error ----

    pub fn node_or_err(&self, id: &NodeId, path: &str) -> Result<Node> {
        self.node(id)
            .ok_or_else(|| not_found(path, format!("The layer {id} does not exist.")))
    }

    pub fn artboard_or_err(&self, id: &ArtboardId, path: &str) -> Result<Artboard> {
        self.artboard(id)
            .ok_or_else(|| not_found(path, format!("The artboard {id} does not exist.")))
    }

    pub fn page_or_err(&self, id: &PageId, path: &str) -> Result<Page> {
        self.page(id)
            .ok_or_else(|| not_found(path, format!("The page {id} does not exist.")))
    }

    pub fn collection_or_err(&self, id: &CollectionId, path: &str) -> Result<VariableCollection> {
        self.collection(id)
            .ok_or_else(|| not_found(path, format!("The collection {id} does not exist.")))
    }

    pub fn variable_or_err(&self, id: &VariableId, path: &str) -> Result<Variable> {
        self.variable(id)
            .ok_or_else(|| not_found(path, format!("The variable {id} does not exist.")))
    }

    pub fn component_or_err(&self, id: &ComponentId, path: &str) -> Result<ComponentDefinition> {
        self.component(id).ok_or_else(|| {
            at(
                ErrorCode::UnknownComponent,
                path,
                format!("The component {id} is not in this project's library."),
            )
        })
    }

    /// An artboard that may be edited: it exists and is not locked.
    pub fn open_artboard(&self, id: &ArtboardId, path: &str) -> Result<Artboard> {
        let artboard = self.artboard_or_err(id, path)?;
        if artboard.locked {
            return Err(crate::errors::locked(
                path,
                format!("The artboard {} is locked.", artboard.name),
            ));
        }
        Ok(artboard)
    }

    /// A layer that may be edited: it exists, is not locked, and its
    /// artboard is not locked.
    pub fn open_node(&self, id: &NodeId, path: &str) -> Result<Node> {
        let node = self.node_or_err(id, path)?;
        if node.locked {
            return Err(crate::errors::locked(
                path,
                format!("The layer {} is locked.", node.name),
            ));
        }
        self.open_artboard(&node.artboard_id, path)?;
        Ok(node)
    }

    /// A node, page or artboard ID is free when nothing in the project uses
    /// it yet.
    pub fn check_new_node_id(&self, id: &NodeId, path: &str) -> Result<()> {
        if !id.is_valid() {
            return Err(invalid_op(path, format!("`{id}` is not a layer ID.")));
        }
        if self.node(id).is_some() {
            return Err(invalid_op(
                path,
                format!("The layer ID {id} is already used."),
            ));
        }
        Ok(())
    }

    /// The nodes of a subtree, the root first, each parent before its
    /// children, siblings in order.
    pub fn subtree(&self, root: &Node) -> Vec<Node> {
        let mut out = vec![root.clone()];
        let mut index = 0;
        while index < out.len() {
            let current = out[index].clone();
            out.extend(sorted_children(
                self,
                &current.artboard_id,
                Some(&current.id),
            ));
            index += 1;
        }
        out
    }

    /// Whether `ancestor` is `node` or one of its parents.
    pub fn is_within(&self, node: &NodeId, ancestor: &NodeId) -> bool {
        let mut current = Some(node.clone());
        let mut steps = 0;
        while let Some(id) = current {
            if &id == ancestor {
                return true;
            }
            steps += 1;
            if steps > 10_000 {
                return false;
            }
            current = self.node(&id).and_then(|node| node.parent_id);
        }
        false
    }

    /// The batch must name the revision of every existing artboard whose
    /// nodes it changes.
    pub fn require_artboard(&self, id: &ArtboardId) -> Result<()> {
        if self.expect.artboards.contains_key(id) || self.base.artboard(id).is_none() {
            return Ok(());
        }
        let name = self
            .base
            .artboard(id)
            .map_or_else(|| id.to_string(), |artboard| artboard.name);
        Err(at(
            ErrorCode::InvalidRequest,
            format!("expect.artboards.{id}"),
            format!(
                "This batch changes layers on {name}, so `expect.artboards` must name the \
                 revision of {id} it was made against."
            ),
        )
        .with_next_action("Read the artboard and add its revision to `expect.artboards`."))
    }

    // ---- Writes into the overlay ----

    /// Stores a node that an op on its artboard changed. Requires the
    /// artboard's revision in `expect`, for the old artboard too when the
    /// node moves.
    pub fn set_node(&mut self, node: Node) -> Result<()> {
        let previous = self.node(&node.id);
        if previous.as_ref() == Some(&node) {
            return Ok(());
        }
        if let Some(previous) = &previous {
            self.require_artboard(&previous.artboard_id)?;
        }
        self.require_artboard(&node.artboard_id)?;
        self.put_node(previous, node);
        Ok(())
    }

    /// Stores a node changed as a consequence of a library or document op
    /// (a migration, a variable replacement, a duplicated artboard).
    pub fn set_node_unchecked(&mut self, node: Node) {
        let previous = self.node(&node.id);
        if previous.as_ref() == Some(&node) {
            return;
        }
        self.put_node(previous, node);
    }

    fn put_node(&mut self, previous: Option<Node>, node: Node) {
        if let Some(previous) = previous
            && previous.artboard_id != node.artboard_id
        {
            self.touch(Key::Artboard(previous.artboard_id));
        }
        self.touch(Key::Artboard(node.artboard_id.clone()));
        self.touch(Key::Node(node.id.clone()));
        self.nodes.insert(node.id.clone(), Some(node));
    }

    /// Removes one node (not its descendants) that an op on its artboard
    /// deleted.
    pub fn remove_node(&mut self, id: &NodeId) -> Result<()> {
        let Some(previous) = self.node(id) else {
            return Ok(());
        };
        self.require_artboard(&previous.artboard_id)?;
        self.remove_node_unchecked(id);
        Ok(())
    }

    pub fn remove_node_unchecked(&mut self, id: &NodeId) {
        let Some(previous) = self.node(id) else {
            return;
        };
        self.touch(Key::Artboard(previous.artboard_id));
        self.touch(Key::Node(id.clone()));
        self.nodes.insert(id.clone(), None);
    }

    pub fn set_page(&mut self, page: Page) {
        self.touch(Key::Page(page.id.clone()));
        self.pages.insert(page.id.clone(), Some(page));
    }

    pub fn remove_page(&mut self, id: &PageId) {
        self.touch(Key::Page(id.clone()));
        self.pages.insert(id.clone(), None);
    }

    pub fn set_artboard(&mut self, artboard: Artboard) {
        self.touch(Key::Artboard(artboard.id.clone()));
        self.artboards.insert(artboard.id.clone(), Some(artboard));
    }

    /// Removes an artboard and every node on it.
    pub fn remove_artboard(&mut self, artboard: &Artboard) {
        let mut stack: Vec<Option<NodeId>> = vec![None];
        let mut doomed = Vec::new();
        while let Some(parent) = stack.pop() {
            for child in self.children(&artboard.id, parent.as_ref()) {
                stack.push(Some(child.id.clone()));
                doomed.push(child.id);
            }
        }
        self.touch(Key::Artboard(artboard.id.clone()));
        for id in doomed {
            self.touch(Key::Node(id.clone()));
            self.nodes.insert(id, None);
        }
        self.artboards.insert(artboard.id.clone(), None);
    }

    pub fn set_collection(&mut self, collection: VariableCollection) {
        self.touch(Key::Collection(collection.id.clone()));
        self.collections
            .insert(collection.id.clone(), Some(collection));
    }

    pub fn remove_collection(&mut self, id: &CollectionId) {
        self.touch(Key::Collection(id.clone()));
        self.collections.insert(id.clone(), None);
    }

    pub fn set_variable(&mut self, variable: Variable) {
        self.touch(Key::Variable(variable.id.clone()));
        self.variables.insert(variable.id.clone(), Some(variable));
    }

    pub fn remove_variable(&mut self, id: &VariableId) {
        self.touch(Key::Variable(id.clone()));
        self.variables.insert(id.clone(), None);
    }

    pub fn set_component(&mut self, component: ComponentDefinition) {
        self.touch(Key::Component(component.id.clone()));
        self.components
            .insert(component.id.clone(), Some(component));
    }

    pub fn remove_component(&mut self, id: &ComponentId) {
        self.touch(Key::Component(id.clone()));
        self.components.insert(id.clone(), None);
    }

    pub fn set_asset(&mut self, asset: Asset) {
        self.touch(Key::Asset(asset.id.clone()));
        self.assets.insert(asset.id.clone(), Some(asset));
    }

    pub fn remove_asset(&mut self, id: &AssetId) {
        self.touch(Key::Asset(id.clone()));
        self.assets.insert(id.clone(), None);
    }

    pub fn set_exception(&mut self, exception: PolicyException) {
        self.touch(Key::Exception(exception.id.clone()));
        self.exceptions
            .insert(exception.id.clone(), Some(exception));
    }

    pub fn remove_exception(&mut self, id: &ExceptionId) {
        self.touch(Key::Exception(id.clone()));
        self.exceptions.insert(id.clone(), None);
    }

    pub fn set_policy(&mut self, policy: Policy) {
        self.policy = Some(policy);
    }
}

/// `(id, order)` pairs of siblings, for placing something among them.
pub(crate) type Siblings = Vec<(String, String)>;

/// The order keys that bound a new position among siblings. `siblings`
/// must be sorted and must not include what is being placed.
pub(crate) fn bounds(
    siblings: &Siblings,
    position: &Position,
    path: &str,
) -> Result<(Option<String>, Option<String>)> {
    let order_at = |index: usize| siblings.get(index).map(|(_, order)| order.clone());
    match position {
        Position::End => Ok((siblings.last().map(|(_, order)| order.clone()), None)),
        Position::Start => Ok((None, order_at(0))),
        Position::Index(at_index) => {
            let index = at_index.index as usize;
            if index > siblings.len() {
                return Err(invalid_op(
                    format!("{path}.index"),
                    format!(
                        "Index {index} is past the end; there are {} siblings.",
                        siblings.len()
                    ),
                ));
            }
            let before = if index == 0 {
                None
            } else {
                order_at(index - 1)
            };
            Ok((before, order_at(index)))
        }
        Position::Before(sibling) | Position::After(sibling) => {
            let Some(index) = siblings
                .iter()
                .position(|(id, _)| id == &sibling.sibling_id)
            else {
                return Err(invalid_op(
                    format!("{path}.siblingId"),
                    format!("{} is not one of the siblings here.", sibling.sibling_id),
                ));
            };
            if matches!(position, Position::Before(_)) {
                let before = if index == 0 {
                    None
                } else {
                    order_at(index - 1)
                };
                Ok((before, order_at(index)))
            } else {
                Ok((order_at(index), order_at(index + 1)))
            }
        }
    }
}

/// `n` order keys between two bounds.
pub(crate) fn new_keys(before: Option<&str>, after: Option<&str>, n: usize) -> Result<Vec<String>> {
    keys_between(before, after, n)
        .map_err(|error| internal(format!("Could not place the new items: {error}.")))
}

/// Applies the overlay to a list read from the base.
fn merge<K: Ord + Clone, V: Clone>(
    base: Vec<V>,
    key: impl Fn(&V) -> K,
    overlay: &BTreeMap<K, Option<V>>,
    keep: impl Fn(&V) -> bool,
) -> Vec<V> {
    let mut map: BTreeMap<K, V> = base.into_iter().map(|value| (key(&value), value)).collect();
    for (id, value) in overlay {
        map.remove(id);
        if let Some(value) = value
            && keep(value)
        {
            map.insert(id.clone(), value.clone());
        }
    }
    map.into_values().collect()
}

fn merge_ids(
    base: Vec<NodeId>,
    overlay: &BTreeMap<NodeId, Option<Node>>,
    test: impl Fn(&Node) -> bool,
) -> Vec<NodeId> {
    let mut ids: BTreeSet<NodeId> = base.into_iter().collect();
    for (id, node) in overlay {
        ids.remove(id);
        if let Some(node) = node
            && test(node)
        {
            ids.insert(id.clone());
        }
    }
    ids.into_iter().collect()
}

fn lookup<K: Ord, V: Clone>(
    overlay: &BTreeMap<K, Option<V>>,
    id: &K,
    base: impl FnOnce() -> Option<V>,
) -> Option<V> {
    match overlay.get(id) {
        Some(value) => value.clone(),
        None => base(),
    }
}

impl DocumentRead for Staged<'_> {
    fn project(&self) -> Project {
        self.project.clone()
    }

    fn policy(&self) -> Policy {
        self.policy.clone().unwrap_or_else(|| self.base.policy())
    }

    fn page(&self, id: &PageId) -> Option<Page> {
        lookup(&self.pages, id, || self.base.page(id))
    }

    fn pages(&self) -> Vec<Page> {
        merge(
            self.base.pages(),
            |page| page.id.clone(),
            &self.pages,
            |_| true,
        )
    }

    fn artboard(&self, id: &ArtboardId) -> Option<Artboard> {
        lookup(&self.artboards, id, || self.base.artboard(id))
    }

    fn artboards_on_page(&self, page_id: &PageId) -> Vec<Artboard> {
        merge(
            self.base.artboards_on_page(page_id),
            |artboard| artboard.id.clone(),
            &self.artboards,
            |artboard| &artboard.page_id == page_id,
        )
    }

    fn node(&self, id: &NodeId) -> Option<Node> {
        lookup(&self.nodes, id, || self.base.node(id))
    }

    fn children(&self, artboard_id: &ArtboardId, parent_id: Option<&NodeId>) -> Vec<Node> {
        merge(
            self.base.children(artboard_id, parent_id),
            |node| node.id.clone(),
            &self.nodes,
            |node| &node.artboard_id == artboard_id && node.parent_id.as_ref() == parent_id,
        )
    }

    fn collection(&self, id: &CollectionId) -> Option<VariableCollection> {
        lookup(&self.collections, id, || self.base.collection(id))
    }

    fn collections(&self) -> Vec<VariableCollection> {
        merge(
            self.base.collections(),
            |collection| collection.id.clone(),
            &self.collections,
            |_| true,
        )
    }

    fn variable(&self, id: &VariableId) -> Option<Variable> {
        lookup(&self.variables, id, || self.base.variable(id))
    }

    fn variables(&self) -> Vec<Variable> {
        merge(
            self.base.variables(),
            |variable| variable.id.clone(),
            &self.variables,
            |_| true,
        )
    }

    fn component(&self, id: &ComponentId) -> Option<ComponentDefinition> {
        lookup(&self.components, id, || self.base.component(id))
    }

    fn components(&self) -> Vec<ComponentDefinition> {
        merge(
            self.base.components(),
            |component| component.id.clone(),
            &self.components,
            |_| true,
        )
    }

    fn asset(&self, id: &AssetId) -> Option<Asset> {
        lookup(&self.assets, id, || self.base.asset(id))
    }

    fn assets(&self) -> Vec<Asset> {
        merge(
            self.base.assets(),
            |asset| asset.id.clone(),
            &self.assets,
            |_| true,
        )
    }

    fn exception(&self, id: &ExceptionId) -> Option<PolicyException> {
        lookup(&self.exceptions, id, || self.base.exception(id))
    }

    fn exceptions(&self) -> Vec<PolicyException> {
        merge(
            self.base.exceptions(),
            |exception| exception.id.clone(),
            &self.exceptions,
            |_| true,
        )
    }

    fn variable_bindings(&self, id: &VariableId) -> Vec<NodeId> {
        merge_ids(self.base.variable_bindings(id), &self.nodes, |node| {
            node_binds(node, id)
        })
    }

    fn component_instances(&self, id: &ComponentId) -> Vec<NodeId> {
        merge_ids(self.base.component_instances(id), &self.nodes, |node| {
            node.instance
                .as_ref()
                .is_some_and(|instance| &instance.component_id == id)
        })
    }

    fn asset_users(&self, id: &AssetId) -> Vec<NodeId> {
        merge_ids(self.base.asset_users(id), &self.nodes, |node| {
            matches!(
                node.props.get(&PropKey::new("assetId")),
                Some(PropValue::String(value)) if value.value == id.0
            )
        })
    }

    fn prototype_links_to(&self, target: &str) -> Vec<NodeId> {
        merge_ids(self.base.prototype_links_to(target), &self.nodes, |node| {
            node.interactions.iter().any(|interaction| {
                interaction
                    .artboard()
                    .is_some_and(|id| id.as_str() == target)
                    || interaction.node().is_some_and(|id| id.as_str() == target)
            })
        })
    }

    fn receipt(&self, operation_id: &OperationId) -> Option<Receipt> {
        self.base.receipt(operation_id)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use delight_protocol::{IndexPosition, SiblingPosition};

    fn siblings() -> Siblings {
        vec![
            ("a".to_owned(), "a0".to_owned()),
            ("b".to_owned(), "a1".to_owned()),
            ("c".to_owned(), "a2".to_owned()),
        ]
    }

    #[test]
    fn finds_bounds_for_every_position() {
        let list = siblings();
        let some = |s: &str| Some(s.to_owned());
        assert_eq!(
            bounds(&list, &Position::End, "").unwrap(),
            (some("a2"), None)
        );
        assert_eq!(
            bounds(&list, &Position::Start, "").unwrap(),
            (None, some("a0"))
        );
        assert_eq!(
            bounds(&list, &Position::Index(IndexPosition { index: 1 }), "").unwrap(),
            (some("a0"), some("a1"))
        );
        let sibling = |id: &str| SiblingPosition {
            sibling_id: id.to_owned(),
        };
        assert_eq!(
            bounds(&list, &Position::Before(sibling("a")), "").unwrap(),
            (None, some("a0"))
        );
        assert_eq!(
            bounds(&list, &Position::After(sibling("b")), "").unwrap(),
            (some("a1"), some("a2"))
        );
        assert!(bounds(&list, &Position::Index(IndexPosition { index: 4 }), "").is_err());
        assert!(bounds(&list, &Position::After(sibling("z")), "").is_err());
    }
}
