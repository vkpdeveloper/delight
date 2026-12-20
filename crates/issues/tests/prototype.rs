//! Prototype findings across real writes: a link breaks when its screen is
//! deleted, on the layer that holds it, and clears when the screen comes
//! back.

use delight_engine::{DocumentRead, Engine, MemoryDocument, ProjectWriter, Role, WriteContext};
use delight_issues::{IssueChecker, RecheckScope, Revalidator, checks_actor};
use delight_lint::ShadcnLint;
use delight_protocol::{
    Actor, ActorId, ActorKind, ArtboardId, CreateArtboard, DeleteArtboard, Expectations, Issue,
    IssueStatus, NodeId, Op, OperationId, PageId, PatchNode, ProjectId, WriteRequest,
};
use serde_json::json;
use std::collections::BTreeMap;
use std::sync::Arc;

const NOW: &str = "2026-12-20T22:00:00Z";
const BROKEN: &str = "prototype-broken-link";
const KEYBOARD: &str = "prototype-keyboard-access";

struct Project {
    writer: ProjectWriter<MemoryDocument>,
    project: ProjectId,
    cart: ArtboardId,
    receipt: ArtboardId,
    pay: NodeId,
    issues: Vec<Issue>,
    revalidator: Revalidator,
    person: Actor,
}

impl Project {
    fn new() -> Self {
        let project = ProjectId::parse("prj_proto0001").expect("id");
        let cart = ArtboardId::parse("ab_cart00001").expect("id");
        let receipt = ArtboardId::parse("ab_receipt01").expect("id");
        let pay = NodeId::parse("n_pay00001").expect("id");
        let mut doc = MemoryDocument::new(project.clone(), "Checkout");
        doc.seed_revisions(0, 1, 1);
        doc.seed_page(
            serde_json::from_value(
                json!({ "id": "pg_checkout1", "name": "Checkout", "order": "a0" }),
            )
            .expect("page"),
        );
        for (id, name, order) in [(&cart, "Cart", "a0"), (&receipt, "Receipt", "a1")] {
            doc.seed_artboard(
                serde_json::from_value(json!({
                    "id": id, "pageId": "pg_checkout1", "name": name, "order": order,
                    "x": 0, "y": 0, "width": 390, "height": 844, "revision": 1,
                    "modes": {}, "locked": false
                }))
                .expect("artboard"),
            );
        }
        doc.seed_node(
            serde_json::from_value(json!({
                "id": pay, "artboardId": cart, "order": "a0", "kind": "frame",
                "name": "Pay now", "visible": true, "locked": false, "props": {},
                "lastEditedRevision": 1
            }))
            .expect("node"),
        );
        let checker = IssueChecker::new(
            checks_actor(),
            ShadcnLint::disabled(),
            Arc::new(delight_engine::NoTsx),
        );
        Self {
            writer: ProjectWriter::new(doc, Engine::new().with_checker(checker)),
            project,
            cart,
            receipt,
            pay,
            issues: Vec::new(),
            revalidator: Revalidator::new(checks_actor()),
            person: Actor {
                id: ActorId::generate(),
                kind: ActorKind::Person,
                display_name: "Kuru".into(),
                color: "#2563eb".into(),
                agent: None,
            },
        }
    }

    fn expect(&self, artboards: &[&ArtboardId], document: bool) -> Expectations {
        self.writer.read(|doc| Expectations {
            generation: doc.project().generation,
            artboards: artboards
                .iter()
                .map(|id| ((*id).clone(), doc.artboard(id).expect("artboard").revision))
                .collect(),
            library: None,
            document: document.then(|| doc.project().document_revision),
        })
    }

    fn write(&mut self, expect: Expectations, ops: Vec<Op>) -> RecheckScope {
        let request = WriteRequest {
            project_id: self.project.clone(),
            operation_id: OperationId::generate(),
            expect,
            ops,
            dry_run: false,
            label: None,
        };
        let outcome = self
            .writer
            .write(
                &WriteContext::new(self.person.clone(), Role::Editor),
                &request,
            )
            .expect("write");
        let commit = outcome.commit.expect("committed");
        let scope = self
            .writer
            .read(|doc| RecheckScope::from_commit(doc, &commit));
        let recheck = self
            .writer
            .read(|doc| self.revalidator.recheck(doc, &self.issues, &scope, NOW));
        self.issues = recheck.issues;
        scope
    }

    fn open(&self, rule: &str) -> Vec<&Issue> {
        self.issues
            .iter()
            .filter(|issue| issue.rule == rule && issue.status == IssueStatus::Open)
            .collect()
    }
}

#[test]
fn a_deleted_screen_breaks_the_link_and_its_return_mends_it() {
    let mut project = Project::new();
    let expect = project.expect(&[&project.cart], false);
    let link = Op::PatchNode(PatchNode {
        node_id: project.pay.clone(),
        name: None,
        visible: None,
        locked: None,
        set: BTreeMap::new(),
        unset: Vec::new(),
        interactions: Some(vec![
            serde_json::from_value(json!({
                "trigger": { "kind": "click" },
                "action": { "kind": "navigate", "artboardId": project.receipt }
            }))
            .expect("interaction"),
        ]),
    });
    project.write(expect, vec![link]);
    assert!(project.open(BROKEN).is_empty(), "{:#?}", project.issues);
    // A frame is a plain element, so the click is out of keyboard reach.
    assert_eq!(project.open(KEYBOARD).len(), 1, "{:#?}", project.issues);

    // Deleting the receipt rechecks the layer that links to it, on another
    // artboard.
    let expect = project.expect(&[], true);
    let scope = project.write(
        expect,
        vec![Op::DeleteArtboard(DeleteArtboard {
            artboard_id: project.receipt.clone(),
        })],
    );
    assert!(
        scope
            .artboards
            .get(&project.cart)
            .is_some_and(|nodes| nodes.as_ref().is_some_and(|ids| ids.contains(&project.pay))),
        "{scope:#?}"
    );
    let broken = project.open(BROKEN);
    assert_eq!(broken.len(), 1, "{:#?}", project.issues);
    assert_eq!(broken[0].node_id.as_ref(), Some(&project.pay));
    assert_eq!(broken[0].artboard_id.as_ref(), Some(&project.cart));
    assert!(broken[0].message.contains("ab_receipt01"));

    // Putting the screen back with the same ID mends the link.
    let expect = project.expect(&[], true);
    project.write(
        expect,
        vec![Op::CreateArtboard(CreateArtboard {
            id: Some(project.receipt.clone()),
            page_id: PageId::parse("pg_checkout1").expect("id"),
            name: "Receipt".into(),
            x: 0.0,
            y: 0.0,
            width: 390.0,
            height: 844.0,
            modes: BTreeMap::new(),
        })],
    );
    assert!(project.open(BROKEN).is_empty(), "{:#?}", project.issues);
    assert!(
        project.writer.read(|doc| doc.node(&project.pay).is_some()),
        "the linking layer was never touched"
    );
}
