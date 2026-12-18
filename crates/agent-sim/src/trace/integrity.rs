//! The integrity check: every acknowledged receipt against the stored state.
//!
//! Two failures matter (plan section 6):
//!
//! - **Lost acknowledged write**: the writer got an acknowledgement, but the
//!   store has no receipt for it, or a layer it created or changed is missing
//!   or older than that write, or a layer it deleted is still there.
//! - **Silent conflict**: two acknowledged writes claim the same artboard
//!   revision, a write was acknowledged without moving its artboard past the
//!   revision it expected, the stored receipt says something else happened,
//!   or a layer the writer owns was changed by someone else without the
//!   writer being told.
//!
//! A frame's children out of the order the writer left them in counts as a
//! lost write too: the move (or insert, or delete) that set that order is
//! missing from the store.
//!
//! The check is a pure function of the ledger and a [`StoredState`], so it
//! is tested here without a server; [`super::store`] fills the state from
//! the `.delight` files and [`super::live`] from a running server.

use super::ledger::Ack;
use serde::Serialize;
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet, HashMap, HashSet};

/// The stored acknowledgement of one operation ID.
#[derive(Clone, Debug, PartialEq)]
pub struct StoredReceipt {
    pub actor_id: String,
    pub generation: u64,
    pub artboards: BTreeMap<String, u64>,
}

/// One stored layer, as far as the check needs it.
#[derive(Clone, Debug, PartialEq)]
pub struct StoredNode {
    pub artboard: String,
    pub props: BTreeMap<String, Value>,
    pub last_edited_by: Option<String>,
    pub last_edited_revision: u64,
    /// `None` for a direct child of the artboard.
    pub parent: Option<String>,
    /// The fractional key that places the layer among its siblings.
    pub order: String,
}

/// What the store holds for the layers, receipts and checkpoints the ledger
/// names. A layer the ledger names that is not in `nodes` is not stored.
#[derive(Clone, Debug, Default)]
pub struct StoredState {
    /// Where the state was read: the store files, or a live server.
    pub source: String,
    /// `None` when the source can't show receipts (a live server).
    pub receipts: Option<HashMap<String, StoredReceipt>>,
    pub nodes: HashMap<String, StoredNode>,
    /// `None` when the source can't list checkpoints.
    pub checkpoints: Option<HashSet<String>>,
}

/// What the ledger says a layer should be at the end of the run.
#[derive(Clone, Debug, PartialEq)]
pub struct ExpectedNode {
    pub project: String,
    pub artboard: String,
    pub exists: bool,
    pub props: BTreeMap<String, Value>,
    /// The artboard revision of the last acknowledged write that changed it.
    pub revision: u64,
    pub actor_id: String,
    pub operation_id: String,
}

/// Applies every acknowledged write in artboard revision order.
pub fn expected_nodes(acks: &[Ack]) -> BTreeMap<String, ExpectedNode> {
    let mut writes: Vec<&Ack> = acks
        .iter()
        .filter(|ack| ack.is_write() && !ack.artboards.is_empty())
        .collect();
    writes.sort_by_key(sort_key);
    let mut nodes: BTreeMap<String, ExpectedNode> = BTreeMap::new();
    for ack in writes {
        let revision_of = |artboard: &str| ack.artboards.get(artboard).copied().unwrap_or(0);
        for change in &ack.changes {
            let revision = revision_of(&change.artboard);
            let entry = nodes
                .entry(change.id.clone())
                .or_insert_with(|| ExpectedNode {
                    project: ack.project.clone(),
                    artboard: change.artboard.clone(),
                    exists: true,
                    props: BTreeMap::new(),
                    revision,
                    actor_id: ack.actor_id.clone(),
                    operation_id: ack.operation_id.clone(),
                });
            if change.created || !entry.exists {
                entry.props.clear();
            }
            entry.exists = true;
            entry.artboard = change.artboard.clone();
            entry.props.extend(change.props.clone());
            entry.revision = revision;
            entry.actor_id = ack.actor_id.clone();
            entry.operation_id = ack.operation_id.clone();
        }
        for touch in &ack.touched {
            if let Some(entry) = nodes.get_mut(&touch.id) {
                entry.revision = revision_of(&touch.artboard);
                entry.actor_id = ack.actor_id.clone();
                entry.operation_id = ack.operation_id.clone();
            }
        }
        for id in &ack.removed {
            if let Some(entry) = nodes.get_mut(id) {
                entry.exists = false;
                entry.props.clear();
                entry.operation_id = ack.operation_id.clone();
            }
        }
    }
    nodes
}

/// What the ledger says a frame's children should be at the end of the run.
#[derive(Clone, Debug, PartialEq)]
pub struct ExpectedOrder {
    pub artboard: String,
    /// `None` when the writer lost track of the order.
    pub children: Option<Vec<String>>,
    /// The acknowledged write that set this order: the last one that
    /// changed it, not a later edit that left it alone.
    pub operation_id: String,
}

/// The order each frame's last acknowledged write left its children in.
pub fn expected_orders(acks: &[Ack]) -> BTreeMap<String, ExpectedOrder> {
    let mut writes: Vec<&Ack> = acks
        .iter()
        .filter(|ack| ack.is_write() && !ack.artboards.is_empty() && ack.order.is_some())
        .collect();
    writes.sort_by_key(sort_key);
    let mut orders: BTreeMap<String, ExpectedOrder> = BTreeMap::new();
    for ack in writes {
        let Some(order) = &ack.order else {
            continue;
        };
        let unchanged = orders
            .get(&order.parent)
            .is_some_and(|earlier| earlier.children == order.children);
        if unchanged {
            continue;
        }
        orders.insert(
            order.parent.clone(),
            ExpectedOrder {
                artboard: order.artboard.clone(),
                children: order.children.clone(),
                operation_id: ack.operation_id.clone(),
            },
        );
    }
    // A writer that lost track of its frame's order says so in a note, which
    // holds whatever was acknowledged before or after it.
    for ack in acks.iter().filter(|ack| ack.is_order_note()) {
        if let Some(order) = &ack.order {
            orders.insert(
                order.parent.clone(),
                ExpectedOrder {
                    artboard: order.artboard.clone(),
                    children: None,
                    operation_id: ack.operation_id.clone(),
                },
            );
        }
    }
    orders
}

fn sort_key(ack: &&Ack) -> (String, String, u64) {
    let (artboard, revision) = ack
        .artboards
        .iter()
        .next()
        .map(|(a, r)| (a.clone(), *r))
        .unwrap_or_default();
    (ack.project.clone(), artboard, revision)
}

/// Numbers compare as numbers, so `12` and `12.0` match.
pub fn same_value(a: &Value, b: &Value) -> bool {
    match (a, b) {
        (Value::Number(x), Value::Number(y)) => match (x.as_f64(), y.as_f64()) {
            (Some(x), Some(y)) => (x - y).abs() < 1e-9,
            _ => x == y,
        },
        (Value::Array(x), Value::Array(y)) => {
            x.len() == y.len() && x.iter().zip(y).all(|(x, y)| same_value(x, y))
        }
        (Value::Object(x), Value::Object(y)) => {
            x.len() == y.len()
                && x.iter()
                    .all(|(key, value)| y.get(key).is_some_and(|other| same_value(value, other)))
        }
        _ => a == b,
    }
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IntegrityReport {
    pub label: String,
    pub source: String,
    pub acknowledged_writes: usize,
    pub acknowledged_checkpoints: usize,
    /// Whether stored receipts were compared (only the store files show them).
    pub receipts_checked: bool,
    pub checkpoints_checked: bool,
    /// Layers whose final state was compared.
    pub nodes_checked: usize,
    /// Frames whose children's order was compared.
    pub orders_checked: usize,
    /// Frames whose writer lost track of the order, so it wasn't compared.
    pub orders_unknown: usize,
    /// Acknowledged writes with a missing or older effect in the store.
    pub lost_writes: usize,
    pub lost_checkpoints: usize,
    pub silent_conflicts: usize,
    /// The first problems found, in words.
    pub problems: Vec<String>,
    pub passed: bool,
}

const MAX_PROBLEMS: usize = 50;

struct Findings {
    lost: BTreeSet<String>,
    lost_checkpoints: usize,
    conflicts: usize,
    problems: Vec<String>,
}

impl Findings {
    fn note(&mut self, text: String) {
        if self.problems.len() < MAX_PROBLEMS {
            self.problems.push(text);
        }
    }

    fn lost(&mut self, operation: &str, text: String) {
        self.lost.insert(operation.to_string());
        self.note(format!("lost: {text}"));
    }

    fn conflict(&mut self, text: String) {
        self.conflicts += 1;
        self.note(format!("silent conflict: {text}"));
    }
}

/// Compares every acknowledgement in `acks` with `stored`.
pub fn check(label: &str, acks: &[Ack], stored: &StoredState) -> IntegrityReport {
    let mut findings = Findings {
        lost: BTreeSet::new(),
        lost_checkpoints: 0,
        conflicts: 0,
        problems: Vec::new(),
    };
    let writes: Vec<&Ack> = acks.iter().filter(|ack| ack.is_write()).collect();
    let checkpoints: Vec<&Ack> = acks.iter().filter(|ack| ack.is_checkpoint()).collect();

    // Receipts: each acknowledged write is stored, with the same outcome.
    if let Some(receipts) = &stored.receipts {
        for ack in &writes {
            match receipts.get(&ack.operation_id) {
                None => findings.lost(
                    &ack.operation_id,
                    format!(
                        "{} ({}) was acknowledged but the store has no receipt for it",
                        ack.operation_id, ack.kind
                    ),
                ),
                Some(receipt)
                    if receipt.actor_id != ack.actor_id
                        || receipt.generation != ack.generation
                        || receipt.artboards != ack.artboards =>
                {
                    findings.conflict(format!(
                        "{} was acknowledged as {:?} by {} but the store's receipt says {:?} by {}",
                        ack.operation_id,
                        ack.artboards,
                        ack.actor_id,
                        receipt.artboards,
                        receipt.actor_id
                    ));
                }
                Some(_) => {}
            }
        }
    }

    // Each acknowledged write moved its artboard past what it expected, and
    // no two acknowledged writes claim the same artboard revision.
    let mut claims: HashMap<(String, u64, String, u64), String> = HashMap::new();
    for ack in &writes {
        for (artboard, revision) in &ack.artboards {
            if let Some(expected) = ack.expected.get(artboard)
                && revision <= expected
            {
                findings.conflict(format!(
                    "{} expected {artboard} at revision {expected} and was acknowledged at {revision}",
                    ack.operation_id
                ));
            }
            let key = (
                ack.project.clone(),
                ack.generation,
                artboard.clone(),
                *revision,
            );
            if let Some(other) = claims.insert(key, ack.operation_id.clone())
                && other != ack.operation_id
            {
                findings.conflict(format!(
                    "{other} and {} were both acknowledged as revision {revision} of {artboard}",
                    ack.operation_id
                ));
            }
        }
    }

    // Final state of every layer the writers made, changed or deleted.
    let expected = expected_nodes(acks);
    for (id, want) in &expected {
        let have = stored.nodes.get(id);
        match (want.exists, have) {
            (false, None) => {}
            (false, Some(_)) => findings.lost(
                &want.operation_id,
                format!(
                    "{id} was deleted by {} but is still stored",
                    want.operation_id
                ),
            ),
            (true, None) => findings.lost(
                &want.operation_id,
                format!(
                    "{id} should exist after {} but is not stored",
                    want.operation_id
                ),
            ),
            (true, Some(node)) => {
                // Revisions count per artboard, so a layer stored on another
                // artboard proves nothing about this one.
                if node.artboard != want.artboard {
                    findings.lost(
                        &want.operation_id,
                        format!(
                            "{id} should be on {} after {} but is stored on {}",
                            want.artboard, want.operation_id, node.artboard
                        ),
                    );
                    continue;
                }
                if node.last_edited_revision < want.revision {
                    findings.lost(
                        &want.operation_id,
                        format!(
                            "{id} is at revision {} but {} was acknowledged at {}",
                            node.last_edited_revision, want.operation_id, want.revision
                        ),
                    );
                    continue;
                }
                // A missing last writer fails too: the stamp is part of
                // what the acknowledged write set.
                let other_writer = node.last_edited_by.as_deref() != Some(want.actor_id.as_str());
                if node.last_edited_revision > want.revision || other_writer {
                    findings.conflict(format!(
                        "{id} was last changed at revision {} by {} after {} ({}) set it at {}",
                        node.last_edited_revision,
                        node.last_edited_by.as_deref().unwrap_or("nobody"),
                        want.operation_id,
                        want.actor_id,
                        want.revision
                    ));
                    continue;
                }
                for (key, value) in &want.props {
                    let same = node
                        .props
                        .get(key)
                        .is_some_and(|got| same_value(got, value));
                    if !same {
                        findings.lost(
                            &want.operation_id,
                            format!(
                                "{id}.{key} should be {value} after {} but is {}",
                                want.operation_id,
                                node.props
                                    .get(key)
                                    .map_or_else(|| "missing".to_string(), Value::to_string)
                            ),
                        );
                        break;
                    }
                }
            }
        }
    }

    // The order of each frame's children. Layers that are missing or
    // stored where they shouldn't be are reported above, so only the
    // relative order of the ones on both sides is compared here.
    let orders = expected_orders(acks);
    let mut orders_checked = 0;
    let mut orders_unknown = 0;
    for (frame, want) in &orders {
        let Some(children) = &want.children else {
            orders_unknown += 1;
            continue;
        };
        orders_checked += 1;
        let wanted: HashSet<&str> = children.iter().map(String::as_str).collect();
        let mut under: Vec<(&str, &StoredNode)> = stored
            .nodes
            .iter()
            .filter(|(id, node)| {
                node.parent.as_deref() == Some(frame.as_str()) && wanted.contains(id.as_str())
            })
            .map(|(id, node)| (id.as_str(), node))
            .collect();
        under.sort_by(|(a_id, a), (b_id, b)| a.order.cmp(&b.order).then_with(|| a_id.cmp(b_id)));
        let have: Vec<&str> = under.iter().map(|(id, _)| *id).collect();
        let present: HashSet<&str> = have.iter().copied().collect();
        let mut misplaced = false;
        for id in children {
            if let Some(node) = stored.nodes.get(id)
                && node.parent.as_deref() != Some(frame.as_str())
                && expected.get(id).is_some_and(|node| node.exists)
            {
                misplaced = true;
                findings.lost(
                    &want.operation_id,
                    format!(
                        "{id} should be in {frame} after {} but is under {}",
                        want.operation_id,
                        node.parent.as_deref().unwrap_or(&node.artboard)
                    ),
                );
            }
        }
        if misplaced {
            continue;
        }
        let should: Vec<&str> = children
            .iter()
            .map(String::as_str)
            .filter(|id| present.contains(id))
            .collect();
        if let Some(at) = should.iter().zip(&have).position(|(a, b)| a != b) {
            findings.lost(
                &want.operation_id,
                format!(
                    "{frame}'s children are out of the order {} left them in: place {} holds {} \
                     instead of {}",
                    want.operation_id,
                    at + 1,
                    have[at],
                    should[at]
                ),
            );
        }
    }

    // Checkpoints.
    if let Some(stored_checkpoints) = &stored.checkpoints {
        for ack in &checkpoints {
            let Some(id) = &ack.checkpoint_id else {
                continue;
            };
            if !stored_checkpoints.contains(id) {
                findings.lost_checkpoints += 1;
                findings.note(format!(
                    "lost: checkpoint {id} was acknowledged but is not stored"
                ));
            }
        }
    }

    let lost_writes = findings.lost.len();
    IntegrityReport {
        label: label.to_string(),
        source: stored.source.clone(),
        acknowledged_writes: writes.len(),
        acknowledged_checkpoints: checkpoints.len(),
        receipts_checked: stored.receipts.is_some(),
        checkpoints_checked: stored.checkpoints.is_some(),
        nodes_checked: expected.len(),
        orders_checked,
        orders_unknown,
        lost_writes,
        lost_checkpoints: findings.lost_checkpoints,
        silent_conflicts: findings.conflicts,
        passed: lost_writes == 0 && findings.lost_checkpoints == 0 && findings.conflicts == 0,
        problems: findings.problems,
    }
}

/// The store state that a ledger implies, as if nothing went wrong. Tests
/// start from it and break one thing.
#[cfg(test)]
pub(crate) fn consistent_state(acks: &[Ack]) -> StoredState {
    let mut receipts = HashMap::new();
    let mut checkpoints = HashSet::new();
    for ack in acks {
        if ack.is_order_note() {
            continue;
        }
        if ack.is_checkpoint() {
            if let Some(id) = &ack.checkpoint_id {
                checkpoints.insert(id.clone());
            }
            continue;
        }
        receipts.insert(
            ack.operation_id.clone(),
            StoredReceipt {
                actor_id: ack.actor_id.clone(),
                generation: ack.generation,
                artboards: ack.artboards.clone(),
            },
        );
    }
    let mut places: HashMap<String, (String, String)> = HashMap::new();
    for (frame, want) in expected_orders(acks) {
        for (index, child) in want.children.into_iter().flatten().enumerate() {
            places.insert(child, (frame.clone(), format!("a{index:04}")));
        }
    }
    let nodes = expected_nodes(acks)
        .into_iter()
        .filter(|(_, want)| want.exists)
        .map(|(id, want)| {
            let (parent, order) = places
                .get(&id)
                .map_or((None, String::new()), |(frame, order)| {
                    (Some(frame.clone()), order.clone())
                });
            (
                id,
                StoredNode {
                    artboard: want.artboard,
                    props: want.props,
                    last_edited_by: Some(want.actor_id),
                    last_edited_revision: want.revision,
                    parent,
                    order,
                },
            )
        })
        .collect();
    StoredState {
        source: "test".into(),
        receipts: Some(receipts),
        nodes,
        checkpoints: Some(checkpoints),
    }
}

#[cfg(test)]
mod tests {
    use super::super::ledger::{ChildOrder, NodeChange, NodeTouch};
    use super::*;
    use serde_json::json;

    fn text(value: &str) -> Value {
        json!({ "kind": "string", "value": value })
    }

    fn write(op: &str, actor: &str, before: u64, after: u64) -> Ack {
        Ack {
            project: "prj_load0001".into(),
            operation_id: op.into(),
            actor_id: actor.into(),
            kind: "textEdit".into(),
            generation: 1,
            expected: BTreeMap::from([("ab_1".to_string(), before)]),
            artboards: BTreeMap::from([("ab_1".to_string(), after)]),
            changes: Vec::new(),
            touched: Vec::new(),
            removed: Vec::new(),
            checkpoint_id: None,
            replayed: false,
            order: None,
        }
    }

    fn change(id: &str, created: bool, content: &str) -> NodeChange {
        NodeChange {
            id: id.into(),
            artboard: "ab_1".into(),
            created,
            props: BTreeMap::from([("content".to_string(), text(content))]),
        }
    }

    /// Two writers on one artboard: inserts, edits, a move, a delete and a
    /// checkpoint.
    fn ledger() -> Vec<Ack> {
        let mut insert_a = write("op_a1", "act_a", 1, 2);
        insert_a.kind = "insert".into();
        insert_a.changes = vec![change("n_a1", true, "one"), change("n_a2", true, "two")];
        let mut insert_b = write("op_b1", "act_b", 2, 3);
        insert_b.kind = "insert".into();
        insert_b.changes = vec![change("n_b1", true, "three")];
        let mut edit_a = write("op_a2", "act_a", 3, 4);
        edit_a.changes = vec![change("n_a1", false, "one, edited")];
        let mut move_b = write("op_b2", "act_b", 4, 5);
        move_b.kind = "move".into();
        move_b.touched = vec![NodeTouch {
            id: "n_b1".into(),
            artboard: "ab_1".into(),
        }];
        let mut delete_a = write("op_a3", "act_a", 5, 6);
        delete_a.kind = "delete".into();
        delete_a.removed = vec!["n_a2".into()];
        let mut checkpoint = write("op_cp", "act_a", 0, 0);
        checkpoint.kind = "checkpoint".into();
        checkpoint.artboards.clear();
        checkpoint.expected.clear();
        checkpoint.checkpoint_id = Some("cp_load0001".into());
        // Out of order on purpose: the check sorts by revision.
        vec![edit_a, insert_a, delete_a, insert_b, move_b, checkpoint]
    }

    #[test]
    fn trace_integrity_passes_when_the_store_matches() {
        let acks = ledger();
        let report = check("after run", &acks, &consistent_state(&acks));
        assert!(report.passed, "{:?}", report.problems);
        assert_eq!(report.acknowledged_writes, 5);
        assert_eq!(report.acknowledged_checkpoints, 1);
        assert_eq!(report.nodes_checked, 3);
        let expected = expected_nodes(&acks);
        assert_eq!(expected["n_a1"].props["content"], text("one, edited"));
        assert_eq!(expected["n_b1"].revision, 5);
        assert!(!expected["n_a2"].exists);
    }

    #[test]
    fn trace_integrity_fails_when_one_acknowledged_receipt_is_dropped() {
        let acks = ledger();
        let mut stored = consistent_state(&acks);
        stored
            .receipts
            .as_mut()
            .unwrap()
            .remove("op_b2")
            .expect("the receipt was there");
        let report = check("after run", &acks, &stored);
        assert!(!report.passed);
        assert_eq!(report.lost_writes, 1);
        assert_eq!(report.silent_conflicts, 0);
        assert!(
            report.problems[0].contains("op_b2"),
            "{:?}",
            report.problems
        );
    }

    #[test]
    fn trace_integrity_finds_a_lost_edit_and_a_resurrected_layer() {
        let acks = ledger();
        let mut stored = consistent_state(&acks);
        // The edit's effect is missing: the layer is back at its insert.
        let node = stored.nodes.get_mut("n_a1").unwrap();
        node.props.insert("content".into(), text("one"));
        node.last_edited_revision = 2;
        // The deleted layer is still there.
        stored.nodes.insert(
            "n_a2".into(),
            StoredNode {
                artboard: "ab_1".into(),
                props: BTreeMap::new(),
                last_edited_by: Some("act_a".into()),
                last_edited_revision: 2,
                parent: None,
                order: String::new(),
            },
        );
        let report = check("after restart", &acks, &stored);
        assert!(!report.passed);
        assert_eq!(report.lost_writes, 2, "{:?}", report.problems);
    }

    #[test]
    fn trace_integrity_finds_silent_conflicts() {
        let mut acks = ledger();
        // A second acknowledgement for revision 4 of the same artboard.
        let mut twin = write("op_b9", "act_b", 3, 4);
        twin.changes = vec![change("n_b1", false, "three, again")];
        acks.push(twin);
        let report = check("after run", &acks, &consistent_state(&acks));
        assert!(!report.passed);
        assert!(report.silent_conflicts >= 1, "{:?}", report.problems);

        // Someone else changed a layer the writer owns.
        let acks = ledger();
        let mut stored = consistent_state(&acks);
        let node = stored.nodes.get_mut("n_a1").unwrap();
        node.last_edited_by = Some("act_b".into());
        node.last_edited_revision = 7;
        let report = check("after run", &acks, &stored);
        assert_eq!(report.silent_conflicts, 1, "{:?}", report.problems);
    }

    #[test]
    fn trace_integrity_needs_the_writer_and_the_artboard() {
        // A layer that lost its last writer fails.
        let acks = ledger();
        let mut stored = consistent_state(&acks);
        stored.nodes.get_mut("n_a1").unwrap().last_edited_by = None;
        let report = check("after run", &acks, &stored);
        assert!(!report.passed, "{:?}", report.problems);

        // A layer stored on another artboard fails, even with the same
        // revision and properties.
        let mut stored = consistent_state(&acks);
        stored.nodes.get_mut("n_a1").unwrap().artboard = "ab_2".into();
        let report = check("after run", &acks, &stored);
        assert_eq!(report.lost_writes, 1, "{:?}", report.problems);
    }

    #[test]
    fn trace_integrity_finds_a_lost_checkpoint() {
        let acks = ledger();
        let mut stored = consistent_state(&acks);
        stored.checkpoints = Some(HashSet::new());
        let report = check("after run", &acks, &stored);
        assert_eq!(report.lost_checkpoints, 1);
        assert!(!report.passed);
    }

    fn ordered(mut ack: Ack, children: Option<&[&str]>) -> Ack {
        ack.order = Some(ChildOrder {
            parent: "n_frame".into(),
            artboard: "ab_1".into(),
            children: children.map(|ids| ids.iter().map(|id| id.to_string()).collect()),
        });
        ack
    }

    /// One writer's frame: three sections inserted, then the last moved to
    /// the front, then an edit that leaves the order as it is.
    fn frame_ledger() -> Vec<Ack> {
        let mut setup = write("op_f0", "act_a", 1, 2);
        setup.kind = "setup".into();
        setup.changes = vec![change("n_frame", true, "frame")];
        let setup = ordered(setup, Some(&[][..]));
        let mut inserts = Vec::new();
        let mut children: Vec<&str> = Vec::new();
        for (i, id) in ["n_s1", "n_s2", "n_s3"].into_iter().enumerate() {
            let before = 2 + i as u64;
            let mut insert = write(&format!("op_f{}", i + 1), "act_a", before, before + 1);
            insert.kind = "insert".into();
            insert.changes = vec![change(id, true, id)];
            children.push(id);
            inserts.push(ordered(insert, Some(children.as_slice())));
        }
        let mut move_s3 = write("op_f4", "act_a", 5, 6);
        move_s3.kind = "move".into();
        move_s3.touched = vec![NodeTouch {
            id: "n_s3".into(),
            artboard: "ab_1".into(),
        }];
        let move_s3 = ordered(move_s3, Some(&["n_s3", "n_s1", "n_s2"][..]));
        let mut edit = write("op_f5", "act_a", 6, 7);
        edit.changes = vec![change("n_s1", false, "edited")];
        let edit = ordered(edit, Some(&["n_s3", "n_s1", "n_s2"][..]));
        let mut acks = vec![edit, move_s3, setup];
        acks.extend(inserts);
        acks
    }

    #[test]
    fn trace_integrity_passes_when_the_children_keep_their_order() {
        let acks = frame_ledger();
        let report = check("after run", &acks, &consistent_state(&acks));
        assert!(report.passed, "{:?}", report.problems);
        assert_eq!(report.orders_checked, 1);
        assert_eq!(report.orders_unknown, 0);
        let orders = expected_orders(&acks);
        assert_eq!(
            orders["n_frame"].children.as_deref(),
            Some(&["n_s3".to_string(), "n_s1".into(), "n_s2".into()][..])
        );
        // The edit after the move left the order alone.
        assert_eq!(orders["n_frame"].operation_id, "op_f4");
    }

    #[test]
    fn trace_integrity_fails_when_a_move_is_undone() {
        let acks = frame_ledger();
        let mut stored = consistent_state(&acks);
        // The store has the order from before the move: n_s3 back at the end.
        stored.nodes.get_mut("n_s3").unwrap().order = "a9999".into();
        let report = check("after restart", &acks, &stored);
        assert!(!report.passed);
        assert_eq!(report.lost_writes, 1, "{:?}", report.problems);
        assert_eq!(report.silent_conflicts, 0);
        assert!(
            report.problems[0].contains("op_f4")
                && report.problems[0].contains("place 1 holds n_s1 instead of n_s3"),
            "{:?}",
            report.problems
        );
    }

    #[test]
    fn trace_integrity_fails_when_a_child_leaves_its_frame() {
        let acks = frame_ledger();
        let mut stored = consistent_state(&acks);
        stored.nodes.get_mut("n_s2").unwrap().parent = Some("n_elsewhere".into());
        let report = check("after run", &acks, &stored);
        assert_eq!(report.lost_writes, 1, "{:?}", report.problems);
        assert!(
            report.problems[0].contains("n_elsewhere"),
            "{:?}",
            report.problems
        );
    }

    #[test]
    fn trace_integrity_skips_an_order_the_writer_lost_track_of() {
        let mut acks = frame_ledger();
        // A write the writer gave up on may have moved a section; its next
        // acknowledged write no longer claims an order.
        let mut edit = write("op_f6", "act_a", 8, 9);
        edit.changes = vec![change("n_s2", false, "edited")];
        acks.push(ordered(edit, None));
        let mut stored = consistent_state(&acks);
        stored.nodes.get_mut("n_s3").unwrap().order = "a9999".into();
        let report = check("after run", &acks, &stored);
        assert!(report.passed, "{:?}", report.problems);
        assert_eq!(report.orders_checked, 0);
        assert_eq!(report.orders_unknown, 1);
    }

    #[test]
    fn trace_integrity_skips_an_order_noted_as_unknown() {
        // The writer's last write was given up on and may have landed: no
        // acknowledged write follows, only the note.
        let mut acks = frame_ledger();
        let mut note = write("order_f9", "act_a", 0, 0);
        note.kind = super::super::ledger::ORDER_UNKNOWN.into();
        note.expected.clear();
        note.artboards.clear();
        acks.push(ordered(note, None));
        let mut stored = consistent_state(&acks);
        // The note isn't a write: no receipt is needed for it.
        assert!(!stored.receipts.as_ref().unwrap().contains_key("order_f9"));
        stored.nodes.get_mut("n_s3").unwrap().order = "a9999".into();
        let report = check("after run", &acks, &stored);
        assert!(report.passed, "{:?}", report.problems);
        assert_eq!(report.acknowledged_writes, 6);
        assert_eq!(report.orders_checked, 0);
        assert_eq!(report.orders_unknown, 1);
    }

    #[test]
    fn trace_values_compare_numbers_as_numbers() {
        assert!(same_value(
            &json!({ "kind": "number", "value": 12, "unit": "px" }),
            &json!({ "kind": "number", "value": 12.0, "unit": "px" })
        ));
        assert!(!same_value(&text("a"), &text("b")));
    }
}
