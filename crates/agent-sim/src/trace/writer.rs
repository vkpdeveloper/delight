//! One simulated client of the section 6 trace. Each has its own MCP
//! session and its own frame on an artboard. It sends a write batch every
//! 2 s, reads context every 10 s, saves a named checkpoint every 10 min,
//! all staggered against the other clients, and writes once more on every
//! minute mark, when all clients write at the same moment.
//!
//! The writer keeps a model of its own frame (which subtrees it holds, in
//! what order, with which known properties) and records every
//! acknowledged write in the ledger with what the store must now hold.

use super::{
    conn::{self, Answer, Server},
    ledger::{Ack, ChildOrder, LedgerWriter, NodeChange, NodeTouch, ORDER_UNKNOWN},
    mix::{self, Holdings, OpKind},
    probe::BurstLog,
    profile::Cadence,
    rng::Rng,
    stats::{Counters, Samples},
};
use crate::{Result, SimError, mcp::McpClient};
use serde::Serialize;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap},
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

/// Waiting this long for a write's answer counts as a timeout; the write is
/// then sent again with the same operation ID.
pub const WRITE_TIMEOUT: Duration = Duration::from_secs(10);
const READ_TIMEOUT: Duration = Duration::from_secs(10);
const CHECKPOINT_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_TRIES: usize = 40;

/// When each write was sent, by operation ID, for the live-update viewer.
pub type SentLog = Arc<Mutex<HashMap<String, Instant>>>;

/// Where and when one client writes.
#[derive(Clone, Debug)]
pub struct Plan {
    /// Index among all clients of the run.
    pub index: usize,
    /// Clients in the run, for staggering.
    pub clients: usize,
    pub phase: String,
    pub project: String,
    pub artboard: String,
    /// Seconds from the start of the trace.
    pub start: f64,
    pub end: f64,
}

/// What the run shares with every client.
#[derive(Clone)]
pub struct Shared {
    pub server: Server,
    pub ledger: Arc<LedgerWriter>,
    pub sent: SentLog,
    pub cadence: Cadence,
    pub target_nodes: usize,
    pub seed: u64,
    /// The run's tag, part of every ID it makes.
    pub tag: String,
    /// Seconds from the start of the trace when measuring begins.
    pub measure_from: f64,
    /// Where each client reports finishing its burst write.
    pub bursts: BurstLog,
}

/// The burst marks a client writes on (1 for the mark at one burst period,
/// 2 for the next, ...): every mark from its phase's start, or from the
/// first period when the phase starts the trace, until its phase ends.
/// Worked out one at a time, so a short period never builds a long list.
pub fn burst_marks(start: f64, end: f64, period: f64) -> impl Iterator<Item = u64> {
    (first_burst_mark(start, period)..).take_while(move |&mark| (mark as f64) * period < end)
}

/// The first burst mark of a phase that starts at `start` seconds.
pub fn first_burst_mark(start: f64, period: f64) -> u64 {
    ((start / period).ceil() as u64).max(1)
}

/// MCP sessions that sat idle too long are gone; the server answers 404.
fn session_expired(message: &str) -> bool {
    message.contains("failed with 404")
}

/// One client's published results.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClientReport {
    pub index: usize,
    pub phase: String,
    pub project: String,
    pub artboard: String,
    pub client_name: String,
    pub model: String,
    pub actor_id: String,
    pub counters: Counters,
    /// Acknowledged writes by op kind, measured window only.
    pub writes_by_kind: BTreeMap<String, u64>,
    pub context_reads: u64,
    pub checkpoints: u64,
    pub checkpoint_failures: u64,
    /// Ticks skipped because the client was still busy with the last one.
    pub late_ticks: u64,
    /// New MCP sessions opened because the server dropped the old one.
    pub reconnects: u64,
    /// Layers the client held under its frame at the end.
    pub live_nodes: usize,
    #[serde(skip)]
    pub samples: Samples,
}

/// A subtree the writer holds under its frame.
#[derive(Clone, Debug)]
struct Subtree {
    root: String,
    width: f64,
    height: f64,
    texts: Vec<String>,
}

impl Subtree {
    fn size(&self) -> usize {
        1 + self.texts.len()
    }

    fn ids(&self) -> Vec<String> {
        let mut ids = vec![self.root.clone()];
        ids.extend(self.texts.iter().cloned());
        ids
    }
}

/// A write ready to send: its ops and what the ledger should record.
struct Pending {
    kind: &'static str,
    ops: Value,
    changes: Vec<NodeChange>,
    touched: Vec<NodeTouch>,
    removed: Vec<String>,
}

pub struct Writer {
    plan: Plan,
    shared: Shared,
    client: McpClient,
    agent: Value,
    actor_id: String,
    generation: u64,
    revision: u64,
    frame: String,
    subtrees: Vec<Subtree>,
    /// Whether `subtrees` is surely the frame's order in the store. A write
    /// that timed out and was then given up may have landed after all.
    order_known: bool,
    counter: u64,
    rng: Rng,
    report: ClientReport,
    t0: Option<Instant>,
}

fn props(width: f64, height: f64) -> BTreeMap<String, Value> {
    BTreeMap::from([
        ("width".to_string(), conn::px(width)),
        ("height".to_string(), conn::px(height)),
    ])
}

impl Writer {
    /// Connects, declares the agent and adds the client's frame. Not timed.
    pub async fn setup(plan: Plan, shared: Shared) -> Result<Self> {
        let identity = conn::identity(plan.index);
        let mut client = shared.server.client(identity.clone()).await?;
        let context = client.declare(&plan.project).await?;
        let mut agent = json!({
            "model": identity.model,
            "reasoningEffort": identity.reasoning_effort,
        });
        if let Some(kind) = &identity.client_kind {
            agent["clientKind"] = json!(kind);
        }
        let actor_id = context["actor"]["id"]
            .as_str()
            .unwrap_or_default()
            .to_string();
        let generation = context["project"]["generation"].as_u64().unwrap_or(0);
        let revision = context["pages"]
            .as_array()
            .into_iter()
            .flatten()
            .flat_map(|page| page["artboards"].as_array().into_iter().flatten())
            .find(|artboard| artboard["id"] == plan.artboard.as_str())
            .and_then(|artboard| artboard["revision"].as_u64())
            .unwrap_or(0);
        let frame = format!("n_{}w{:03}frame", shared.tag, plan.index);
        let report = ClientReport {
            index: plan.index,
            phase: plan.phase.clone(),
            project: plan.project.clone(),
            artboard: plan.artboard.clone(),
            client_name: identity.client_name.clone(),
            model: identity.model.clone(),
            actor_id: actor_id.clone(),
            counters: Counters::default(),
            writes_by_kind: BTreeMap::new(),
            context_reads: 0,
            checkpoints: 0,
            checkpoint_failures: 0,
            late_ticks: 0,
            reconnects: 0,
            live_nodes: 0,
            samples: Samples::default(),
        };
        let rng = Rng::new(shared.seed ^ ((plan.index as u64 + 1) << 20));
        let mut writer = Self {
            plan,
            shared,
            client,
            agent,
            actor_id,
            generation,
            revision,
            frame,
            subtrees: Vec::new(),
            order_known: true,
            counter: 0,
            rng,
            report,
            t0: None,
        };
        let frame_props = props(1200.0, 2000.0);
        let setup = Pending {
            kind: "setup",
            ops: json!([{
                "op": "insertNodes",
                "parent": { "artboardId": writer.plan.artboard },
                "position": { "kind": "end" },
                "nodes": [{
                    "id": writer.frame,
                    "kind": "frame",
                    "name": format!("Client {}", writer.plan.index),
                    "props": frame_props,
                }],
            }]),
            changes: vec![NodeChange {
                id: writer.frame.clone(),
                artboard: writer.plan.artboard.clone(),
                created: true,
                props: frame_props,
            }],
            touched: Vec::new(),
            removed: Vec::new(),
        };
        if !writer.send(setup, false).await? {
            return Err(SimError(format!(
                "Client {} couldn't add its frame: {}",
                writer.plan.index,
                writer
                    .report
                    .counters
                    .last_failure
                    .clone()
                    .unwrap_or_default()
            )));
        }
        writer.report.counters = Counters::default();
        Ok(writer)
    }

    fn now(&self) -> f64 {
        self.t0.map_or(0.0, |t0| t0.elapsed().as_secs_f64())
    }

    fn measured(&self) -> bool {
        self.t0.is_some() && self.now() >= self.shared.measure_from
    }

    /// Opens a new MCP session and declares the agent again, for when the
    /// server dropped the old one. The client's frame stays as it is.
    async fn reconnect(&mut self) -> Result<()> {
        let identity = conn::identity(self.plan.index);
        let mut client = self.shared.server.client(identity).await?;
        let context = client.declare(&self.plan.project).await?;
        if let Some(actor) = context["actor"]["id"].as_str() {
            self.actor_id = actor.to_string();
            self.report.actor_id = actor.to_string();
        }
        if let Some(generation) = context["project"]["generation"].as_u64() {
            self.generation = generation;
        }
        self.client = client;
        self.report.reconnects += 1;
        Ok(())
    }

    fn next_id(&mut self) -> String {
        self.counter += 1;
        format!(
            "n_{}w{:03}k{:07}",
            self.shared.tag, self.plan.index, self.counter
        )
    }

    /// The frame's children as the writer expects them after a write.
    fn child_order(&self) -> ChildOrder {
        ChildOrder {
            parent: self.frame.clone(),
            artboard: self.plan.artboard.clone(),
            children: self
                .order_known
                .then(|| self.subtrees.iter().map(|s| s.root.clone()).collect()),
        }
    }

    /// Notes in the ledger that the frame's children can no longer be
    /// predicted: a write may have landed unseen and the writer gave up on
    /// it, so no later acknowledged write is needed to record the loss.
    fn lose_order(&mut self) -> Result<()> {
        if !self.order_known {
            return Ok(());
        }
        self.order_known = false;
        let operation_id = format!(
            "order_{}w{:03}c{:07}",
            self.shared.tag, self.plan.index, self.counter
        );
        self.shared.ledger.append(&Ack {
            project: self.plan.project.clone(),
            operation_id,
            actor_id: self.actor_id.clone(),
            kind: ORDER_UNKNOWN.into(),
            generation: self.generation,
            expected: BTreeMap::new(),
            artboards: BTreeMap::new(),
            changes: Vec::new(),
            touched: Vec::new(),
            removed: Vec::new(),
            checkpoint_id: None,
            replayed: false,
            order: Some(self.child_order()),
        })?;
        Ok(())
    }

    fn holdings(&self) -> Holdings {
        Holdings {
            live_nodes: self.subtrees.iter().map(Subtree::size).sum(),
            target_nodes: self.shared.target_nodes,
            subtrees: self.subtrees.len(),
        }
    }

    /// A new subtree: a frame with text layers, `size` layers in all.
    fn new_subtree(&mut self, size: usize) -> (Subtree, Value, Vec<NodeChange>) {
        let root = self.next_id();
        let width = 200.0 + self.counter as f64;
        let height = 40.0 * size as f64;
        let artboard = self.plan.artboard.clone();
        let mut nodes = vec![json!({
            "id": root,
            "kind": "frame",
            "name": "Section",
            "props": props(width, height),
        })];
        let mut changes = vec![NodeChange {
            id: root.clone(),
            artboard: artboard.clone(),
            created: true,
            props: props(width, height),
        }];
        let mut texts = Vec::new();
        for line in 0..size.saturating_sub(1) {
            let id = self.next_id();
            let content = format!("Client {} line {line} v{}", self.plan.index, self.counter);
            nodes.push(json!({
                "id": id,
                "parentId": root,
                "kind": "text",
                "name": format!("Line {line}"),
                "props": { "content": conn::text(&content) },
            }));
            changes.push(NodeChange {
                id: id.clone(),
                artboard: artboard.clone(),
                created: true,
                props: BTreeMap::from([("content".to_string(), conn::text(&content))]),
            });
            texts.push(id);
        }
        let op = json!({
            "op": "insertNodes",
            "parent": { "artboardId": artboard, "nodeId": self.frame },
            "position": { "kind": "end" },
            "nodes": nodes,
        });
        (
            Subtree {
                root,
                width,
                height,
                texts,
            },
            op,
            changes,
        )
    }

    /// Picks the next write from the mix and builds it, updating the model
    /// as if it lands; `write_once` puts the model back if it never does.
    fn next_write(&mut self) -> Pending {
        let holdings = self.holdings();
        let (_, kind) = mix::choose(&mut self.rng, holdings);
        let artboard = self.plan.artboard.clone();
        let pick = |rng: &mut Rng, len: usize| rng.below(len as u64) as usize;
        match kind {
            OpKind::TextEdit => {
                let s = pick(&mut self.rng, self.subtrees.len());
                let t = pick(&mut self.rng, self.subtrees[s].texts.len().max(1));
                self.counter += 1;
                let content = format!("Client {} edit {}", self.plan.index, self.counter);
                let (id, kind) = match self.subtrees[s].texts.get(t) {
                    Some(id) => (id.clone(), "content"),
                    None => (self.subtrees[s].root.clone(), "width"),
                };
                let value = if kind == "content" {
                    conn::text(&content)
                } else {
                    self.subtrees[s].width = 200.0 + self.counter as f64;
                    conn::px(self.subtrees[s].width)
                };
                Pending {
                    kind: OpKind::TextEdit.key(),
                    ops: json!([{ "op": "patchNode", "nodeId": id, "set": { (kind): value } }]),
                    changes: vec![NodeChange {
                        id,
                        artboard,
                        created: false,
                        props: BTreeMap::from([(kind.to_string(), value)]),
                    }],
                    touched: Vec::new(),
                    removed: Vec::new(),
                }
            }
            OpKind::PropertyEdit => {
                let s = pick(&mut self.rng, self.subtrees.len());
                self.counter += 1;
                self.subtrees[s].width = 200.0 + self.counter as f64;
                let id = self.subtrees[s].root.clone();
                let value = conn::px(self.subtrees[s].width);
                Pending {
                    kind: OpKind::PropertyEdit.key(),
                    ops: json!([{ "op": "patchNode", "nodeId": id, "set": { "width": value } }]),
                    changes: vec![NodeChange {
                        id,
                        artboard,
                        created: false,
                        props: BTreeMap::from([("width".to_string(), value)]),
                    }],
                    touched: Vec::new(),
                    removed: Vec::new(),
                }
            }
            OpKind::Insert => {
                let size = mix::subtree_size(&mut self.rng);
                let (subtree, op, changes) = self.new_subtree(size);
                self.subtrees.push(subtree);
                Pending {
                    kind: OpKind::Insert.key(),
                    ops: json!([op]),
                    changes,
                    touched: Vec::new(),
                    removed: Vec::new(),
                }
            }
            OpKind::Replace => {
                let s = pick(&mut self.rng, self.subtrees.len());
                let old = self.subtrees.remove(s);
                let size = mix::subtree_size(&mut self.rng);
                let (subtree, op, changes) = self.new_subtree(size);
                self.subtrees.push(subtree);
                Pending {
                    kind: OpKind::Replace.key(),
                    ops: json!([{ "op": "deleteNodes", "nodeIds": [old.root] }, op]),
                    changes,
                    touched: Vec::new(),
                    removed: old.ids(),
                }
            }
            OpKind::Move => {
                // Never the first, so the move always changes the order.
                let s = 1 + pick(&mut self.rng, self.subtrees.len() - 1);
                let moved = self.subtrees.remove(s);
                let id = moved.root.clone();
                self.subtrees.insert(0, moved);
                Pending {
                    kind: OpKind::Move.key(),
                    ops: json!([{
                        "op": "moveNodes",
                        "nodeIds": [id],
                        "parent": { "artboardId": artboard, "nodeId": self.frame },
                        "position": { "kind": "start" },
                    }]),
                    changes: Vec::new(),
                    touched: vec![NodeTouch { id, artboard }],
                    removed: Vec::new(),
                }
            }
            OpKind::Duplicate => {
                let s = pick(&mut self.rng, self.subtrees.len());
                let original = self.subtrees[s].clone();
                // The copy's IDs come back in the answer; until then the
                // model holds placeholders the answer replaces.
                let copy = Subtree {
                    root: String::new(),
                    width: original.width,
                    height: original.height,
                    texts: vec![String::new(); original.texts.len()],
                };
                self.subtrees.insert(s + 1, copy);
                Pending {
                    kind: OpKind::Duplicate.key(),
                    ops: json!([{ "op": "duplicateNodes", "nodeIds": [original.root] }]),
                    changes: Vec::new(),
                    touched: Vec::new(),
                    removed: Vec::new(),
                }
            }
            OpKind::Delete => {
                let s = pick(&mut self.rng, self.subtrees.len());
                let old = self.subtrees.remove(s);
                Pending {
                    kind: OpKind::Delete.key(),
                    ops: json!([{ "op": "deleteNodes", "nodeIds": [old.root] }]),
                    changes: Vec::new(),
                    touched: Vec::new(),
                    removed: old.ids(),
                }
            }
        }
    }

    /// Fills in a duplicate's new IDs from the answer: the copy's root
    /// first, then its layers. The copy keeps every property of the
    /// original; the root's size is known, the text layers' order is not, so
    /// only their existence and stamps are checked.
    fn place_copy(&mut self, result: &Value, pending: &mut Pending) {
        let created: Vec<String> = result["created"]
            .as_array()
            .into_iter()
            .flatten()
            .filter(|entity| entity["kind"] == "node")
            .filter_map(|entity| entity["id"].as_str().map(str::to_string))
            .collect();
        let Some(slot) = self.subtrees.iter().position(|s| s.root.is_empty()) else {
            return;
        };
        let Some((root, texts)) = created.split_first() else {
            self.subtrees.remove(slot);
            return;
        };
        let copy = &mut self.subtrees[slot];
        copy.root = root.clone();
        copy.texts = texts.to_vec();
        let artboard = self.plan.artboard.clone();
        pending.changes.push(NodeChange {
            id: root.clone(),
            artboard: artboard.clone(),
            created: true,
            props: props(copy.width, copy.height),
        });
        for id in texts {
            pending.changes.push(NodeChange {
                id: id.clone(),
                artboard: artboard.clone(),
                created: true,
                props: BTreeMap::new(),
            });
        }
    }

    fn write_args(&self, operation_id: &str, ops: &Value, label: &str) -> Value {
        json!({
            "projectId": self.plan.project,
            "operationId": operation_id,
            "expect": {
                "generation": self.generation,
                "artboards": { (self.plan.artboard.as_str()): self.revision },
            },
            "ops": ops,
            "label": label,
        })
    }

    /// Sends a write until it is acknowledged or fails for good, and records
    /// it. Returns whether it was acknowledged.
    async fn send(&mut self, mut pending: Pending, burst: bool) -> Result<bool> {
        let measured = self.measured();
        let operation_id = format!(
            "op_{}w{:03}c{:07}{}",
            self.shared.tag,
            self.plan.index,
            self.counter,
            if burst { "b" } else { "" }
        );
        self.counter += 1;
        let label = match pending.kind {
            "setup" => "Adding a frame",
            "textEdit" => "Editing text",
            "propertyEdit" => "Changing a size",
            "insert" => "Adding a section",
            "replace" => "Replacing a section",
            "move" => "Moving a section",
            "duplicate" => "Duplicating a section",
            _ => "Deleting a section",
        };
        if measured {
            self.report.counters.attempted += 1;
        }
        let first = Instant::now();
        // Every distinct request sent under this operation ID, so a later
        // `operation_id_reused` can ask for the stored result of the one
        // that landed.
        let mut sent: Vec<Value> = Vec::new();
        let mut tries = 0usize;
        let mut replaying: Option<usize> = None;
        // A try timed out or broke off, so it may have landed unseen.
        let mut unsure = false;
        let fail = |report: &mut ClientReport, reason: String| {
            if measured {
                report.counters.failed += 1;
            }
            report.counters.last_failure = Some(reason);
        };
        loop {
            tries += 1;
            if tries > MAX_TRIES {
                fail(
                    &mut self.report,
                    format!("{} gave up after {MAX_TRIES} tries", pending.kind),
                );
                if unsure {
                    self.lose_order()?;
                }
                return Ok(false);
            }
            let args = match replaying {
                Some(index) => sent[index].clone(),
                None => self.write_args(&operation_id, &pending.ops, label),
            };
            if replaying.is_none() && !sent.contains(&args) {
                sent.push(args.clone());
            }
            let expected = args["expect"]["artboards"]
                .as_object()
                .map(|map| {
                    map.iter()
                        .filter_map(|(k, v)| v.as_u64().map(|v| (k.clone(), v)))
                        .collect::<BTreeMap<_, _>>()
                })
                .unwrap_or_default();
            let started = Instant::now();
            if tries == 1 {
                // The viewer times the patch from the first send; a retry
                // must not reset that or bring back an entry it has used.
                self.shared
                    .sent
                    .lock()
                    .map_err(|_| SimError("The send log is poisoned.".into()))?
                    .insert(operation_id.clone(), first);
            }
            let answer = conn::call(&mut self.client, "write", args, WRITE_TIMEOUT).await;
            let ack_ms = started.elapsed().as_secs_f64() * 1000.0;
            match answer {
                Answer::Ok(result) => {
                    let result = conn::write_result(&result).clone();
                    if let Some(revision) =
                        result["artboards"][self.plan.artboard.as_str()].as_u64()
                    {
                        self.revision = self.revision.max(revision);
                    }
                    if let Some(generation) = result["generation"].as_u64() {
                        self.generation = generation;
                    }
                    if pending.kind == OpKind::Duplicate.key() {
                        self.place_copy(&result, &mut pending);
                    }
                    let artboards = result["artboards"]
                        .as_object()
                        .map(|map| {
                            map.iter()
                                .filter_map(|(k, v)| v.as_u64().map(|v| (k.clone(), v)))
                                .collect()
                        })
                        .unwrap_or_default();
                    self.shared.ledger.append(&Ack {
                        project: self.plan.project.clone(),
                        operation_id: operation_id.clone(),
                        actor_id: result["actorId"]
                            .as_str()
                            .unwrap_or(&self.actor_id)
                            .to_string(),
                        kind: pending.kind.to_string(),
                        generation: result["generation"].as_u64().unwrap_or(self.generation),
                        expected,
                        artboards,
                        changes: std::mem::take(&mut pending.changes),
                        touched: std::mem::take(&mut pending.touched),
                        removed: std::mem::take(&mut pending.removed),
                        checkpoint_id: None,
                        replayed: result["replayed"].as_bool().unwrap_or(false),
                        order: Some(self.child_order()),
                    })?;
                    if measured {
                        self.report.counters.accepted += 1;
                        *self
                            .report
                            .writes_by_kind
                            .entry(pending.kind.to_string())
                            .or_default() += 1;
                        self.report.samples.record(pending.kind, ack_ms);
                        self.report
                            .samples
                            .total
                            .push(first.elapsed().as_secs_f64() * 1000.0);
                    }
                    return Ok(true);
                }
                Answer::Refused(error) if conn::is_race(&error) => {
                    if measured {
                        self.report.counters.conflicted += 1;
                        self.report.counters.retried += 1;
                    }
                    let current = &error["current"];
                    let mut moved = false;
                    if let Some(generation) = current["generation"].as_u64() {
                        moved |= generation != self.generation;
                        self.generation = generation;
                    }
                    if let Some(revision) =
                        current["artboards"][self.plan.artboard.as_str()].as_u64()
                    {
                        moved |= revision != self.revision;
                        self.revision = revision;
                    }
                    replaying = None;
                    if !moved {
                        fail(
                            &mut self.report,
                            format!("{}: {}", pending.kind, conn::describe(&error)),
                        );
                        if unsure {
                            self.lose_order()?;
                        }
                        return Ok(false);
                    }
                }
                Answer::Refused(error)
                    if error["code"] == "operation_id_reused" && replaying.is_none() =>
                {
                    // An earlier try landed after all; ask for its result.
                    if measured {
                        self.report.counters.retried += 1;
                    }
                    replaying = Some(0);
                }
                Answer::Refused(error)
                    if error["code"] == "operation_id_reused"
                        && replaying.is_some_and(|i| i + 1 < sent.len()) =>
                {
                    replaying = replaying.map(|i| i + 1);
                }
                Answer::Refused(error) => {
                    if let Some(wait) = conn::retry_after(&error) {
                        if measured {
                            self.report.counters.retried += 1;
                        }
                        tokio::time::sleep(wait).await;
                        continue;
                    }
                    fail(
                        &mut self.report,
                        format!("{}: {}", pending.kind, conn::describe(&error)),
                    );
                    if unsure {
                        self.lose_order()?;
                    }
                    return Ok(false);
                }
                Answer::TimedOut => {
                    unsure = true;
                    if measured {
                        self.report.counters.timed_out += 1;
                        self.report.counters.retried += 1;
                    }
                    // Send the same request again: it either lands now or
                    // replays the stored result.
                    replaying = sent.len().checked_sub(1);
                }
                Answer::Failed(message) => {
                    unsure = true;
                    if measured {
                        self.report.counters.retried += 1;
                    }
                    let expired = session_expired(&message);
                    self.report.counters.last_failure = Some(message);
                    if expired {
                        if let Err(err) = self.reconnect().await {
                            self.lose_order()?;
                            return Err(err);
                        }
                    } else {
                        tokio::time::sleep(Duration::from_millis(500)).await;
                    }
                    replaying = sent.len().checked_sub(1);
                }
            }
        }
    }

    /// Sends the next write of the mix; `burst` is the burst mark it
    /// answers, if any, reported to the queue probe once it is done.
    async fn write_once(&mut self, burst: Option<u64>) -> Result<()> {
        let before = self.subtrees.clone();
        let pending = self.next_write();
        let landed = self.send(pending, burst.is_some()).await?;
        if !landed {
            // The write never landed: the frame is as it was.
            self.subtrees = before;
        }
        if let Some(mark) = burst {
            *self
                .shared
                .bursts
                .lock()
                .map_err(|_| SimError("The burst log is poisoned.".into()))?
                .entry(mark)
                .or_default() += 1;
        }
        Ok(())
    }

    async fn read_context(&mut self) {
        let measured = self.measured();
        let started = Instant::now();
        let answer = conn::call(
            &mut self.client,
            "context",
            json!({ "projectId": self.plan.project, "agent": self.agent }),
            READ_TIMEOUT,
        )
        .await;
        if let Answer::Failed(message) = &answer
            && session_expired(message)
        {
            let _ = self.reconnect().await;
        }
        if measured && matches!(answer, Answer::Ok(_)) {
            self.report.context_reads += 1;
            self.report
                .samples
                .record("context", started.elapsed().as_secs_f64() * 1000.0);
        }
    }

    async fn checkpoint(&mut self) -> Result<()> {
        let measured = self.measured();
        let operation_id = format!(
            "op_{}w{:03}cp{:07}",
            self.shared.tag, self.plan.index, self.counter
        );
        self.counter += 1;
        let args = json!({
            "action": "create",
            "projectId": self.plan.project,
            "name": format!("Client {} checkpoint {}", self.plan.index, self.counter),
            "operationId": operation_id,
        });
        let started = Instant::now();
        let mut answer = conn::call(
            &mut self.client,
            "checkpoint",
            args.clone(),
            CHECKPOINT_TIMEOUT,
        )
        .await;
        if matches!(answer, Answer::TimedOut) {
            answer = conn::call(&mut self.client, "checkpoint", args, CHECKPOINT_TIMEOUT).await;
        }
        match answer {
            Answer::Ok(output) => {
                let Some(id) = output["checkpoints"][0]["id"].as_str() else {
                    self.report.checkpoint_failures += 1;
                    return Ok(());
                };
                let result = conn::write_result(&output);
                self.shared.ledger.append(&Ack {
                    project: self.plan.project.clone(),
                    operation_id,
                    actor_id: self.actor_id.clone(),
                    kind: "checkpoint".into(),
                    generation: result["generation"].as_u64().unwrap_or(self.generation),
                    expected: BTreeMap::new(),
                    artboards: BTreeMap::new(),
                    changes: Vec::new(),
                    touched: Vec::new(),
                    removed: Vec::new(),
                    checkpoint_id: Some(id.to_string()),
                    replayed: false,
                    order: None,
                })?;
                if measured {
                    self.report.checkpoints += 1;
                    self.report
                        .samples
                        .record("checkpoint", started.elapsed().as_secs_f64() * 1000.0);
                }
            }
            Answer::Refused(error) => {
                self.report.checkpoint_failures += 1;
                self.report.counters.last_failure =
                    Some(format!("checkpoint: {}", conn::describe(&error)));
            }
            Answer::Failed(message) if session_expired(&message) => {
                self.report.checkpoint_failures += 1;
                self.reconnect().await?;
            }
            Answer::TimedOut | Answer::Failed(_) => self.report.checkpoint_failures += 1,
        }
        Ok(())
    }

    /// Runs the client's schedule from `t0` until its window ends.
    pub async fn run(mut self, t0: Instant) -> Result<ClientReport> {
        self.t0 = Some(t0);
        let cadence = self.shared.cadence.clone();
        let stagger = self.plan.index as f64 / self.plan.clients.max(1) as f64;
        let first = |period: f64, start: f64| -> f64 {
            let offset = stagger * period;
            if offset >= start {
                offset
            } else {
                offset + ((start - offset) / period).ceil() * period
            }
        };
        let mut next_write = first(cadence.write_every_secs, self.plan.start);
        let mut next_context = first(cadence.context_every_secs, self.plan.start);
        let mut next_checkpoint = first(cadence.checkpoint_every_secs, self.plan.start);
        let mut marks = burst_marks(self.plan.start, self.plan.end, cadence.burst_every_secs);
        let burst_at =
            |mark: Option<u64>| mark.map_or(f64::INFINITY, |m| m as f64 * cadence.burst_every_secs);
        let mut next_mark = marks.next();
        let mut next_burst = burst_at(next_mark);
        loop {
            let due = next_write
                .min(next_context)
                .min(next_checkpoint)
                .min(next_burst);
            if due >= self.plan.end {
                break;
            }
            tokio::time::sleep_until((t0 + Duration::from_secs_f64(due)).into()).await;
            if due == next_burst {
                let mark = next_mark;
                next_mark = marks.next();
                next_burst = burst_at(next_mark);
                self.write_once(mark).await?;
            } else if due == next_write {
                next_write += cadence.write_every_secs;
                self.write_once(None).await?;
            } else if due == next_context {
                next_context += cadence.context_every_secs;
                self.read_context().await;
            } else {
                next_checkpoint += cadence.checkpoint_every_secs;
                self.checkpoint().await?;
            }
            // Skip ticks that passed while the client was busy.
            let now = self.now();
            while next_write + cadence.write_every_secs <= now {
                next_write += cadence.write_every_secs;
                self.report.late_ticks += 1;
            }
            while next_context + cadence.context_every_secs <= now {
                next_context += cadence.context_every_secs;
                self.report.late_ticks += 1;
            }
        }
        self.report.live_nodes = self.subtrees.iter().map(Subtree::size).sum();
        Ok(self.report)
    }
}
