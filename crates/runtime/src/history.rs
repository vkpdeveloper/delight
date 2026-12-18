//! Checkpoints on the `.delight` store, with W1-18's compare, restore and
//! recover run over them.
//!
//! The store keeps checkpoint content in its own tables (W1-02). For a
//! compare, restore or recover the runtime loads the checkpoints involved
//! into a [`History`] over a [`MemorySnapshotStore`], which is the
//! `SnapshotStore` the history logic runs on, and commits the outcome back
//! to the store.

use delight_history::{
    ArtboardSnapshot, AssetSource, History, MemorySnapshotStore, NewCheckpoint, ProjectState,
};
use delight_protocol::sync::{
    ArtboardChanged, AssetChanged, Change, CollectionChanged, ComponentChanged, ExceptionChanged,
    NodeChanged, PageChanged, PolicyChanged, ProjectChanged, Removed, VariableChanged,
};
use delight_protocol::{Asset, CheckpointId, Node, NodeId, OperationId, ProtocolError};
use delight_store::Store;
use std::collections::{BTreeMap, BTreeSet};

/// Asset bytes read from the store's content table.
pub struct StoreAssets<'a>(pub &'a Store);

impl AssetSource for StoreAssets<'_> {
    fn asset_bytes(&self, asset: &Asset) -> delight_history::Result<Option<Vec<u8>>> {
        Ok(self.0.content(&asset.sha256).ok().flatten())
    }
}

/// The project as it is now.
pub fn live_state(store: &Store) -> Result<ProjectState, ProtocolError> {
    let pages = store.pages()?;
    let mut artboards = Vec::new();
    for page in &pages {
        for artboard in store.artboards(&page.id)? {
            let nodes = store.artboard_nodes(&artboard.id)?;
            artboards.push(ArtboardSnapshot::new(artboard, nodes));
        }
    }
    Ok(ProjectState {
        project: store.project()?,
        pages,
        artboards,
        library: store.library()?,
        policy: store.policy()?,
        exceptions: store.exceptions()?,
    }
    .normalized())
}

/// A [`History`] holding the given store checkpoints, and the live state.
pub fn load(
    store: &Store,
    ids: &[&CheckpointId],
) -> Result<(History<MemorySnapshotStore>, ProjectState), ProtocolError> {
    let current = live_state(store)?;
    let mut history = History::open(MemorySnapshotStore::new());
    let mut seen = BTreeSet::new();
    for id in ids {
        if !seen.insert((*id).clone()) {
            continue;
        }
        let saved = store.load_checkpoint(id)?;
        let state = ProjectState {
            project: saved.project,
            pages: saved.pages,
            artboards: saved
                .artboards
                .into_iter()
                .map(|snapshot| ArtboardSnapshot::new(snapshot.artboard, snapshot.nodes))
                .collect(),
            library: saved.library,
            policy: saved.policy,
            exceptions: saved.exceptions,
        }
        .normalized();
        let checkpoint = saved.checkpoint;
        history.create_checkpoint(
            &state,
            &StoreAssets(store),
            NewCheckpoint {
                id: Some(checkpoint.id),
                name: checkpoint.name,
                note: checkpoint.note,
                author: checkpoint.author,
                created_at: checkpoint.created_at,
                automatic: checkpoint.automatic,
            },
        )?;
    }
    Ok((history, current))
}

/// A checkpoint ID that is the same every time for one operation ID, so a
/// retried `checkpoint create` returns the checkpoint it already made.
pub fn checkpoint_id_for(operation_id: &OperationId) -> CheckpointId {
    let digest = delight_store::sha256_hex(operation_id.0.as_bytes());
    CheckpointId(format!("cp_{}", &digest[..32]))
}

fn depth_of(node: &Node, nodes: &BTreeMap<&NodeId, &Node>) -> usize {
    let mut depth = 0;
    let mut parent = node.parent_id.as_ref();
    while let Some(id) = parent {
        depth += 1;
        if depth > 1024 {
            break;
        }
        parent = nodes.get(id).and_then(|node| node.parent_id.as_ref());
    }
    depth
}

fn diff_by_id<T: PartialEq + Clone, K: Ord + Clone>(
    from: &[T],
    to: &[T],
    key: impl Fn(&T) -> K,
) -> (Vec<T>, Vec<K>) {
    let old: BTreeMap<K, &T> = from.iter().map(|item| (key(item), item)).collect();
    let new: BTreeSet<K> = to.iter().map(&key).collect();
    let upserts = to
        .iter()
        .filter(|item| old.get(&key(item)).copied() != Some(*item))
        .cloned()
        .collect();
    let removals = old
        .keys()
        .filter(|id| !new.contains(*id))
        .cloned()
        .collect();
    (upserts, removals)
}

/// The changes that turn `from` into `to`, in an order the store can apply:
/// library and page upserts, artboard upserts and removals, node removals,
/// node upserts parents first, then page and library removals.
pub fn changes_between(from: &ProjectState, to: &ProjectState) -> Vec<Change> {
    let mut changes = Vec::new();
    if from.project.name != to.project.name {
        changes.push(Change::ProjectUpdated(ProjectChanged {
            project: to.project.clone(),
        }));
    }
    let removed = |id: String| Removed { id };

    let (collections, gone_collections) =
        diff_by_id(&from.library.collections, &to.library.collections, |item| {
            item.id.0.clone()
        });
    let (variables, gone_variables) =
        diff_by_id(&from.library.variables, &to.library.variables, |item| {
            item.id.0.clone()
        });
    let (components, gone_components) =
        diff_by_id(&from.library.components, &to.library.components, |item| {
            item.id.0.clone()
        });
    let (assets, gone_assets) = diff_by_id(&from.library.assets, &to.library.assets, |item| {
        item.id.0.clone()
    });
    changes.extend(
        collections
            .into_iter()
            .map(|collection| Change::CollectionUpserted(CollectionChanged { collection })),
    );
    changes.extend(
        variables
            .into_iter()
            .map(|variable| Change::VariableUpserted(VariableChanged { variable })),
    );
    changes.extend(components.into_iter().map(|component| {
        Change::ComponentUpserted(ComponentChanged {
            component: Box::new(component),
        })
    }));
    changes.extend(
        assets
            .into_iter()
            .map(|asset| Change::AssetUpserted(AssetChanged { asset })),
    );
    if from.policy != to.policy {
        changes.push(Change::PolicyUpdated(PolicyChanged {
            policy: to.policy.clone(),
        }));
    }

    let (pages, gone_pages) = diff_by_id(&from.pages, &to.pages, |item| item.id.0.clone());
    changes.extend(
        pages
            .into_iter()
            .map(|page| Change::PageUpserted(PageChanged { page })),
    );

    let old_boards: Vec<_> = from.artboards.iter().map(|s| s.artboard.clone()).collect();
    let new_boards: Vec<_> = to.artboards.iter().map(|s| s.artboard.clone()).collect();
    let (boards, gone_boards) = diff_by_id(&old_boards, &new_boards, |item| item.id.0.clone());
    changes.extend(
        boards
            .into_iter()
            .map(|artboard| Change::ArtboardUpserted(ArtboardChanged { artboard })),
    );
    let gone_board_set: BTreeSet<String> = gone_boards.iter().cloned().collect();
    changes.extend(
        gone_boards
            .into_iter()
            .map(|id| Change::ArtboardRemoved(removed(id))),
    );

    let old_nodes: Vec<Node> = from
        .artboards
        .iter()
        .flat_map(|s| s.nodes.iter().cloned())
        .collect();
    let new_nodes: Vec<Node> = to
        .artboards
        .iter()
        .flat_map(|s| s.nodes.iter().cloned())
        .collect();
    let (mut nodes, gone_nodes) = diff_by_id(&old_nodes, &new_nodes, |item| item.id.0.clone());
    let gone_set: BTreeSet<&String> = gone_nodes.iter().collect();
    let old_by_id: BTreeMap<&NodeId, &Node> = old_nodes.iter().map(|n| (&n.id, n)).collect();
    for id in &gone_nodes {
        let Some(node) = old_by_id.get(&NodeId(id.clone())) else {
            continue;
        };
        if gone_board_set.contains(&node.artboard_id.0) {
            continue;
        }
        let parent_gone = node
            .parent_id
            .as_ref()
            .is_some_and(|parent| gone_set.contains(&parent.0));
        if !parent_gone {
            changes.push(Change::NodeRemoved(removed(id.clone())));
        }
    }
    let new_by_id: BTreeMap<&NodeId, &Node> = new_nodes.iter().map(|n| (&n.id, n)).collect();
    let mut depths: BTreeMap<NodeId, usize> = BTreeMap::new();
    for node in &nodes {
        depths.insert(node.id.clone(), depth_of(node, &new_by_id));
    }
    nodes.sort_by(|a, b| {
        depths[&a.id]
            .cmp(&depths[&b.id])
            .then_with(|| a.id.cmp(&b.id))
    });
    changes.extend(
        nodes
            .into_iter()
            .map(|node| Change::NodeUpserted(NodeChanged { node })),
    );

    changes.extend(
        gone_pages
            .into_iter()
            .map(|id| Change::PageRemoved(removed(id))),
    );
    changes.extend(
        gone_components
            .into_iter()
            .map(|id| Change::ComponentRemoved(removed(id))),
    );
    changes.extend(
        gone_variables
            .into_iter()
            .map(|id| Change::VariableRemoved(removed(id))),
    );
    changes.extend(
        gone_collections
            .into_iter()
            .map(|id| Change::CollectionRemoved(removed(id))),
    );
    changes.extend(
        gone_assets
            .into_iter()
            .map(|id| Change::AssetRemoved(removed(id))),
    );

    let (exceptions, gone_exceptions) =
        diff_by_id(&from.exceptions, &to.exceptions, |item| item.id.0.clone());
    changes.extend(
        exceptions
            .into_iter()
            .map(|exception| Change::ExceptionUpserted(ExceptionChanged { exception })),
    );
    changes.extend(
        gone_exceptions
            .into_iter()
            .map(|id| Change::ExceptionRemoved(removed(id))),
    );
    changes
}
