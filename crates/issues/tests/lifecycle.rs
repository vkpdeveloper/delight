//! The issue list across real writes: a finding on an agent's change,
//! its fix, an exception and the edit that invalidates it.

use delight_engine::{DocumentRead, Engine, MemoryDocument, ProjectWriter, Role, WriteContext};
use delight_issues::{
    ExceptionReach, IssueChecker, RecheckScope, Revalidator, checks_actor, exception_op, filtered,
    issue_commit, only_issues, own_unresolved, safe_fix,
};
use delight_lint::ShadcnLint;
use delight_protocol::mcp::IssueFilter;
use delight_protocol::sync::Change;
use delight_protocol::{
    Actor, ActorId, ActorKind, AgentInfo, AgentSessionId, ArtboardId, CheckStatus, ClientInfo,
    ClientKind, Expectations, Issue, IssueStatus, NodeId, Op, OperationId, PatchNode, ProjectId,
    PropKey, PropValue, WriteRequest,
};
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

const NOW: &str = "2026-12-18T10:00:00Z";
const RULE: &str = "no-raw-colors";

struct Project {
    writer: ProjectWriter<MemoryDocument>,
    project: ProjectId,
    artboard: ArtboardId,
    card: NodeId,
    title: NodeId,
    issues: Vec<Issue>,
    revalidator: Revalidator,
    /// What the last write asked to be checked again.
    last_scope: RecheckScope,
}

fn agent(name: &str, client: ClientKind, client_name: &str) -> Actor {
    Actor {
        id: ActorId::generate(),
        kind: ActorKind::Agent,
        display_name: name.into(),
        color: "#f59e0b".into(),
        agent: Some(AgentInfo {
            session_id: AgentSessionId::generate(),
            client: ClientInfo {
                name: client_name.into(),
                version: "1.0.0".into(),
            },
            client_kind: client,
            model: "gpt-6.3-astra".into(),
            reasoning_effort: "low".into(),
        }),
    }
}

fn person(name: &str) -> Actor {
    Actor {
        id: ActorId::generate(),
        kind: ActorKind::Person,
        display_name: name.into(),
        color: "#2563eb".into(),
        agent: None,
    }
}

impl Project {
    fn new() -> Self {
        let project = ProjectId::parse("prj_issues0001").expect("id");
        let artboard = ArtboardId::parse("ab_settings01").expect("id");
        let card = NodeId::parse("n_card00001").expect("id");
        let title = NodeId::parse("n_title0001").expect("id");
        let mut doc = MemoryDocument::new(project.clone(), "Billing");
        doc.seed_revisions(0, 1, 1);
        doc.seed_page(
            serde_json::from_value(
                json!({ "id": "pg_settings1", "name": "Settings", "order": "a0" }),
            )
            .expect("page"),
        );
        doc.seed_artboard(
            serde_json::from_value(json!({
                "id": artboard, "pageId": "pg_settings1", "name": "Billing", "order": "a0",
                "x": 0, "y": 0, "width": 1280, "height": 800, "revision": 1,
                "modes": {}, "locked": false
            }))
            .expect("artboard"),
        );
        for (node, name, order) in [(&card, "Plan card", "a0"), (&title, "Title", "a1")] {
            doc.seed_node(
                serde_json::from_value(json!({
                    "id": node, "artboardId": artboard, "order": order, "kind": "frame",
                    "name": name, "visible": true, "locked": false, "props": {},
                    "lastEditedRevision": 1
                }))
                .expect("node"),
            );
        }
        doc.seed_collection(
            serde_json::from_value(json!({
                "id": "col_theme0001", "name": "Theme",
                "modes": [{ "id": "mode_light001", "name": "Light" }],
                "defaultModeId": "mode_light001", "order": "a0"
            }))
            .expect("collection"),
        );
        doc.seed_variable(
            serde_json::from_value(json!({
                "id": "var_primary1", "collectionId": "col_theme0001", "name": "primary",
                "type": "color", "tier": "semantic",
                "values": { "mode_light001": { "kind": "color", "value": "#2563eb" } },
                "cssName": "--primary", "description": "", "revision": 1
            }))
            .expect("variable"),
        );
        let checker = IssueChecker::new(
            checks_actor(),
            ShadcnLint::disabled(),
            Arc::new(delight_engine::NoTsx),
        );
        Self {
            writer: ProjectWriter::new(doc, Engine::new().with_checker(checker)),
            project,
            artboard,
            card,
            title,
            issues: Vec::new(),
            revalidator: Revalidator::new(checks_actor()),
            last_scope: RecheckScope::default(),
        }
    }

    fn revisions(&self, library: bool) -> Expectations {
        self.writer.read(|doc| Expectations {
            generation: doc.project().generation,
            artboards: if library {
                BTreeMap::new()
            } else {
                BTreeMap::from([(
                    self.artboard.clone(),
                    doc.artboard(&self.artboard).expect("artboard").revision,
                )])
            },
            library: library.then(|| doc.project().library_revision),
            document: None,
        })
    }

    /// Writes `ops` as `actor`, then rechecks and stores the result the
    /// way the runtime does.
    fn write(&mut self, actor: &Actor, ops: Vec<Op>, library: bool) -> delight_issues::Recheck {
        let request = WriteRequest {
            project_id: self.project.clone(),
            operation_id: OperationId::generate(),
            expect: self.revisions(library),
            ops,
            dry_run: false,
            label: None,
        };
        let outcome = self
            .writer
            .write(&WriteContext::new(actor.clone(), Role::Editor), &request)
            .expect("write");
        assert_eq!(
            outcome.result.checks.shadcn,
            CheckStatus::Unavailable(delight_protocol::CheckNotRun {
                reason: "lint_runner_missing".into()
            }),
            "no runner here, so the check is unavailable, never passed"
        );
        let commit = outcome.commit.expect("committed");
        let scope = self
            .writer
            .read(|doc| RecheckScope::from_commit(doc, &commit));
        let recheck = self
            .writer
            .read(|doc| self.revalidator.recheck(doc, &self.issues, &scope, NOW));
        self.last_scope = scope;
        if !recheck.is_unchanged() {
            let stored = self
                .writer
                .read(|doc| issue_commit(doc, &checks_actor(), recheck.changes.clone()));
            assert!(only_issues(&stored.changes));
            assert_eq!(stored.actor_id, checks_actor());
        }
        self.issues = recheck.issues.clone();
        recheck
    }

    fn paint(&self, node: &NodeId, color: &str) -> Op {
        Op::PatchNode(PatchNode {
            node_id: node.clone(),
            name: None,
            visible: None,
            locked: None,
            set: BTreeMap::from([(
                PropKey::new("fill"),
                serde_json::from_value::<PropValue>(json!({ "kind": "color", "value": color }))
                    .expect("color"),
            )]),
            unset: Vec::new(),
            interactions: None,
        })
    }

    fn rename(&self, node: &NodeId, name: &str) -> Op {
        Op::PatchNode(PatchNode {
            node_id: node.clone(),
            name: Some(name.into()),
            visible: None,
            locked: None,
            set: BTreeMap::new(),
            unset: Vec::new(),
            interactions: None,
        })
    }

    fn finding(&self, node: &NodeId) -> Option<&Issue> {
        self.issues
            .iter()
            .find(|issue| issue.rule == RULE && issue.node_id.as_ref() == Some(node))
    }
}

#[test]
fn a_fixed_finding_resolves_and_then_leaves_the_list() {
    let mut project = Project::new();
    let codex = agent("Amber Falcon", ClientKind::Codex, "codex-mcp-client");
    let card = project.card.clone();
    project.write(&codex, vec![project.paint(&card, "#2563eb")], false);

    let finding = project.finding(&card).expect("raw color found").clone();
    assert_eq!(finding.status, IssueStatus::Open);
    assert_eq!(finding.change_author.as_ref(), Some(&codex.id));
    assert_eq!(finding.reported_by, checks_actor());
    let fix = safe_fix(&finding).expect("bind the primary token").clone();

    let kuru = person("Kuru");
    project.write(&kuru, fix.ops, false);
    let after = project.finding(&card).expect("kept as resolved");
    assert_eq!(after.status, IssueStatus::Resolved);
    assert_eq!(after.id, finding.id, "the same finding, now resolved");

    let title = project.title.clone();
    let recheck = project.write(&kuru, vec![project.rename(&title, "Heading")], false);
    assert!(
        project.finding(&card).is_none(),
        "resolved findings leave on the next check"
    );
    assert!(recheck.changes.iter().any(|change| matches!(
        change,
        Change::IssueRemoved(removed) if removed.id == finding.id.0
    )));
}

#[test]
fn an_exception_reopens_when_its_layer_is_edited() {
    let mut project = Project::new();
    let codex = agent("Amber Falcon", ClientKind::Codex, "codex-mcp-client");
    let card = project.card.clone();
    let title = project.title.clone();
    project.write(&codex, vec![project.paint(&card, "#123456")], false);
    let finding = project.finding(&card).expect("found").clone();

    let kuru = person("Kuru");
    let op =
        exception_op(&finding, ExceptionReach::Layer, "Brand partner color").expect("exception op");
    project.write(&kuru, vec![op], true);
    assert_eq!(
        project.finding(&card).expect("still listed").status,
        IssueStatus::Excepted
    );

    // An edit elsewhere on the artboard leaves the exception alone.
    project.write(&kuru, vec![project.rename(&title, "Heading")], false);
    assert_eq!(
        project.finding(&card).expect("still listed").status,
        IssueStatus::Excepted
    );

    // An edit to the excepted layer invalidates it.
    let recheck = project.write(&kuru, vec![project.rename(&card, "Partner card")], false);
    let reopened = project.finding(&card).expect("still listed");
    assert_eq!(reopened.status, IssueStatus::Open);
    assert_eq!(reopened.id, finding.id);
    assert_eq!(recheck.reopened.len(), 1);
}

#[test]
fn an_agent_sees_only_findings_on_its_own_changes() {
    let mut project = Project::new();
    let codex = agent("Amber Falcon", ClientKind::Codex, "codex-mcp-client");
    let other = agent("Cobalt Heron", ClientKind::ClaudeCode, "claude-code");
    let card = project.card.clone();
    let title = project.title.clone();
    project.write(&codex, vec![project.paint(&card, "#123456")], false);
    project.write(&other, vec![project.paint(&title, "#654321")], false);

    let by_codex = filtered(
        &project.issues,
        &IssueFilter {
            actor_id: Some(codex.id.clone()),
            ..IssueFilter::default()
        },
    );
    assert!(!by_codex.is_empty());
    assert!(
        by_codex
            .iter()
            .all(|issue| issue.change_author.as_ref() == Some(&codex.id))
    );
    assert!(
        by_codex
            .iter()
            .any(|issue| issue.node_id.as_ref() == Some(&card))
    );

    let own = own_unresolved(&project.issues, &other.id);
    assert!(
        own.iter()
            .all(|issue| issue.node_id.as_ref() == Some(&title))
    );
    assert!(!own.is_empty());
}

#[test]
fn removing_a_layer_drops_its_findings() {
    let mut project = Project::new();
    let codex = agent("Amber Falcon", ClientKind::Codex, "codex-mcp-client");
    let card = project.card.clone();
    project.write(&codex, vec![project.paint(&card, "#123456")], false);
    assert!(project.finding(&card).is_some());
    project.write(
        &codex,
        vec![Op::DeleteNodes(delight_protocol::DeleteNodes {
            node_ids: vec![card.clone()],
        })],
        false,
    );
    assert!(project.finding(&card).is_none());
}

#[test]
fn an_edit_to_one_layer_rechecks_only_that_layer() {
    let mut project = Project::new();
    let codex = agent("Amber Falcon", ClientKind::Codex, "codex-mcp-client");
    let card = project.card.clone();
    let recheck = project.write(&codex, vec![project.paint(&card, "#123456")], false);
    assert_eq!(
        project.last_scope.artboards,
        BTreeMap::from([(
            project.artboard.clone(),
            Some(BTreeSet::from([card.clone()]))
        )]),
        "the artboard only took a new revision, so only the painted layer is linted"
    );
    assert!(recheck.checked.contains_key(&project.artboard));
    assert!(project.finding(&card).is_some());
}

#[test]
fn resizing_an_artboard_rechecks_it_whole() {
    let mut project = Project::new();
    let kuru = person("Kuru");
    let op = Op::UpdateArtboard(delight_protocol::UpdateArtboard {
        artboard_id: project.artboard.clone(),
        name: None,
        x: None,
        y: None,
        width: Some(1440.0),
        height: None,
        modes: None,
        locked: None,
        flow: None,
        remove_flow: false,
    });
    project.write(&kuru, vec![op], false);
    assert_eq!(
        project.last_scope.artboards,
        BTreeMap::from([(project.artboard.clone(), None)]),
        "the artboard's own record changed, so all of it is linted"
    );
}
