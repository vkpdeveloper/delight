//! Measures how long the write path takes for a 20-op batch on the
//! in-memory stand-in, served through the fair queue by one writer.
//!
//! Run with `cargo run -p delight-engine --example queue_p95 --release`.

use delight_engine::{
    DocumentRead, Engine, FairQueue, MemoryDocument, ProjectWriter, QueueLimits, Role, WriteContext,
};
use delight_protocol::{
    Actor, ActorId, ActorKind, Artboard, ArtboardId, Expectations, InsertNodes, NewNode, Node,
    NodeId, NodeKind, Op, OperationId, Page, PageId, Parent, Position, ProjectId, PropKey,
    PropValue, StringValue, WriteRequest,
};
use std::collections::BTreeMap;
use std::time::{Duration, Instant};

const CALLERS: usize = 4;
const BATCHES_PER_CALLER: usize = 75;
const OPS_PER_BATCH: usize = 20;

fn main() {
    let project = ProjectId::generate();
    let page = PageId::generate();
    let mut doc = MemoryDocument::new(project.clone(), "Benchmark");
    doc.seed_page(Page {
        id: page.clone(),
        name: "Page".into(),
        order: "a0".into(),
    });
    let mut targets = Vec::new();
    for caller in 0..CALLERS {
        let artboard = ArtboardId::generate();
        let root = NodeId::generate();
        doc.seed_artboard(Artboard {
            id: artboard.clone(),
            page_id: page.clone(),
            name: format!("Artboard {caller}"),
            order: format!("a{caller}"),
            x: 0.0,
            y: 0.0,
            width: 1440.0,
            height: 900.0,
            revision: 1,
            modes: BTreeMap::new(),
            locked: false,
            last_edited_by: None,
            flow: None,
        });
        doc.seed_node(Node {
            id: root.clone(),
            artboard_id: artboard.clone(),
            parent_id: None,
            order: "a0".into(),
            kind: NodeKind::Frame,
            name: "Root".into(),
            visible: true,
            locked: false,
            props: BTreeMap::new(),
            instance: None,
            slot: None,
            last_edited_by: None,
            last_edited_revision: 1,
            interactions: Vec::new(),
        });
        targets.push((artboard, root));
    }
    let writer = ProjectWriter::new(doc, Engine::new());

    let mut queue = FairQueue::new(QueueLimits {
        per_caller: BATCHES_PER_CALLER,
        total: CALLERS * BATCHES_PER_CALLER,
    });
    for batch in 0..BATCHES_PER_CALLER {
        for caller in 0..CALLERS {
            queue
                .push(&format!("caller-{caller}"), (caller, batch))
                .expect("the queue has room");
        }
    }

    let contexts: Vec<WriteContext> = (0..CALLERS)
        .map(|caller| {
            WriteContext::new(
                Actor {
                    id: ActorId::generate(),
                    kind: ActorKind::Agent,
                    display_name: format!("Agent {caller}"),
                    color: "#f59e0b".into(),
                    agent: None,
                },
                Role::Editor,
            )
        })
        .collect();

    // Service time (plan and commit) of each batch.
    let mut service = Vec::new();
    let started = Instant::now();
    while let Some((_, (caller, batch))) = queue.pop() {
        let (artboard, root) = &targets[caller];
        let revision = writer
            .read(|doc| doc.artboard(artboard).map(|a| a.revision))
            .unwrap();
        let nodes = (0..OPS_PER_BATCH)
            .map(|i| NewNode {
                id: None,
                parent_id: None,
                kind: NodeKind::Text,
                name: format!("Text {batch}.{i}"),
                props: BTreeMap::from([(
                    PropKey::new("content"),
                    PropValue::String(StringValue {
                        value: format!("Row {i}"),
                    }),
                )]),
                instance: None,
                slot: None,
                interactions: Vec::new(),
            })
            .map(|node| {
                Op::InsertNodes(InsertNodes {
                    parent: Parent {
                        artboard_id: artboard.clone(),
                        node_id: Some(root.clone()),
                    },
                    position: Position::End,
                    nodes: vec![node],
                })
            })
            .collect();
        let request = WriteRequest {
            project_id: project.clone(),
            operation_id: OperationId::generate(),
            expect: Expectations {
                generation: 0,
                artboards: BTreeMap::from([(artboard.clone(), revision)]),
                library: None,
                document: None,
            },
            ops: nodes,
            dry_run: false,
            label: None,
        };
        let start = Instant::now();
        writer
            .write(&contexts[caller], &request)
            .expect("the batch commits");
        let took = start.elapsed();
        queue.record_service(took);
        service.push(took);
    }
    let total = started.elapsed();

    service.sort();
    let pick = |q: f64| service[((service.len() as f64 * q).ceil() as usize).saturating_sub(1)];
    let ms = |d: Duration| d.as_secs_f64() * 1000.0;
    println!(
        "{} batches of {OPS_PER_BATCH} ops from {CALLERS} callers in {:.1} ms",
        service.len(),
        ms(total)
    );
    println!(
        "service time per batch: p50 {:.3} ms, p95 {:.3} ms, p99 {:.3} ms, max {:.3} ms",
        ms(pick(0.50)),
        ms(pick(0.95)),
        ms(pick(0.99)),
        ms(*service.last().unwrap())
    );
    println!(
        "nodes in the project: {}",
        writer.read(MemoryDocument::node_count)
    );
}
