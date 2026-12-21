//! Acceptance tests for the `.delight` file.
//!
//! Run with `cargo test -p delight-store -- --nocapture` to see the
//! measurements: subtree read time, commit latency under both durability
//! settings, and checkpoint bytes.

use delight_protocol::sync::{
    ArtboardChanged, AssetChanged, Change, CollectionChanged, ComponentChanged, ExceptionChanged,
    NodeChanged, PageChanged, Removed, VariableChanged,
};
use delight_protocol::{
    Actor, ActorId, ActorKind, AgentInfo, AgentSessionId, Artboard, ArtboardId, Asset, AssetId,
    AssetKind, AssetLicense, ChangeSummary, CheckStatus, CheckSummary, CheckpointId, ClientInfo,
    ClientKind, CollectionId, ComponentDefinition, ComponentId, CurrentRevisions, ErrorCode,
    ExceptionId, ExceptionScope, FORMAT_VERSION, HistoryEntry, InstanceData, ModeId, Node, NodeId,
    NodeKind, OperationId, Page, PageId, PolicyException, Project, ProjectId, PropKey, PropValue,
    StringValue, TokenRef, Variable, VariableCollection, VariableId, WriteResult,
};
use delight_store::{
    Commit, NewCheckpoint, OpenOptions, Receipt, SCHEMA_VERSION, Store, Synchronous, UsageKind,
    sha256_hex,
};
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};
use std::time::{Duration, Instant};

const NOW: &str = "2026-12-17T09:00:00Z";

// ---- Fixtures ----

fn project() -> Project {
    Project {
        id: ProjectId::generate(),
        name: "Atlas".into(),
        format_version: FORMAT_VERSION,
        generation: 0,
        document_revision: 0,
        library_revision: 0,
        created_at: NOW.into(),
        updated_at: NOW.into(),
    }
}

fn agent(name: &str, kind: ClientKind, client: &str, model: &str, effort: &str) -> Actor {
    Actor {
        id: ActorId::generate(),
        kind: ActorKind::Agent,
        display_name: name.into(),
        color: "#d97706".into(),
        agent: Some(AgentInfo {
            session_id: AgentSessionId::generate(),
            client: ClientInfo {
                name: client.into(),
                version: "1.0.0".into(),
            },
            client_kind: kind,
            model: model.into(),
            reasoning_effort: effort.into(),
        }),
    }
}

fn amber_falcon() -> Actor {
    agent(
        "Amber Falcon",
        ClientKind::Codex,
        "codex",
        "gpt-6.3-astra",
        "high",
    )
}

fn cobalt_heron() -> Actor {
    agent(
        "Cobalt Heron",
        ClientKind::ClaudeCode,
        "claude-code",
        "claude-sonnet-4-5",
        "medium",
    )
}

fn page(index: usize) -> Page {
    Page {
        id: PageId::generate(),
        name: format!("Page {index}"),
        order: format!("a{index:05}"),
    }
}

fn artboard(page: &Page, index: usize) -> Artboard {
    Artboard {
        id: ArtboardId::generate(),
        page_id: page.id.clone(),
        name: format!("Screen {index}"),
        order: format!("a{index:05}"),
        x: 1500.0 * f64::from(u32::try_from(index).unwrap()),
        y: 0.0,
        width: 1440.0,
        height: 900.0,
        revision: 1,
        modes: BTreeMap::new(),
        locked: false,
        last_edited_by: None,
        flow: None,
    }
}

fn node(artboard: &ArtboardId, parent: Option<&NodeId>, index: usize, kind: NodeKind) -> Node {
    Node {
        id: NodeId::generate(),
        artboard_id: artboard.clone(),
        parent_id: parent.cloned(),
        order: format!("a{index:05}"),
        kind,
        name: format!("Layer {index}"),
        visible: true,
        locked: false,
        props: BTreeMap::new(),
        instance: None,
        slot: None,
        last_edited_by: None,
        last_edited_revision: 0,
        interactions: Vec::new(),
    }
}

fn collection() -> VariableCollection {
    let mode = ModeId::generate();
    serde_json::from_value(json!({
        "id": CollectionId::generate(),
        "name": "Colors",
        "modes": [{ "id": mode, "name": "Light" }],
        "defaultModeId": mode,
        "order": "a0",
    }))
    .unwrap()
}

fn color_variable(collection: &VariableCollection, name: &str, value: &str) -> Variable {
    let mut values = serde_json::Map::new();
    values.insert(
        collection.default_mode_id.as_str().to_owned(),
        json!({ "kind": "color", "value": value }),
    );
    serde_json::from_value(json!({
        "id": VariableId::generate(),
        "collectionId": collection.id,
        "name": name,
        "type": "color",
        "tier": "primitive",
        "values": values,
        "cssName": format!("--{name}"),
        "revision": 1,
    }))
    .unwrap()
}

fn alias_variable(collection: &VariableCollection, name: &str, target: &Variable) -> Variable {
    let mut values = serde_json::Map::new();
    values.insert(
        collection.default_mode_id.as_str().to_owned(),
        json!({ "kind": "alias", "variableId": target.id }),
    );
    serde_json::from_value(json!({
        "id": VariableId::generate(),
        "collectionId": collection.id,
        "name": name,
        "type": "color",
        "tier": "semantic",
        "values": values,
        "cssName": format!("--{name}"),
        "revision": 1,
    }))
    .unwrap()
}

fn component(name: &str, tsx: &str) -> ComponentDefinition {
    serde_json::from_value(json!({
        "id": ComponentId::generate(),
        "name": name,
        "source": { "registryItem": "button", "localRevision": 1 },
        "tsx": tsx,
        "overrideRules": {},
        "revision": 1,
    }))
    .unwrap()
}

fn asset(kind: AssetKind, name: &str, content: &[u8], license: AssetLicense) -> Asset {
    Asset {
        id: AssetId::generate(),
        name: name.into(),
        kind,
        mime: match kind {
            AssetKind::Image => "image/png".into(),
            AssetKind::Font => "font/woff2".into(),
        },
        sha256: sha256_hex(content),
        bytes: content.len() as u64,
        width: None,
        height: None,
        license,
        fallback_family: match kind {
            AssetKind::Image => None,
            AssetKind::Font => Some("system-ui".into()),
        },
    }
}

fn bytes_of(seed: u8, len: usize) -> Vec<u8> {
    (0..len)
        .map(|index| seed.wrapping_add((index % 251) as u8))
        .collect()
}

// ---- Change records ----

fn up_page(page: &Page) -> Change {
    Change::PageUpserted(PageChanged { page: page.clone() })
}

fn up_artboard(artboard: &Artboard) -> Change {
    Change::ArtboardUpserted(ArtboardChanged {
        artboard: artboard.clone(),
    })
}

fn up_node(node: &Node) -> Change {
    Change::NodeUpserted(NodeChanged { node: node.clone() })
}

fn up_collection(collection: &VariableCollection) -> Change {
    Change::CollectionUpserted(CollectionChanged {
        collection: collection.clone(),
    })
}

fn up_variable(variable: &Variable) -> Change {
    Change::VariableUpserted(VariableChanged {
        variable: variable.clone(),
    })
}

fn up_component(component: &ComponentDefinition) -> Change {
    Change::ComponentUpserted(ComponentChanged {
        component: Box::new(component.clone()),
    })
}

fn up_asset(asset: &Asset) -> Change {
    Change::AssetUpserted(AssetChanged {
        asset: asset.clone(),
    })
}

fn removed(change: fn(Removed) -> Change, id: &str) -> Change {
    change(Removed { id: id.to_owned() })
}

fn is_library(change: &Change) -> bool {
    matches!(
        change,
        Change::CollectionUpserted(_)
            | Change::CollectionRemoved(_)
            | Change::VariableUpserted(_)
            | Change::VariableRemoved(_)
            | Change::ComponentUpserted(_)
            | Change::ComponentRemoved(_)
            | Change::AssetUpserted(_)
            | Change::AssetRemoved(_)
            | Change::ExceptionUpserted(_)
            | Change::ExceptionRemoved(_)
    )
}

/// A commit the way the runtime builds one: next revisions, a receipt and
/// an attributed history entry.
fn build_commit(
    store: &Store,
    actor: &Actor,
    changes: Vec<Change>,
    content: Vec<Vec<u8>>,
) -> Commit {
    let current = store.project().unwrap();
    let library = changes.iter().any(is_library);
    let document = changes.iter().any(|change| !is_library(change));
    let operation_id = OperationId::generate();
    let mut artboards = BTreeMap::new();
    for change in &changes {
        if let Change::ArtboardUpserted(changed) = change {
            artboards.insert(changed.artboard.id.clone(), changed.artboard.revision);
        }
    }
    let request_hash = sha256_hex(&serde_json::to_vec(&changes).unwrap());
    let result = WriteResult {
        project_id: current.id.clone(),
        operation_id: operation_id.clone(),
        actor_id: actor.id.clone(),
        generation: current.generation,
        document_revision: current.document_revision + u64::from(document),
        library_revision: current.library_revision + u64::from(library),
        artboards: artboards.clone(),
        created: Vec::new(),
        checks: CheckSummary {
            structure: CheckStatus::Passed,
            shadcn: CheckStatus::Pending,
            visual: CheckStatus::Pending,
        },
        replayed: false,
        link: String::new(),
        dry_run: None,
    };
    let history = HistoryEntry {
        sequence: store.next_history_sequence().unwrap(),
        operation_id: operation_id.clone(),
        actor: actor.clone(),
        label: Some("Test write".into()),
        at: NOW.into(),
        generation: result.generation,
        document_revision: result.document_revision,
        library_revision: result.library_revision,
        artboards,
        summary: ChangeSummary::default(),
        undoable: true,
    };
    Commit {
        receipt: Receipt {
            operation_id,
            actor_id: actor.id.clone(),
            request_hash,
            committed_at: NOW.into(),
            result,
        },
        expected: None,
        changes,
        history: Some(history),
        actors: Vec::new(),
        asset_content: content,
    }
}

fn write(store: &mut Store, actor: &Actor, changes: Vec<Change>) -> Commit {
    write_with(store, actor, changes, Vec::new())
}

fn write_with(
    store: &mut Store,
    actor: &Actor,
    changes: Vec<Change>,
    content: Vec<Vec<u8>>,
) -> Commit {
    let commit = build_commit(store, actor, changes, content);
    store.commit(&commit).unwrap();
    commit
}

fn new_store(dir: &Path, options: &OpenOptions) -> (Store, PathBuf) {
    let path = dir.join("atlas.delight");
    let store = Store::create(&path, &project(), options).unwrap();
    (store, path)
}

fn ms(duration: Duration) -> f64 {
    duration.as_secs_f64() * 1000.0
}

fn percentile(sorted: &[Duration], pct: usize) -> Duration {
    let index = (sorted.len() * pct / 100).min(sorted.len() - 1);
    sorted[index]
}

fn files_in(dir: &Path) -> BTreeSet<String> {
    std::fs::read_dir(dir)
        .unwrap()
        .map(|entry| entry.unwrap().file_name().to_string_lossy().into_owned())
        .collect()
}

// ---- Acceptance tests ----

/// A 100,000-node project reads a 3-level subtree through indexes.
#[test]
fn subtree_read_uses_indexes_on_100k_nodes() {
    let dir = tempfile::tempdir().unwrap();
    let (mut store, _) = new_store(dir.path(), &OpenOptions::default());
    let actor = amber_falcon();
    let page = page(0);
    write(&mut store, &actor, vec![up_page(&page)]);

    // 20 artboards of 5,000 nodes: 10 top-level frames, 100 below them,
    // 1,000 below those and 3,890 at the fourth level.
    let mut first = None;
    for index in 0..20 {
        let board = artboard(&page, index);
        let mut changes = vec![up_artboard(&board)];
        let mut level: Vec<NodeId> = Vec::new();
        for top in 0..10 {
            let frame = node(&board.id, None, top, NodeKind::Frame);
            level.push(frame.id.clone());
            changes.push(up_node(&frame));
        }
        for _ in 0..2 {
            let mut next = Vec::new();
            for parent in &level {
                for child in 0..10 {
                    let item = node(&board.id, Some(parent), child, NodeKind::Frame);
                    next.push(item.id.clone());
                    changes.push(up_node(&item));
                }
            }
            level = next;
        }
        for parent in level.iter().take(389) {
            for child in 0..10 {
                changes.push(up_node(&node(
                    &board.id,
                    Some(parent),
                    child,
                    NodeKind::Text,
                )));
            }
        }
        assert_eq!(changes.len(), 5_001);
        write(&mut store, &actor, changes);
        if first.is_none() {
            first = Some(board.id.clone());
        }
    }
    assert_eq!(store.node_count().unwrap(), 100_000);
    let board = first.unwrap();

    let plan = store.subtree_query_plan(&board, None, 3).unwrap();
    println!("subtree plan:\n  {}", plan.join("\n  "));
    assert!(
        !scans_nodes(&plan),
        "the subtree read scans the node table: {plan:?}"
    );

    let mut times = Vec::new();
    let mut subtree = None;
    for _ in 0..20 {
        let started = Instant::now();
        subtree = Some(store.subtree(&board, None, 3).unwrap());
        times.push(started.elapsed());
    }
    times.sort();
    let subtree = subtree.unwrap();
    assert_eq!(subtree.nodes.len(), 1_110);
    assert!(subtree.truncated);
    assert_eq!(subtree.nodes.iter().filter(|n| n.depth == 1).count(), 10);
    assert_eq!(subtree.nodes.iter().filter(|n| n.depth == 3).count(), 1_000);
    assert!(subtree.nodes.iter().all(|n| n.node.artboard_id == board));
    println!(
        "MEASURE subtree read, 3 levels (1,110 of 100,000 nodes): p50 {:.2} ms, p95 {:.2} ms",
        ms(percentile(&times, 50)),
        ms(percentile(&times, 95))
    );
    assert!(percentile(&times, 50) < Duration::from_secs(1));

    // From a node: the node and two levels below it.
    let root = &subtree.nodes[0].node.id;
    let below = store.subtree(&board, Some(root), 2).unwrap();
    assert_eq!(below.nodes.len(), 1 + 10 + 100);
    assert_eq!(below.nodes[0].node.id, *root);
    assert_eq!(below.nodes[0].depth, 0);
    let plan = store.subtree_query_plan(&board, Some(root), 2).unwrap();
    assert!(!scans_nodes(&plan), "{plan:?}");
}

/// Whether a query plan reads the node table without an index. The aliases
/// are the ones the subtree query gives the node table.
fn scans_nodes(plan: &[String]) -> bool {
    plan.iter().any(|step| {
        let mut words = step.split_whitespace();
        words.next() == Some("SCAN")
            && matches!(words.next(), Some("nodes" | "r" | "c" | "m" | "k"))
    })
}

/// A commit and its receipt land together or not at all.
#[test]
fn commit_and_receipt_land_together_or_not_at_all() {
    let dir = tempfile::tempdir().unwrap();
    let (mut store, _) = new_store(dir.path(), &OpenOptions::default());
    let actor = cobalt_heron();
    let page = page(0);
    let board = artboard(&page, 0);
    let first = write(
        &mut store,
        &actor,
        vec![up_page(&page), up_artboard(&board)],
    );

    let stored = store.receipt(&first.receipt.operation_id).unwrap().unwrap();
    assert_eq!(stored, first.receipt);
    assert_eq!(store.project().unwrap().document_revision, 1);
    assert_eq!(store.receipt_count().unwrap(), 1);

    // The same operation ID again is refused, and nothing changes.
    let mut again = first.clone();
    again.changes = vec![up_node(&node(&board.id, None, 0, NodeKind::Frame))];
    let error = store.commit(&again).unwrap_err();
    assert_eq!(error.code(), ErrorCode::OperationIdReused);
    assert_eq!(store.node_count().unwrap(), 0);

    // A node on a missing artboard fails the deferred foreign key at commit
    // time: no node, no receipt, no history, no new revision.
    let orphan = node(&ArtboardId::generate(), None, 0, NodeKind::Frame);
    let fine = node(&board.id, None, 1, NodeKind::Frame);
    let failing = build_commit(
        &store,
        &actor,
        vec![up_node(&fine), up_node(&orphan)],
        Vec::new(),
    );
    let error = store.commit(&failing).unwrap_err();
    assert_eq!(error.code(), ErrorCode::InvalidRequest, "{error}");
    assert!(
        store
            .receipt(&failing.receipt.operation_id)
            .unwrap()
            .is_none()
    );
    assert!(store.node(&fine.id).unwrap().is_none());
    assert_eq!(store.receipt_count().unwrap(), 1);
    assert_eq!(store.history(0, 10).unwrap().len(), 1);
    assert_eq!(store.project().unwrap().document_revision, 1);

    // A write prepared against old revisions is refused with the current
    // ones attached.
    let mut stale = build_commit(&store, &actor, vec![up_node(&fine)], Vec::new());
    stale.expected = Some(CurrentRevisions {
        generation: 0,
        document_revision: 0,
        library_revision: 0,
        artboards: BTreeMap::new(),
    });
    let error = store.commit(&stale).unwrap_err();
    assert_eq!(error.code(), ErrorCode::StaleRevision);
    assert_eq!(
        error
            .protocol()
            .details
            .current
            .as_ref()
            .unwrap()
            .document_revision,
        1
    );
    assert!(store.node(&fine.id).unwrap().is_none());

    // The same commit with the right revisions lands, receipt and all.
    stale.expected = Some(CurrentRevisions {
        generation: 0,
        document_revision: 1,
        library_revision: 0,
        artboards: BTreeMap::from([(board.id.clone(), 1)]),
    });
    store.commit(&stale).unwrap();
    assert!(store.node(&fine.id).unwrap().is_some());
    assert!(
        store
            .receipt(&stale.receipt.operation_id)
            .unwrap()
            .is_some()
    );
    assert_eq!(store.project().unwrap().document_revision, 2);
}

/// With 500 artboards, a checkpoint after editing three stores three new
/// artboard snapshots, the changed library records and one manifest.
#[test]
fn checkpoint_after_editing_three_of_500_artboards_reuses_the_rest() {
    let dir = tempfile::tempdir().unwrap();
    let (mut store, _) = new_store(dir.path(), &OpenOptions::default());
    let actor = amber_falcon();
    let page = page(0);
    let colors = collection();
    let brand = color_variable(&colors, "brand", "#2563eb");
    let surface = color_variable(&colors, "surface", "#ffffff");
    let button = component("Button", "export function Button() { return <button /> }");
    let image = bytes_of(7, 4096);
    let hero = asset(
        AssetKind::Image,
        "hero.png",
        &image,
        AssetLicense::Redistributable,
    );
    write_with(
        &mut store,
        &actor,
        vec![
            up_page(&page),
            up_collection(&colors),
            up_variable(&brand),
            up_variable(&surface),
            up_component(&button),
            up_asset(&hero),
        ],
        vec![image.clone()],
    );

    let mut boards = Vec::new();
    let mut first_nodes = Vec::new();
    for batch in 0..5 {
        let mut changes = Vec::new();
        for index in batch * 100..(batch + 1) * 100 {
            let board = artboard(&page, index);
            changes.push(up_artboard(&board));
            let frame = node(&board.id, None, 0, NodeKind::Frame);
            changes.push(up_node(&frame));
            for child in 0..3 {
                let mut text = node(&board.id, Some(&frame.id), child, NodeKind::Text);
                text.props.insert(
                    PropKey::new("color"),
                    PropValue::Token(TokenRef {
                        variable_id: brand.id.clone(),
                    }),
                );
                changes.push(up_node(&text));
            }
            first_nodes.push(frame);
            boards.push(board);
        }
        write(&mut store, &actor, changes);
    }

    let author = cobalt_heron();
    let checkpoint = |store: &mut Store, name: &str| {
        store
            .create_checkpoint(&NewCheckpoint {
                id: CheckpointId::generate(),
                name: name.into(),
                note: String::new(),
                author: author.clone(),
                created_at: NOW.into(),
                automatic: false,
            })
            .unwrap()
    };
    let first = checkpoint(&mut store, "Before the edits");
    let counts = store.snapshot_counts().unwrap();
    let count = |counts: &BTreeMap<String, (u64, u64)>, kind: &str| {
        counts.get(kind).map_or(0, |(count, _)| *count)
    };
    assert_eq!(count(&counts, "artboard"), 500);
    assert_eq!(count(&counts, "variable"), 2);
    assert_eq!(count(&counts, "component"), 1);
    assert_eq!(count(&counts, "manifest"), 1);
    assert_eq!(first.changed_artboards.len(), 500);
    let total_before: u64 = counts.values().map(|(_, bytes)| bytes).sum();
    assert_eq!(first.bytes, total_before);

    // Edit three artboards, one variable and one component.
    let mut changes = Vec::new();
    let mut edited = BTreeSet::new();
    for index in [3, 250, 499] {
        let mut board = boards[index].clone();
        board.revision += 1;
        let mut frame = first_nodes[index].clone();
        frame.name = "Hero".into();
        changes.push(up_artboard(&board));
        changes.push(up_node(&frame));
        edited.insert(board.id.clone());
    }
    let mut brand_v2 = brand.clone();
    brand_v2.values = color_variable(&colors, "brand", "#1d4ed8").values;
    brand_v2.revision = 2;
    changes.push(up_variable(&brand_v2));
    let mut button_v2 = button.clone();
    button_v2.tsx = "export function Button() { return <button type=\"button\" /> }".into();
    button_v2.revision = 2;
    changes.push(up_component(&button_v2));
    write(&mut store, &actor, changes);

    let second = checkpoint(&mut store, "After the edits");
    let after = store.snapshot_counts().unwrap();
    let added = |kind: &str| count(&after, kind) - count(&counts, kind);
    assert_eq!(added("artboard"), 3);
    assert_eq!(added("variable"), 1);
    assert_eq!(added("component"), 1);
    assert_eq!(added("manifest"), 1);
    for kind in ["collection", "asset", "pages", "policy", "exceptions"] {
        assert_eq!(added(kind), 0, "{kind}");
    }
    let total_after: u64 = after.values().map(|(_, bytes)| bytes).sum();
    assert_eq!(second.bytes, total_after - total_before);
    let changed: BTreeSet<ArtboardId> = second.changed_artboards.iter().cloned().collect();
    assert_eq!(changed, edited);
    // The image is shared with the live asset, so only the new snapshots go.
    assert_eq!(store.reclaimable_bytes(&second.id).unwrap(), second.bytes);
    println!(
        "MEASURE checkpoint bytes, 500 artboards: first {} B, after editing 3 artboards + 1 variable + 1 component {} B",
        first.bytes, second.bytes
    );

    // Both versions read back as recorded.
    let old = store.load_checkpoint(&first.id).unwrap();
    assert_eq!(old.artboards.len(), 500);
    assert_eq!(
        old.library
            .variables
            .iter()
            .find(|v| v.id == brand.id)
            .unwrap(),
        &brand
    );
    assert_eq!(old.library.components[0], button);
    let old_board = store
        .checkpoint_artboard(&first.id, &boards[3].id)
        .unwrap()
        .unwrap();
    assert_eq!(old_board.artboard, boards[3]);
    assert_eq!(old_board.nodes.len(), 4);
    let new_board = store
        .checkpoint_artboard(&second.id, &boards[3].id)
        .unwrap()
        .unwrap();
    assert!(new_board.nodes.iter().any(|n| n.name == "Hero"));

    // Deleting the first frees what only it kept.
    let reclaimable = store.reclaimable_bytes(&first.id).unwrap();
    assert!(reclaimable > 0);
    assert_eq!(store.delete_checkpoint(&first.id).unwrap(), reclaimable);
    assert_eq!(store.checkpoints().unwrap().len(), 1);
    let state = store.load_checkpoint(&second.id).unwrap();
    assert_eq!(state.artboards.len(), 500);
    assert_eq!(state.checkpoint.author, author);
}

/// A copy taken while another connection writes passes integrity_check.
#[test]
fn export_while_another_connection_writes_passes_integrity_check() {
    let dir = tempfile::tempdir().unwrap();
    let (mut store, path) = new_store(dir.path(), &OpenOptions::default());
    let actor = amber_falcon();
    let page = page(0);
    let board = artboard(&page, 0);
    let mut changes = vec![up_page(&page), up_artboard(&board)];
    for index in 0..2_000 {
        changes.push(up_node(&node(&board.id, None, index, NodeKind::Frame)));
    }
    write(&mut store, &actor, changes);

    let writer_path = path.clone();
    let board_id = board.id.clone();
    let writer = std::thread::spawn(move || {
        let mut other = Store::open(writer_path, &OpenOptions::default()).unwrap();
        let actor = cobalt_heron();
        for index in 0..300 {
            let mut changes = Vec::new();
            for child in 0..10 {
                changes.push(up_node(&node(
                    &board_id,
                    None,
                    10_000 + index * 10 + child,
                    NodeKind::Text,
                )));
            }
            write(&mut other, &actor, changes);
        }
    });

    let mut copies = 0;
    while !writer.is_finished() || copies < 3 {
        let dest = dir.path().join(format!("copy-{copies}.delight"));
        let report = store.export_copy(&dest).unwrap();
        assert!(report.bytes > 0);
        let copy = Store::open(&dest, &OpenOptions::default()).unwrap();
        let check = copy.check_integrity().unwrap();
        assert!(check.ok, "{:?}", check.problems);
        assert!(copy.node_count().unwrap() >= 2_000);
        assert!(
            !dir.path()
                .join(format!("copy-{copies}.delight.partial"))
                .exists()
        );
        copies += 1;
    }
    writer.join().unwrap();
    println!("MEASURE exported {copies} copies while another connection wrote 300 commits");
    let last = dir.path().join("final.delight");
    store.export_copy(&last).unwrap();
    assert_eq!(
        Store::open(&last, &OpenOptions::default())
            .unwrap()
            .node_count()
            .unwrap(),
        5_000
    );
    // A copy is one file, with no write-ahead log beside it.
    assert!(!dir.path().join("final.delight-wal").exists());
    assert!(store.export_copy(&path).is_err());
}

/// A file from a newer build is refused before anything is written.
#[test]
fn newer_format_is_refused_without_modification() {
    let dir = tempfile::tempdir().unwrap();
    let (store, path) = new_store(dir.path(), &OpenOptions::default());
    drop(store);

    let conn = rusqlite::Connection::open(&path).unwrap();
    conn.pragma_update(None, "user_version", 42).unwrap();
    drop(conn);
    let before = std::fs::read(&path).unwrap();
    let listing = files_in(dir.path());
    let error = Store::open(&path, &OpenOptions::default()).unwrap_err();
    assert_eq!(error.code(), ErrorCode::NewerFormat);
    assert_eq!(std::fs::read(&path).unwrap(), before);
    assert_eq!(files_in(dir.path()), listing);

    // The same for a newer format version under a known schema.
    let conn = rusqlite::Connection::open(&path).unwrap();
    conn.pragma_update(None, "user_version", i64::from(SCHEMA_VERSION))
        .unwrap();
    conn.execute(
        "UPDATE meta SET value = '2' WHERE key = 'format_version'",
        [],
    )
    .unwrap();
    drop(conn);
    let before = std::fs::read(&path).unwrap();
    let error = Store::open(&path, &OpenOptions::default()).unwrap_err();
    assert_eq!(error.code(), ErrorCode::NewerFormat);
    assert_eq!(std::fs::read(&path).unwrap(), before);
    assert_eq!(files_in(dir.path()), listing);
}

#[test]
fn other_files_are_refused() {
    let dir = tempfile::tempdir().unwrap();
    let text = dir.path().join("notes.delight");
    std::fs::write(
        &text,
        "not a database, just some text that is long enough to have a header",
    )
    .unwrap();
    let error = Store::open(&text, &OpenOptions::default()).unwrap_err();
    assert_eq!(error.code(), ErrorCode::UnsupportedFormat, "{error}");

    let other = dir.path().join("other.delight");
    let conn = rusqlite::Connection::open(&other).unwrap();
    conn.execute_batch("CREATE TABLE things (id INTEGER PRIMARY KEY)")
        .unwrap();
    drop(conn);
    let error = Store::open(&other, &OpenOptions::default()).unwrap_err();
    assert_eq!(error.code(), ErrorCode::UnsupportedFormat);

    let missing = Store::open(dir.path().join("missing.delight"), &OpenOptions::default());
    assert_eq!(missing.unwrap_err().code(), ErrorCode::NotFound);
    let (_, path) = new_store(dir.path(), &OpenOptions::default());
    assert!(Store::create(&path, &project(), &OpenOptions::default()).is_err());
}

/// An older file is backed up beside itself, then migrated.
#[test]
fn version_one_file_is_backed_up_then_migrated() {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("old.delight");
    let conn = rusqlite::Connection::open(&path).unwrap();
    conn.execute_batch(
        "CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
         INSERT INTO meta (key, value) VALUES ('format_version', '1');
         PRAGMA user_version = 1;",
    )
    .unwrap();
    drop(conn);
    let original = std::fs::read(&path).unwrap();

    let store = Store::open(&path, &OpenOptions::default()).unwrap();
    assert_eq!(store.schema_version().unwrap(), SCHEMA_VERSION);
    drop(store);

    let backup = dir.path().join("old.v1-backup.delight");
    assert!(backup.exists());
    let conn = rusqlite::Connection::open(&backup).unwrap();
    let version: i64 = conn
        .pragma_query_value(None, "user_version", |row| row.get(0))
        .unwrap();
    assert_eq!(version, 1);
    drop(conn);
    // The backup holds the old content, not a renamed copy of the new file.
    assert_ne!(std::fs::read(&backup).unwrap().len(), 0);
    assert!(!original.is_empty());

    let conn = rusqlite::Connection::open(&path).unwrap();
    let recorded: String = conn
        .query_row(
            "SELECT backup_name FROM migration_history WHERE version = 2",
            [],
            |row| row.get(0),
        )
        .unwrap();
    assert_eq!(recorded, "old.v1-backup.delight");
    drop(conn);

    // Opening again migrates nothing and makes no second backup.
    drop(Store::open(&path, &OpenOptions::default()).unwrap());
    assert!(!dir.path().join("old.v1-backup-2.delight").exists());
}

/// A damaged file is refused unchanged, and what can be read is recovered
/// into a new file.
#[test]
fn damaged_file_is_refused_unchanged_then_recovered() {
    let dir = tempfile::tempdir().unwrap();
    let (mut store, path) = new_store(dir.path(), &OpenOptions::default());
    let project_id = store.project().unwrap().id;
    let actor = amber_falcon();
    let page = page(0);
    let mut changes = vec![up_page(&page)];
    for index in 0..4 {
        let board = artboard(&page, index);
        changes.push(up_artboard(&board));
        for child in 0..500 {
            let mut item = node(&board.id, None, child, NodeKind::Text);
            item.name = format!("Layer {child} {}", "x".repeat(200));
            changes.push(up_node(&item));
        }
    }
    write(&mut store, &actor, changes);
    drop(store);

    let mut bytes = std::fs::read(&path).unwrap();
    let page_size = 4096;
    let pages = bytes.len() / page_size;
    assert!(pages > 20);
    for fraction in [40, 55, 70] {
        let start = pages * fraction / 100 * page_size;
        for byte in &mut bytes[start..start + page_size] {
            *byte = 0x5a;
        }
    }
    std::fs::write(&path, &bytes).unwrap();

    let error = Store::open(&path, &OpenOptions::default()).unwrap_err();
    assert_eq!(error.code(), ErrorCode::IntegrityFailed, "{error}");
    assert_eq!(std::fs::read(&path).unwrap(), bytes);

    let dest = dir.path().join("recovered.delight");
    let (recovered, report) = Store::recover(&path, &dest, &OpenOptions::default()).unwrap();
    println!("recovery report: {report:?}");
    assert_eq!(recovered.project().unwrap().id, project_id);
    assert!(recovered.check_integrity().unwrap().ok);
    assert!(recovered.node_count().unwrap() <= 2_000);
    assert_eq!(std::fs::read(&path).unwrap(), bytes);
    drop(recovered);
    Store::open(&dest, &OpenOptions::default()).unwrap();
}

/// A full disk is reported as `disk_full`, nothing is stored, and the same
/// commit lands once there is room.
#[test]
fn full_disk_is_reported_and_the_write_can_be_retried() {
    let dir = tempfile::tempdir().unwrap();
    let (mut store, path) = new_store(dir.path(), &OpenOptions::default());
    let actor = amber_falcon();
    let page = page(0);
    let board = artboard(&page, 0);
    write(
        &mut store,
        &actor,
        vec![up_page(&page), up_artboard(&board)],
    );
    let size = store.stats().unwrap().page_count * store.stats().unwrap().page_size;
    drop(store);

    let capped = OpenOptions {
        max_file_bytes: Some(size + 64 * 1024),
        ..OpenOptions::default()
    };
    let mut store = Store::open(&path, &capped).unwrap();
    let mut changes = Vec::new();
    for index in 0..400 {
        let mut item = node(&board.id, None, index, NodeKind::Text);
        item.name = "y".repeat(1_000);
        changes.push(up_node(&item));
    }
    let commit = build_commit(&store, &actor, changes, Vec::new());
    let error = store.commit(&commit).unwrap_err();
    assert_eq!(error.code(), ErrorCode::DiskFull, "{error}");
    assert!(error.protocol().details.next_action.is_some());
    assert!(
        store
            .receipt(&commit.receipt.operation_id)
            .unwrap()
            .is_none()
    );
    assert_eq!(store.node_count().unwrap(), 0);
    assert_eq!(store.project().unwrap().document_revision, 1);
    drop(store);

    let mut store = Store::open(&path, &OpenOptions::default()).unwrap();
    store.commit(&commit).unwrap();
    assert_eq!(store.node_count().unwrap(), 400);
    assert!(store.check_integrity().unwrap().ok);
}

/// Old checkpoints still resolve their fonts, tokens, components and images
/// after the live library changes and garbage collection runs.
#[test]
fn checkpoints_keep_old_library_content_after_changes() {
    let dir = tempfile::tempdir().unwrap();
    let (mut store, path) = new_store(dir.path(), &OpenOptions::default());
    let actor = cobalt_heron();
    let page = page(0);
    let board = artboard(&page, 0);
    let colors = collection();
    let brand = color_variable(&colors, "brand", "#2563eb");
    let card = component("Card", "export function Card() { return <div /> }");
    let image = bytes_of(1, 2048);
    let font = bytes_of(2, 3000);
    let restricted = bytes_of(3, 1000);
    let hero = asset(
        AssetKind::Image,
        "hero.png",
        &image,
        AssetLicense::Redistributable,
    );
    let inter = asset(
        AssetKind::Font,
        "Inter",
        &font,
        AssetLicense::Redistributable,
    );
    let brand_font = asset(
        AssetKind::Font,
        "Brand Sans",
        &restricted,
        AssetLicense::Restricted,
    );
    let mut picture = node(&board.id, None, 0, NodeKind::Image);
    picture.props.insert(
        PropKey::new("assetId"),
        PropValue::String(StringValue {
            value: hero.id.as_str().to_owned(),
        }),
    );
    write_with(
        &mut store,
        &actor,
        vec![
            up_page(&page),
            up_artboard(&board),
            up_collection(&colors),
            up_variable(&brand),
            up_component(&card),
            up_asset(&hero),
            up_asset(&inter),
            up_asset(&brand_font),
            up_node(&picture),
        ],
        vec![image.clone(), font.clone(), restricted.clone()],
    );

    // Restricted fonts are recorded but not embedded, and fall back.
    let fonts = store.fonts().unwrap();
    let brand_status = fonts.iter().find(|f| f.asset.id == brand_font.id).unwrap();
    assert!(brand_status.flagged && !brand_status.embedded);
    assert_eq!(
        brand_status.asset.fallback_family.as_deref(),
        Some("system-ui")
    );
    assert!(store.content(&brand_font.sha256).unwrap().is_none());
    let inter_status = fonts.iter().find(|f| f.asset.id == inter.id).unwrap();
    assert!(inter_status.embedded && !inter_status.flagged);
    assert_eq!(store.usages(hero.id.as_str()).unwrap().len(), 1);

    let saved = store
        .create_checkpoint(&NewCheckpoint {
            id: CheckpointId::generate(),
            name: "Launch".into(),
            note: "Before the rebrand".into(),
            author: actor.clone(),
            created_at: NOW.into(),
            automatic: false,
        })
        .unwrap();

    // Rebrand: new font file, new token value, new component, image gone.
    let font_v2 = bytes_of(9, 3500);
    let mut inter_v2 = inter.clone();
    inter_v2.sha256 = sha256_hex(&font_v2);
    inter_v2.bytes = font_v2.len() as u64;
    let mut brand_v2 = color_variable(&colors, "brand", "#dc2626");
    brand_v2.id = brand.id.clone();
    brand_v2.revision = 2;
    let mut card_v2 = card.clone();
    card_v2.tsx = "export function Card() { return <section /> }".into();
    card_v2.revision = 2;
    write_with(
        &mut store,
        &actor,
        vec![
            up_asset(&inter_v2),
            up_variable(&brand_v2),
            up_component(&card_v2),
            removed(Change::NodeRemoved, picture.id.as_str()),
            removed(Change::AssetRemoved, hero.id.as_str()),
        ],
        vec![font_v2.clone()],
    );
    // The old font file is not used by a live asset any more, but the
    // checkpoint keeps it and the image.
    assert_eq!(store.collect_garbage().unwrap(), 0);
    drop(store);

    let mut store = Store::open(&path, &OpenOptions::default()).unwrap();
    let live = store.library().unwrap();
    assert!(live.assets.iter().all(|a| a.id != hero.id));
    let old = store.load_checkpoint(&saved.id).unwrap();
    assert_eq!(old.checkpoint.note, "Before the rebrand");
    assert_eq!(old.library.variables, vec![brand]);
    assert_eq!(old.library.components, vec![card]);
    let old_inter = old
        .library
        .assets
        .iter()
        .find(|a| a.id == inter.id)
        .unwrap();
    assert_eq!(store.content(&old_inter.sha256).unwrap().unwrap(), font);
    let old_hero = old.library.assets.iter().find(|a| a.id == hero.id).unwrap();
    assert_eq!(store.content(&old_hero.sha256).unwrap().unwrap(), image);
    assert_eq!(old.artboards[0].nodes, vec![picture]);
    assert_eq!(store.content(&inter_v2.sha256).unwrap().unwrap(), font_v2);

    // Deleting the checkpoint lets the old font file and the image go.
    let freed = store.delete_checkpoint(&saved.id).unwrap();
    assert!(freed >= (image.len() + font.len()) as u64);
    assert!(store.content(&hero.sha256).unwrap().is_none());
    assert!(store.content(&inter.sha256).unwrap().is_none());
    assert!(store.content(&inter_v2.sha256).unwrap().is_some());
    assert!(store.check_integrity().unwrap().ok);
}

/// Every write keeps who made it: agent name, client, model and effort.
#[test]
fn history_keeps_agent_attribution() {
    let dir = tempfile::tempdir().unwrap();
    let (mut store, path) = new_store(dir.path(), &OpenOptions::default());
    let amber = amber_falcon();
    let cobalt = cobalt_heron();
    let page = page(0);
    let board = artboard(&page, 0);
    write(
        &mut store,
        &amber,
        vec![up_page(&page), up_artboard(&board)],
    );
    write(
        &mut store,
        &cobalt,
        vec![up_node(&node(&board.id, None, 0, NodeKind::Frame))],
    );
    write(
        &mut store,
        &amber,
        vec![up_node(&node(&board.id, None, 1, NodeKind::Frame))],
    );

    // Amber Falcon redeclares a lower effort: a new actor, the old one kept.
    let mut amber_low = amber.clone();
    amber_low.id = ActorId::generate();
    if let Some(info) = amber_low.agent.as_mut() {
        info.reasoning_effort = "low".into();
    }
    write(
        &mut store,
        &amber_low,
        vec![up_node(&node(&board.id, None, 2, NodeKind::Frame))],
    );
    drop(store);

    let store = Store::open(&path, &OpenOptions::default()).unwrap();
    assert_eq!(store.history(0, 100).unwrap().len(), 4);
    let amber_entries = store.history_by_actor(&amber.id, 10).unwrap();
    assert_eq!(amber_entries.len(), 2);
    assert!(amber_entries[0].sequence > amber_entries[1].sequence);
    assert_eq!(store.history_by_actor(&cobalt.id, 10).unwrap().len(), 1);
    let stored = store.actor(&amber.id).unwrap().unwrap();
    assert_eq!(stored, amber);
    let info = stored.agent.unwrap();
    assert_eq!(stored.display_name, "Amber Falcon");
    assert_eq!(info.client_kind, ClientKind::Codex);
    assert_eq!(info.model, "gpt-6.3-astra");
    assert_eq!(info.reasoning_effort, "high");
    let cobalt_info = store.actor(&cobalt.id).unwrap().unwrap().agent.unwrap();
    assert_eq!(cobalt_info.client_kind, ClientKind::ClaudeCode);
    assert_eq!(cobalt_info.model, "claude-sonnet-4-5");
    assert_eq!(cobalt_info.reasoning_effort, "medium");
    let low = store.actor(&amber_low.id).unwrap().unwrap();
    assert_eq!(low.agent.unwrap().reasoning_effort, "low");
}

#[test]
fn read_only_open_reads_the_cover_and_last_edit_while_the_writer_works() {
    let dir = tempfile::tempdir().unwrap();
    let (mut store, path) = new_store(dir.path(), &OpenOptions::default());
    let amber = amber_falcon();
    let runtime = Actor {
        id: ActorId::generate(),
        kind: ActorKind::System,
        display_name: "Delight".into(),
        color: "#6b6862".into(),
        agent: None,
    };
    let empty = page(0);
    let first = page(1);
    let mut right = artboard(&first, 0);
    right.x = 900.0;
    right.y = 0.0;
    let mut lower = artboard(&first, 1);
    lower.x = -400.0;
    lower.y = 1200.0;
    let mut cover = artboard(&first, 2);
    cover.x = 0.0;
    cover.y = 0.0;
    write(
        &mut store,
        &amber,
        vec![
            up_page(&empty),
            up_page(&first),
            up_artboard(&right),
            up_artboard(&lower),
            up_artboard(&cover),
        ],
    );
    write(
        &mut store,
        &runtime,
        vec![up_node(&node(&cover.id, None, 0, NodeKind::Frame))],
    );

    let reader = Store::open_read_only(&path, Duration::from_secs(2)).unwrap();
    assert_eq!(reader.cover_artboard().unwrap().unwrap().id, cover.id);
    assert_eq!(reader.page_and_artboard_counts().unwrap(), (2, 3));
    let last = reader.last_edit().unwrap().unwrap();
    assert_eq!(
        last.actor.id, amber.id,
        "the runtime's own entry is skipped"
    );
    assert_eq!(reader.artboard_nodes(&cover.id).unwrap().len(), 1);

    // The writer keeps going while the reader is open, and the reader sees
    // each commit.
    let cobalt = cobalt_heron();
    write(
        &mut store,
        &cobalt,
        vec![up_node(&node(&cover.id, None, 1, NodeKind::Frame))],
    );
    assert_eq!(reader.last_edit().unwrap().unwrap().actor.id, cobalt.id);
    assert_eq!(
        reader.project().unwrap().document_revision,
        store.project().unwrap().document_revision
    );
    drop(reader);
    drop(store);

    // A file with nothing on it yet has no cover and no last edit.
    let blank = dir.path().join("blank.delight");
    drop(Store::create(&blank, &project(), &OpenOptions::default()).unwrap());
    let reader = Store::open_read_only(&blank, Duration::from_secs(2)).unwrap();
    assert!(reader.cover_artboard().unwrap().is_none());
    assert!(reader.last_edit().unwrap().is_none());

    // A missing file is refused, and nothing is created in its place.
    let gone = dir.path().join("gone.delight");
    let error = Store::open_read_only(&gone, Duration::from_secs(2)).unwrap_err();
    assert_eq!(error.code(), ErrorCode::NotFound);
    assert!(!gone.exists());
}

/// Commit latency with `synchronous=FULL` and `synchronous=NORMAL`.
#[test]
fn commit_latency_under_both_durability_settings() {
    for synchronous in [Synchronous::Full, Synchronous::Normal] {
        let dir = tempfile::tempdir().unwrap();
        let options = OpenOptions {
            synchronous,
            ..OpenOptions::default()
        };
        let (mut store, _) = new_store(dir.path(), &options);
        let actor = amber_falcon();
        let page = page(0);
        let board = artboard(&page, 0);
        write(
            &mut store,
            &actor,
            vec![up_page(&page), up_artboard(&board)],
        );
        let mut times = Vec::new();
        for index in 0..300 {
            let mut item = node(&board.id, None, index, NodeKind::Frame);
            item.props.insert(
                PropKey::new("width"),
                serde_json::from_value(json!({ "kind": "number", "value": 320, "unit": "px" }))
                    .unwrap(),
            );
            let commit = build_commit(&store, &actor, vec![up_node(&item)], Vec::new());
            let started = Instant::now();
            store.commit(&commit).unwrap();
            times.push(started.elapsed());
        }
        times.sort();
        println!(
            "MEASURE commit latency, synchronous={synchronous:?}, 300 one-node commits: p50 {:.3} ms, p95 {:.3} ms, max {:.3} ms",
            ms(percentile(&times, 50)),
            ms(percentile(&times, 95)),
            ms(*times.last().unwrap())
        );
        assert!(percentile(&times, 95) < Duration::from_secs(2));
    }
}

/// Where a variable or component is used, and what removing things cascades to.
#[test]
fn reference_lookups_and_cascading_removal() {
    let dir = tempfile::tempdir().unwrap();
    let (mut store, _) = new_store(dir.path(), &OpenOptions::default());
    let actor = amber_falcon();
    let page = page(0);
    let board = artboard(&page, 0);
    let colors = collection();
    let base = color_variable(&colors, "blue-600", "#2563eb");
    let primary = alias_variable(&colors, "primary", &base);
    let badge = component("Badge", "export function Badge() { return <span /> }");
    let mut card: ComponentDefinition = serde_json::from_value(json!({
        "id": ComponentId::generate(),
        "name": "Card",
        "source": { "localRevision": 1 },
        "slots": [{ "name": "footer", "allowedComponents": [badge.id] }],
        "tsx": "export function Card() { return <div /> }",
        "overrideRules": {},
        "revision": 1,
    }))
    .unwrap();
    card.description = "A card".into();
    let mut frame = node(&board.id, None, 0, NodeKind::Frame);
    frame.props.insert(
        PropKey::new("fill"),
        PropValue::Token(TokenRef {
            variable_id: primary.id.clone(),
        }),
    );
    let mut instance = node(&board.id, Some(&frame.id), 0, NodeKind::Instance);
    instance.instance = Some(InstanceData {
        component_id: badge.id.clone(),
        variants: BTreeMap::new(),
        props: BTreeMap::new(),
    });
    let child = node(&board.id, Some(&instance.id), 0, NodeKind::Text);
    write(
        &mut store,
        &actor,
        vec![
            up_page(&page),
            up_artboard(&board),
            up_collection(&colors),
            up_variable(&base),
            up_variable(&primary),
            up_component(&badge),
            up_component(&card),
            up_node(&frame),
            up_node(&instance),
            up_node(&child),
        ],
    );

    let base_users = store.variable_usages(&base.id).unwrap();
    assert_eq!(base_users.len(), 1);
    assert_eq!(base_users[0].kind, UsageKind::Variable);
    assert_eq!(base_users[0].id, primary.id.as_str());
    let primary_users = store.variable_usages(&primary.id).unwrap();
    assert_eq!(primary_users.len(), 1);
    assert_eq!(primary_users[0].kind, UsageKind::Node);
    assert_eq!(primary_users[0].artboard_id.as_ref(), Some(&board.id));
    let badge_users = store.component_usages(&badge.id).unwrap();
    let kinds: BTreeSet<_> = badge_users
        .iter()
        .map(|u| format!("{:?}", u.kind))
        .collect();
    assert_eq!(
        kinds,
        BTreeSet::from(["Component".to_owned(), "Node".to_owned()])
    );
    assert_eq!(store.instance_count(&badge.id).unwrap(), 1);
    // The card's slot also names the badge, but a slot is not an instance.
    assert_eq!(
        store.instance_counts().unwrap(),
        BTreeMap::from([(badge.id.clone(), 1)])
    );

    let map = store.project_map().unwrap();
    assert_eq!(map.pages, vec![page.clone()]);
    assert_eq!(map.artboards, vec![board.clone()]);
    let outline = store.page_outline(&page.id).unwrap();
    assert_eq!(outline.artboards.len(), 1);
    assert_eq!(
        store.page_outline(&PageId::generate()).unwrap_err().code(),
        ErrorCode::NotFound
    );

    // Removing the frame removes its subtree and its references.
    write(
        &mut store,
        &actor,
        vec![removed(Change::NodeRemoved, frame.id.as_str())],
    );
    assert_eq!(store.node_count().unwrap(), 0);
    assert_eq!(store.instance_count(&badge.id).unwrap(), 0);
    assert!(store.instance_counts().unwrap().is_empty());
    assert!(store.variable_usages(&primary.id).unwrap().is_empty());

    // Removing the collection removes its variables.
    write(
        &mut store,
        &actor,
        vec![removed(Change::CollectionRemoved, colors.id.as_str())],
    );
    let library = store.library().unwrap();
    assert!(library.collections.is_empty() && library.variables.is_empty());
    assert!(store.variable_usages(&base.id).unwrap().is_empty());

    // Removing the page removes its artboards and their nodes.
    write(
        &mut store,
        &actor,
        vec![up_node(&node(&board.id, None, 0, NodeKind::Frame))],
    );
    write(
        &mut store,
        &actor,
        vec![removed(Change::PageRemoved, page.id.as_str())],
    );
    assert!(store.pages().unwrap().is_empty());
    assert!(store.artboard(&board.id).unwrap().is_none());
    assert_eq!(store.node_count().unwrap(), 0);
    assert!(store.check_integrity().unwrap().ok);
}

#[test]
fn exceptions_and_receipt_replay() {
    let dir = tempfile::tempdir().unwrap();
    let (mut store, _) = new_store(dir.path(), &OpenOptions::default());
    let actor = cobalt_heron();
    let page = page(0);
    let board = artboard(&page, 0);
    let exception = PolicyException {
        id: ExceptionId::generate(),
        rule: "no-raw-colors".into(),
        scope: ExceptionScope {
            artboard_id: Some(board.id.clone()),
            ..ExceptionScope::default()
        },
        reason: "Brand illustration".into(),
        actor_id: actor.id.clone(),
        revision: 1,
        created_at: NOW.into(),
    };
    let commit = build_commit(
        &store,
        &actor,
        vec![
            up_page(&page),
            up_artboard(&board),
            Change::ExceptionUpserted(ExceptionChanged {
                exception: exception.clone(),
            }),
        ],
        Vec::new(),
    );
    store.commit(&commit).unwrap();
    assert_eq!(store.exceptions().unwrap(), vec![exception.clone()]);

    // A retry looks the receipt up and returns the stored result.
    let replay = store
        .receipt(&commit.receipt.operation_id)
        .unwrap()
        .unwrap();
    assert_eq!(replay.result, commit.receipt.result);
    assert_eq!(replay.request_hash, commit.receipt.request_hash);

    let remove = build_commit(
        &store,
        &actor,
        vec![removed(Change::ExceptionRemoved, exception.id.as_str())],
        Vec::new(),
    );
    store.commit(&remove).unwrap();
    assert!(store.exceptions().unwrap().is_empty());
}

#[test]
fn stats_track_file_log_and_disk() {
    let dir = tempfile::tempdir().unwrap();
    let (mut store, _) = new_store(dir.path(), &OpenOptions::default());
    let actor = amber_falcon();
    let page = page(0);
    let board = artboard(&page, 0);
    let mut changes = vec![up_page(&page), up_artboard(&board)];
    for index in 0..200 {
        changes.push(up_node(&node(&board.id, None, index, NodeKind::Frame)));
    }
    write(&mut store, &actor, changes);
    let stats = store.stats().unwrap();
    println!("stats: {stats:?}");
    assert!(stats.page_size > 0 && stats.page_count > 0);
    assert!(stats.file_bytes > 0 || stats.wal_bytes > 0);
    #[cfg(unix)]
    assert!(stats.disk_free_bytes.unwrap() > 0);
}

#[test]
fn prototype_links_are_indexed_and_outlive_their_targets() {
    use delight_protocol::{Action, Flow, Interaction, Navigate, TargetNode, Trigger};

    let dir = tempfile::tempdir().unwrap();
    let (mut store, _) = new_store(dir.path(), &OpenOptions::default());
    let actor = amber_falcon();
    let page = page(0);
    let mut cart = artboard(&page, 0);
    cart.flow = Some(Flow {
        name: "Checkout".into(),
        description: String::new(),
    });
    let receipt = artboard(&page, 1);
    let hint = node(&cart.id, None, 1, NodeKind::Text);
    let mut pay = node(&cart.id, None, 0, NodeKind::Frame);
    pay.interactions = vec![
        Interaction {
            trigger: Trigger::Click,
            action: Action::Navigate(Navigate {
                artboard_id: receipt.id.clone(),
                transition: None,
            }),
            intent: None,
        },
        Interaction {
            trigger: Trigger::WhileHovering,
            action: Action::Show(TargetNode {
                node_id: hint.id.clone(),
            }),
            intent: None,
        },
    ];
    write(
        &mut store,
        &actor,
        vec![
            up_page(&page),
            up_artboard(&cart),
            up_artboard(&receipt),
            up_node(&hint),
            up_node(&pay),
        ],
    );

    assert_eq!(
        store.prototype_links_to(receipt.id.as_str()).unwrap(),
        vec![pay.id.clone()]
    );
    assert_eq!(
        store.prototype_links_to(hint.id.as_str()).unwrap(),
        vec![pay.id.clone()]
    );
    // Prototype links are not library usages of anything.
    assert!(store.instance_counts().unwrap().is_empty());
    let outline = store.page_outline(&page.id).unwrap();
    let flows: Vec<_> = outline
        .artboards
        .iter()
        .filter_map(|summary| summary.flow.as_ref().map(|flow| flow.name.clone()))
        .collect();
    assert_eq!(flows, vec!["Checkout".to_owned()]);
    assert_eq!(
        store.node(&pay.id).unwrap().unwrap().interactions,
        pay.interactions
    );

    // A deleted screen still finds the link that pointed at it.
    write(
        &mut store,
        &actor,
        vec![removed(Change::ArtboardRemoved, receipt.id.as_str())],
    );
    assert_eq!(
        store.prototype_links_to(receipt.id.as_str()).unwrap(),
        vec![pay.id.clone()]
    );

    // Clearing the links, or deleting the layer, drops them.
    pay.interactions.truncate(1);
    write(&mut store, &actor, vec![up_node(&pay)]);
    assert!(
        store
            .prototype_links_to(hint.id.as_str())
            .unwrap()
            .is_empty()
    );
    write(
        &mut store,
        &actor,
        vec![removed(Change::NodeRemoved, pay.id.as_str())],
    );
    assert!(
        store
            .prototype_links_to(receipt.id.as_str())
            .unwrap()
            .is_empty()
    );
}
