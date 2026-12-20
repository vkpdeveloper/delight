//! Acceptance tests for the sync hub (W1-07), against an in-memory project.

mod support;

use delight_protocol::sync::{
    Activity, ArtboardScope, Change, CursorNode, CursorPoint, CursorTarget, NodeChanged,
    PresenceUpdate, ProjectScope, ResyncReason, ServerMessage, Snapshot, Subscription, SyncLimits,
};
use delight_protocol::{
    ActorId, ArtboardId, ClientKind, ErrorCode, Node, NodeId, NodeKind, OperationId, ProjectId,
    SubscriptionId, agent_color, agent_display_name,
};
use delight_sync::{
    Commit, Connection, Hub, HubConfig, ManualClock, SnapshotSource, default_limits,
};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::{Duration, Instant};
use support::{MemoryProject, View, Viewer, agent, amber_falcon, cobalt_heron, person};

const START_MS: u64 = 1_797_496_265_000;

fn manual_hub(project: &Arc<MemoryProject>, config: HubConfig) -> (Hub, ManualClock) {
    let clock = ManualClock::new(START_MS);
    let source: Arc<dyn SnapshotSource> = project.clone();
    let hub = Hub::with_config(source, config, Arc::new(clock.clone()));
    (hub, clock)
}

fn outline(project_id: &ProjectId) -> Subscription {
    Subscription::Outline(ProjectScope {
        project_id: project_id.clone(),
    })
}

fn presence(project_id: &ProjectId) -> Subscription {
    Subscription::Presence(ProjectScope {
        project_id: project_id.clone(),
    })
}

fn artboard(project_id: &ProjectId, artboard_id: &ArtboardId) -> Subscription {
    Subscription::Artboard(ArtboardScope {
        project_id: project_id.clone(),
        artboard_id: artboard_id.clone(),
    })
}

fn subscribe_all(
    connection: &Connection,
    project_id: &ProjectId,
    artboards: &[ArtboardId],
) -> Vec<SubscriptionId> {
    let mut ids = vec![
        connection.subscribe("outline", outline(project_id)),
        connection.subscribe("presence", presence(project_id)),
    ];
    for (index, artboard_id) in artboards.iter().enumerate() {
        ids.push(connection.subscribe(
            format!("artboard-{index}"),
            artboard(project_id, artboard_id),
        ));
    }
    ids
}

fn drain(connection: &Connection, viewer: &mut Viewer) {
    while let Some(message) = connection.try_recv() {
        viewer.handle(message);
    }
}

/// What a fresh read of the same scope shows, for a view built from an
/// outline or artboard subscription. `None` for presence views.
fn fresh_view(project: &MemoryProject, view: &View) -> Option<View> {
    let project_id = project.project_id();
    let subscription = if view.project.is_some() {
        outline(&project_id)
    } else {
        let artboard_record = view.artboards.values().next()?;
        artboard(&project_id, &artboard_record.id)
    };
    let read = project.read(&subscription).expect("fresh read");
    Some(View::from_snapshot(&read.snapshot))
}

fn assert_views_match(project: &MemoryProject, viewer: &Viewer) {
    assert!(viewer.gaps.is_empty(), "sequence gaps: {:?}", viewer.gaps);
    for (sub_id, view) in &viewer.views {
        if let Some(expected) = fresh_view(project, view) {
            assert_eq!(
                view, &expected,
                "view of {sub_id} differs from a fresh read"
            );
        }
    }
}

fn patches_for<'a>(
    viewer: &'a Viewer,
    sub_id: &SubscriptionId,
) -> Vec<&'a delight_protocol::sync::Patch> {
    viewer
        .messages
        .iter()
        .filter_map(|message| match message {
            ServerMessage::Patch(patch) if &patch.subscription_id == sub_id => Some(patch.as_ref()),
            _ => None,
        })
        .collect()
}

fn text_node(artboard_id: &ArtboardId, name: &str, revision: u64) -> Node {
    Node {
        id: NodeId::generate(),
        artboard_id: artboard_id.clone(),
        parent_id: None,
        order: "z0".to_owned(),
        kind: NodeKind::Text,
        name: name.to_owned(),
        visible: true,
        locked: false,
        props: BTreeMap::new(),
        instance: None,
        slot: None,
        last_edited_by: None,
        last_edited_revision: revision,
        interactions: Vec::new(),
    }
}

#[test]
fn subscribed_then_gap_free_patches_that_match_a_fresh_read() {
    let project = MemoryProject::new(2);
    let (hub, clock) = manual_hub(&project, HubConfig::default());
    let project_id = project.project_id();
    let artboards = project.artboard_ids();
    let agent = amber_falcon();
    let connection = hub.connect(person("Maya Chen"));
    let subs = subscribe_all(&connection, &project_id, &artboards);
    let mut viewer = Viewer::default();
    drain(&connection, &mut viewer);
    assert_eq!(
        viewer
            .messages
            .iter()
            .filter(|message| matches!(message, ServerMessage::Subscribed(_)))
            .count(),
        subs.len()
    );

    let mut nodes = Vec::new();
    for round in 0..5 {
        for artboard_id in &artboards {
            nodes.push(project.write_node(&hub, &agent, artboard_id, None, "Adding rows"));
        }
        if round == 2 {
            project.delete_node(&hub, &agent, &nodes[0]);
        }
        clock.advance(16);
        hub.tick();
        drain(&connection, &mut viewer);
    }
    assert_views_match(&project, &viewer);
    // One patch per frame, plus one for the delete that followed a write
    // to the same artboard in the third frame.
    let artboard_patches = patches_for(&viewer, &subs[2]);
    assert_eq!(artboard_patches.len(), 6);
    assert!(
        artboard_patches
            .iter()
            .enumerate()
            .all(|(index, patch)| patch.seq == index as u64 + 1)
    );
}

#[test]
fn changes_to_one_record_within_a_frame_are_coalesced() {
    let project = MemoryProject::new(1);
    let (hub, _clock) = manual_hub(&project, HubConfig::default());
    let project_id = project.project_id();
    let artboard_id = project.artboard_ids()[0].clone();
    let agent = cobalt_heron();
    let connection = hub.connect(person("Maya Chen"));
    let sub = connection.subscribe("ab", artboard(&project_id, &artboard_id));
    let mut viewer = Viewer::default();
    drain(&connection, &mut viewer);

    let node = project.write_node(&hub, &agent, &artboard_id, None, "First");
    project.write_node(&hub, &agent, &artboard_id, Some(&node), "Second");
    project.write_node(&hub, &agent, &artboard_id, Some(&node), "Third");
    hub.tick();
    drain(&connection, &mut viewer);

    let patches = patches_for(&viewer, &sub);
    assert_eq!(patches.len(), 1, "three writes to one node in one frame");
    assert_eq!(patches[0].seq, 1);
    assert_eq!(
        patches[0].changes.len(),
        2,
        "the node and its artboard, once each"
    );
    assert!(patches[0].changes.iter().any(|change| matches!(
        change,
        Change::NodeUpserted(changed) if changed.node.name.starts_with("Third")
    )));
    assert_views_match(&project, &viewer);
}

#[test]
fn a_viewer_that_stops_reading_for_ten_seconds_resyncs_to_a_fresh_read() {
    let project = MemoryProject::new(1);
    let (hub, clock) = manual_hub(&project, HubConfig::default());
    let project_id = project.project_id();
    let artboard_id = project.artboard_ids()[0].clone();
    let agent = amber_falcon();
    let connection = hub.connect(person("Maya Chen"));
    let sub = connection.subscribe("ab", artboard(&project_id, &artboard_id));
    let mut viewer = Viewer::default();
    drain(&connection, &mut viewer);

    // The viewer stops reading while an agent writes ten times a second.
    for _ in 0..110 {
        project.write_node(&hub, &agent, &artboard_id, None, "Adding rows");
        clock.advance(100);
        hub.tick();
    }
    assert_eq!(connection.queued(), 1, "only the resync notice is left");
    drain(&connection, &mut viewer);
    assert_eq!(viewer.resyncs, vec![sub.clone()]);
    assert!(viewer.messages.iter().any(|message| matches!(
        message,
        ServerMessage::ResyncRequired(required) if required.reason == ResyncReason::Behind
    )));

    connection.resync(&sub);
    let before = viewer.messages.len();
    drain(&connection, &mut viewer);
    let ServerMessage::Subscribed(fresh) = &viewer.messages[before] else {
        panic!(
            "expected a fresh snapshot, got {:?}",
            viewer.messages[before]
        );
    };
    let read = project
        .read(&artboard(&project_id, &artboard_id))
        .expect("fresh read");
    assert_eq!(fresh.snapshot, read.snapshot);
    let fresh_seq = fresh.seq;

    // Patches continue from the fresh snapshot without a gap.
    project.write_node(&hub, &agent, &artboard_id, None, "Adding rows");
    hub.tick();
    drain(&connection, &mut viewer);
    let last = patches_for(&viewer, &sub);
    assert_eq!(last.last().map(|patch| patch.seq), Some(fresh_seq + 1));
    assert_views_match(&project, &viewer);
}

#[test]
fn a_full_queue_marks_only_that_subscription_behind() {
    let project = MemoryProject::new(1);
    let config = HubConfig {
        limits: SyncLimits {
            max_queued_patches: 8,
            ..default_limits()
        },
        ..HubConfig::default()
    };
    let (hub, clock) = manual_hub(&project, config);
    let project_id = project.project_id();
    let artboard_id = project.artboard_ids()[0].clone();
    let agent = amber_falcon();
    let slow = hub.connect(person("Slow Viewer"));
    let slow_sub = slow.subscribe("ab", artboard(&project_id, &artboard_id));
    let reader = hub.connect(person("Quick Viewer"));
    let reader_sub = reader.subscribe("ab", artboard(&project_id, &artboard_id));
    let mut slow_viewer = Viewer::default();
    let mut reader_viewer = Viewer::default();
    drain(&slow, &mut slow_viewer);
    drain(&reader, &mut reader_viewer);

    for _ in 0..20 {
        project.write_node(&hub, &agent, &artboard_id, None, "Adding rows");
        clock.advance(16);
        hub.tick();
        drain(&reader, &mut reader_viewer);
        assert!(slow.queued() <= 9, "queue stays bounded: {}", slow.queued());
    }
    drain(&slow, &mut slow_viewer);
    assert_eq!(slow_viewer.resyncs, vec![slow_sub]);
    assert_eq!(patches_for(&slow_viewer, &slow_viewer.resyncs[0]).len(), 0);
    assert_eq!(patches_for(&reader_viewer, &reader_sub).len(), 20);
    assert_views_match(&project, &reader_viewer);
}

#[test]
fn a_slow_viewer_does_not_delay_writes() {
    let project = MemoryProject::new(1);
    let source: Arc<dyn SnapshotSource> = project.clone();
    let hub = Hub::new(source);
    let project_id = project.project_id();
    let artboard_id = project.artboard_ids()[0].clone();
    let agent = amber_falcon();
    let stalled = hub.connect(person("Stalled Viewer"));
    stalled.subscribe("ab", artboard(&project_id, &artboard_id));
    stalled.subscribe("presence", presence(&project_id));
    let reader = hub.connect(person("Quick Viewer"));
    reader.subscribe("ab", artboard(&project_id, &artboard_id));
    let mut reader_viewer = Viewer::default();

    let mut durations = Vec::with_capacity(3000);
    for index in 0..3000 {
        let start = Instant::now();
        project.write_node(&hub, &agent, &artboard_id, None, "Adding rows");
        durations.push(start.elapsed());
        if index % 4 == 0 {
            hub.tick();
            drain(&reader, &mut reader_viewer);
        }
    }
    hub.tick();
    drain(&reader, &mut reader_viewer);
    durations.sort();
    let p99 = durations[durations.len() * 99 / 100];
    let max_queued = hub.limits().max_queued_patches as usize;
    assert!(
        stalled.queued() <= 2 * max_queued + 2,
        "the stalled viewer's queue stays bounded: {}",
        stalled.queued()
    );
    assert!(p99 < Duration::from_millis(5), "write p99 {p99:?}");
    assert_views_match(&project, &reader_viewer);
}

#[test]
fn an_agent_write_moves_its_presence_before_the_patch_arrives() {
    let project = MemoryProject::new(1);
    let (hub, clock) = manual_hub(&project, HubConfig::default());
    let project_id = project.project_id();
    let artboard_id = project.artboard_ids()[0].clone();
    let agent = amber_falcon();

    let connections: Vec<Connection> = (0..3)
        .map(|index| hub.connect(person(&format!("Viewer {index}"))))
        .collect();
    let mut artboard_subs = Vec::new();
    for (index, connection) in connections.iter().enumerate() {
        connection.subscribe("presence", presence(&project_id));
        if index < 2 {
            artboard_subs.push(connection.subscribe("ab", artboard(&project_id, &artboard_id)));
        }
    }
    let mut viewers: Vec<Viewer> = connections.iter().map(|_| Viewer::default()).collect();
    for (connection, viewer) in connections.iter().zip(&mut viewers) {
        drain(connection, viewer);
    }

    for label in ["Adding payment method card", "Adding billing history"] {
        let starts: Vec<usize> = viewers.iter().map(|viewer| viewer.messages.len()).collect();
        let node = project.write_node(&hub, &agent, &artboard_id, None, label);
        clock.advance(16);
        hub.tick();
        let cursor = CursorTarget::Node(CursorNode {
            artboard_id: artboard_id.clone(),
            node_id: node,
        });
        for (index, (connection, viewer)) in connections.iter().zip(&mut viewers).enumerate() {
            drain(connection, viewer);
            let fresh = &viewer.messages[starts[index]..];
            let presence_at = fresh
                .iter()
                .position(|message| matches!(
                    message,
                    ServerMessage::PresenceUpserted(upserted) if upserted.state.actor.id == agent.id
                ))
                .expect("every presence subscriber gets the agent's presence");
            let ServerMessage::PresenceUpserted(upserted) = &fresh[presence_at] else {
                unreachable!();
            };
            let state = &upserted.state;
            assert_eq!(state.activity, Activity::Writing);
            assert_eq!(state.label.as_deref(), Some(label));
            assert_eq!(state.cursor.as_ref(), Some(&cursor));
            assert_eq!(state.artboard_id.as_ref(), Some(&artboard_id));
            assert_eq!(state.page_id, Some(project.page_id()));
            assert_eq!(state.actor, agent);

            if index < 2 {
                let patch_at = fresh
                    .iter()
                    .position(|message| matches!(
                        message,
                        ServerMessage::Patch(patch) if patch.subscription_id == artboard_subs[index]
                    ))
                    .expect("the artboard patch");
                assert!(presence_at < patch_at, "presence leads the patch");
                let ServerMessage::Patch(patch) = &fresh[patch_at] else {
                    unreachable!();
                };
                assert_eq!(patch.cursor.as_ref(), Some(&cursor));
                assert_eq!(patch.actor_id.as_ref(), Some(&agent.id));
            }
        }
    }
}

#[test]
fn codex_and_claude_code_presence_carry_their_client_name_and_color() {
    let project = MemoryProject::new(1);
    let (hub, _clock) = manual_hub(&project, HubConfig::default());
    let project_id = project.project_id();
    let artboard_id = project.artboard_ids()[0].clone();
    let codex = amber_falcon();
    let claude = cobalt_heron();
    project.write_node(&hub, &codex, &artboard_id, None, "Adding a table");
    project.write_node(&hub, &claude, &artboard_id, None, "Adding a chart");

    let connection = hub.connect(person("Maya Chen"));
    connection.subscribe("presence", presence(&project_id));
    let mut viewer = Viewer::default();
    drain(&connection, &mut viewer);
    let Some(ServerMessage::Subscribed(subscribed)) = viewer.messages.first() else {
        panic!("expected the presence snapshot");
    };
    let Snapshot::Presence(snapshot) = &subscribed.snapshot else {
        panic!("expected a presence snapshot");
    };
    assert_eq!(snapshot.presence.len(), 2);
    let kinds: BTreeSet<String> = snapshot
        .presence
        .iter()
        .map(|state| {
            let info = state.actor.agent.as_ref().expect("agent info");
            format!(
                "{:?} {} {} {}",
                info.client_kind, state.actor.display_name, info.model, info.reasoning_effort
            )
        })
        .collect();
    assert!(kinds.contains("Codex Amber Falcon gpt-6.3-astra high"));
    assert!(kinds.contains("ClaudeCode Cobalt Heron claude-sonnet-4-5 medium"));
    let colors: BTreeSet<&str> = snapshot
        .presence
        .iter()
        .map(|state| state.actor.color.as_str())
        .collect();
    assert_eq!(colors.len(), 2);
    let client_kinds: BTreeSet<String> = hub
        .presence(&project_id)
        .iter()
        .filter_map(|state| state.actor.agent.as_ref())
        .map(|info| format!("{:?}", info.client_kind))
        .collect();
    assert_eq!(
        client_kinds,
        [
            format!("{:?}", ClientKind::Codex),
            format!("{:?}", ClientKind::ClaudeCode)
        ]
        .into_iter()
        .collect::<BTreeSet<_>>()
    );
}

#[test]
fn presence_vanishes_on_disconnect_and_after_the_timeout() {
    let project = MemoryProject::new(1);
    let (hub, clock) = manual_hub(&project, HubConfig::default());
    let project_id = project.project_id();
    let artboard_id = project.artboard_ids()[0].clone();
    let watcher = hub.connect(person("Watcher"));
    watcher.subscribe("presence", presence(&project_id));
    let mut viewer = Viewer::default();
    drain(&watcher, &mut viewer);

    let removed = |viewer: &Viewer, actor_id: &ActorId| {
        viewer.messages.iter().any(|message| {
            matches!(
                message,
                ServerMessage::PresenceRemoved(removed) if &removed.actor_id == actor_id
            )
        })
    };

    // A person leaves: their presence goes at once.
    let maya = hub.connect(person("Maya Chen"));
    let maya_id = maya.actor().id.clone();
    maya.set_presence(
        &project_id,
        PresenceUpdate {
            page_id: Some(project.page_id()),
            artboard_id: Some(artboard_id.clone()),
            cursor: Some(CursorTarget::Point(CursorPoint {
                artboard_id: artboard_id.clone(),
                x: 10.0,
                y: 20.0,
            })),
            selection: Vec::new(),
            following: None,
        },
    );
    drain(&watcher, &mut viewer);
    assert_eq!(hub.presence(&project_id).len(), 1);
    drop(maya);
    drain(&watcher, &mut viewer);
    assert!(removed(&viewer, &maya_id));
    assert!(hub.presence(&project_id).is_empty());

    // An agent that stops working expires after the timeout.
    let codex = amber_falcon();
    project.write_node(&hub, &codex, &artboard_id, None, "Adding a table");
    // The watcher keeps reading, so it is never a stalled reader.
    drain(&watcher, &mut viewer);
    let ttl = u64::from(hub.limits().presence_ttl_ms);
    clock.advance(ttl - 1);
    hub.tick();
    drain(&watcher, &mut viewer);
    assert!(!removed(&viewer, &codex.id));
    clock.advance(1);
    hub.tick();
    drain(&watcher, &mut viewer);
    assert!(removed(&viewer, &codex.id));

    // An agent whose session ends goes at once.
    let claude = cobalt_heron();
    project.write_node(&hub, &claude, &artboard_id, None, "Adding a chart");
    hub.agent_disconnected(&claude.id);
    drain(&watcher, &mut viewer);
    assert!(removed(&viewer, &claude.id));
    assert!(hub.presence(&project_id).is_empty());
}

#[test]
fn presence_updates_are_throttled_per_actor() {
    let project = MemoryProject::new(1);
    let (hub, clock) = manual_hub(&project, HubConfig::default());
    let project_id = project.project_id();
    let artboard_id = project.artboard_ids()[0].clone();
    let watcher = hub.connect(person("Watcher"));
    watcher.subscribe("presence", presence(&project_id));
    let mut viewer = Viewer::default();
    drain(&watcher, &mut viewer);

    let maya = hub.connect(person("Maya Chen"));
    for step in 0..10 {
        maya.set_presence(
            &project_id,
            PresenceUpdate {
                page_id: None,
                artboard_id: Some(artboard_id.clone()),
                cursor: Some(CursorTarget::Point(CursorPoint {
                    artboard_id: artboard_id.clone(),
                    x: f64::from(step),
                    y: 0.0,
                })),
                selection: Vec::new(),
                following: None,
            },
        );
        clock.advance(4);
        hub.tick();
    }
    let upserts = |viewer: &Viewer| -> Vec<f64> {
        viewer
            .messages
            .iter()
            .filter_map(|message| match message {
                ServerMessage::PresenceUpserted(upserted) => match &upserted.state.cursor {
                    Some(CursorTarget::Point(point)) => Some(point.x),
                    _ => None,
                },
                _ => None,
            })
            .collect()
    };
    drain(&watcher, &mut viewer);
    assert_eq!(upserts(&viewer), vec![0.0]);
    clock.advance(10);
    hub.tick();
    drain(&watcher, &mut viewer);
    assert_eq!(
        upserts(&viewer),
        vec![0.0, 9.0],
        "the latest update follows"
    );
}

#[test]
fn a_restore_ends_subscriptions_and_drops_old_patches() {
    let project = MemoryProject::new(1);
    let (hub, _clock) = manual_hub(&project, HubConfig::default());
    let project_id = project.project_id();
    let artboard_id = project.artboard_ids()[0].clone();
    let agent = amber_falcon();
    let connection = hub.connect(person("Maya Chen"));
    subscribe_all(&connection, &project_id, std::slice::from_ref(&artboard_id));
    let mut viewer = Viewer::default();
    drain(&connection, &mut viewer);
    let old_generation = project.generation();

    project.write_node(&hub, &agent, &artboard_id, None, "Adding rows");
    let generation = project.restore();
    hub.generation_changed(&project_id, generation, None, agent.id.clone());
    hub.tick();
    let before = viewer.messages.len();
    drain(&connection, &mut viewer);
    let fresh = &viewer.messages[before..];
    assert!(
        !fresh
            .iter()
            .any(|message| matches!(message, ServerMessage::Patch(_)))
    );
    let notices: Vec<_> = fresh
        .iter()
        .filter_map(|message| match message {
            ServerMessage::GenerationChanged(changed) => Some(changed.generation),
            _ => None,
        })
        .collect();
    assert_eq!(notices, vec![generation]);
    assert_eq!(hub.stats().subscriptions, 0);

    // The client resubscribes; a late commit from the old generation is dropped.
    let sub = connection.subscribe("ab", artboard(&project_id, &artboard_id));
    let node = text_node(&artboard_id, "Stale", 99);
    hub.publish(
        Commit::new(project_id.clone(), old_generation, 99, 0)
            .with_operation(OperationId::generate())
            .with_artboard_revision(artboard_id.clone(), 99)
            .with_change(Change::NodeUpserted(NodeChanged { node })),
    );
    hub.tick();
    drain(&connection, &mut viewer);
    assert!(patches_for(&viewer, &sub).is_empty());
    assert!(viewer.messages.iter().any(|message| matches!(
        message,
        ServerMessage::Subscribed(subscribed) if subscribed.subscription_id == sub && subscribed.generation == generation
    )));
}

#[test]
fn unsubscribe_and_failed_snapshots_leave_nothing_behind() {
    let project = MemoryProject::new(1);
    let (hub, _clock) = manual_hub(&project, HubConfig::default());
    let project_id = project.project_id();
    let artboard_id = project.artboard_ids()[0].clone();
    let agent = amber_falcon();
    let connection = hub.connect(person("Maya Chen"));

    // The stand-in has no library, so the subscription fails with an error.
    connection.subscribe(
        "library",
        Subscription::Library(ProjectScope {
            project_id: project_id.clone(),
        }),
    );
    let Some(ServerMessage::Error(error)) = connection.try_recv() else {
        panic!("expected an error");
    };
    assert_eq!(error.request_id.as_deref(), Some("library"));
    assert_eq!(error.error.code, ErrorCode::NotFound);
    assert_eq!(hub.stats().subscriptions, 0);

    let sub = connection.subscribe("ab", artboard(&project_id, &artboard_id));
    project.write_node(&hub, &agent, &artboard_id, None, "Adding rows");
    hub.tick();
    connection.unsubscribe(&sub);
    let mut viewer = Viewer::default();
    drain(&connection, &mut viewer);
    assert!(patches_for(&viewer, &sub).is_empty());
    assert_eq!(hub.stats().subscriptions, 0);

    connection.resync(&sub);
    assert!(matches!(
        connection.try_recv(),
        Some(ServerMessage::Error(error)) if error.error.code == ErrorCode::NotFound
    ));
}

#[tokio::test(flavor = "multi_thread", worker_threads = 4)]
async fn six_writers_and_twenty_viewers_keep_sequences_gap_free() {
    let project = MemoryProject::new(2);
    let source: Arc<dyn SnapshotSource> = project.clone();
    let hub = Hub::new(source);
    let ticker = hub.spawn_ticker();
    let project_id = project.project_id();
    let artboards = project.artboard_ids();
    let done = Arc::new(AtomicBool::new(false));

    let mut readers = Vec::new();
    for index in 0..20 {
        let connection = hub.connect(person(&format!("Viewer {index}")));
        let early = index < 15;
        if early {
            subscribe_all(&connection, &project_id, &artboards);
        }
        let done = Arc::clone(&done);
        let project_id = project_id.clone();
        let artboards = artboards.clone();
        readers.push(tokio::spawn(async move {
            let mut viewer = Viewer::default();
            if !early {
                // Late viewers subscribe while the writers are busy.
                tokio::time::sleep(Duration::from_millis(80)).await;
                subscribe_all(&connection, &project_id, &artboards);
            }
            loop {
                match tokio::time::timeout(Duration::from_millis(200), connection.recv()).await {
                    Ok(Some(message)) => {
                        if let ServerMessage::ResyncRequired(required) = &message {
                            connection.resync(&required.subscription_id);
                        }
                        viewer.handle(message);
                    }
                    Ok(None) => break,
                    Err(_) => {
                        if done.load(Ordering::SeqCst) {
                            break;
                        }
                    }
                }
            }
            viewer
        }));
    }

    let mut writers = Vec::new();
    for index in 0..6u64 {
        let actor = match index {
            0 => amber_falcon(),
            1 => cobalt_heron(),
            _ => agent(
                &agent_display_name(index * 37),
                agent_color(index),
                "codex-mcp-client",
                ClientKind::Codex,
                "gpt-6.3-astra",
                "low",
            ),
        };
        let project = Arc::clone(&project);
        let hub = hub.clone();
        let artboards = artboards.clone();
        writers.push(tokio::spawn(async move {
            let mut mine: Vec<(NodeId, ArtboardId)> = Vec::new();
            for step in 0..120usize {
                if step % 3 == 2 && !mine.is_empty() {
                    let (node, node_artboard) = mine[step % mine.len()].clone();
                    project.write_node(&hub, &actor, &node_artboard, Some(&node), "Renaming");
                } else {
                    let artboard_id = artboards[step % artboards.len()].clone();
                    let node = project.write_node(&hub, &actor, &artboard_id, None, "Adding rows");
                    mine.push((node, artboard_id));
                }
                if step % 20 == 19 {
                    let (node, _) = mine.remove(0);
                    project.delete_node(&hub, &actor, &node);
                }
                tokio::time::sleep(Duration::from_millis(2)).await;
            }
        }));
    }
    for writer in writers {
        writer.await.expect("writer");
    }
    tokio::time::sleep(Duration::from_millis(300)).await;
    done.store(true, Ordering::SeqCst);

    for reader in readers {
        let viewer = reader.await.expect("reader");
        assert!(viewer.resyncs.is_empty(), "no reader fell behind");
        assert_views_match(&project, &viewer);
        assert_eq!(viewer.views.len(), 2 + artboards.len());
    }
    ticker.abort();
}

#[test]
fn fanout_cost_per_commit_with_twenty_subscribers_is_printed() {
    let project = MemoryProject::new(1);
    let source: Arc<dyn SnapshotSource> = project.clone();
    let hub = Hub::new(source);
    let project_id = project.project_id();
    let artboard_id = project.artboard_ids()[0].clone();
    let agent = amber_falcon();
    let connections: Vec<Connection> = (0..20)
        .map(|index| hub.connect(person(&format!("Viewer {index}"))))
        .collect();
    for connection in &connections {
        subscribe_all(connection, &project_id, std::slice::from_ref(&artboard_id));
        while connection.try_recv().is_some() {}
    }

    let commits = 2000usize;
    let mut costs = Vec::with_capacity(commits);
    let mut delivered = 0usize;
    for index in 0..commits {
        let revision = index as u64 + 1;
        let node = text_node(&artboard_id, &format!("Row {index}"), revision);
        let commit = Commit::new(project_id.clone(), project.generation(), revision, 0)
            .with_actor(agent.clone())
            .with_operation(OperationId::generate())
            .with_label("Adding rows")
            .with_artboard_revision(artboard_id.clone(), revision)
            .with_change(Change::NodeUpserted(NodeChanged { node }));
        let start = Instant::now();
        hub.publish(commit);
        hub.tick();
        costs.push(start.elapsed());
        for connection in &connections {
            while connection.try_recv().is_some() {
                delivered += 1;
            }
        }
    }
    // Every subscriber gets the agent's presence and the artboard patch.
    assert_eq!(delivered, commits * connections.len() * 2);
    costs.sort();
    let total: Duration = costs.iter().sum();
    let mean = total / u32::try_from(commits).expect("commit count fits");
    let p95 = costs[commits * 95 / 100];
    println!(
        "fan-out cost per commit with 20 subscribers: mean {:.1} µs, p95 {:.1} µs \
         (publish and frame flush, {commits} commits, {delivered} messages delivered)",
        mean.as_secs_f64() * 1e6,
        p95.as_secs_f64() * 1e6
    );
}
