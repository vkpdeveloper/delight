//! The rendered checks, from recorded render reports.
//!
//! The reports in `fixtures/` are what the render page measured for the
//! Billing artboard at 390 px: once with a long invoice number on one line,
//! once after it was allowed to wrap.

use delight_protocol::mcp::{InspectCheck, ModeSelection};
use delight_protocol::{
    Artboard, CheckStatus, Enforcement, IssueSource, Node, NodeId, Policy, ProjectId, RuleConfig,
    RuleLevel, Severity,
};
use delight_render::color::Rgba;
use delight_render::report::{AxeNode, AxeViolation, NodeMetrics, TextSample};
use delight_render::{AnalysisInput, PageReport, RENDERER_ACTOR, RenderPayload, analyze};

const PAYLOAD: &str = include_str!("../fixtures/payload-billing-invoice.json");
const OVERFLOWING: &str = include_str!("../fixtures/page-report-invoice-390-overflow.json");
const WRAPPED: &str = include_str!("../fixtures/page-report-invoice-390-wrapped.json");

const CREATED_AT: &str = "2026-12-18T00:00:00.000Z";

fn payload() -> RenderPayload {
    serde_json::from_str(PAYLOAD).expect("the payload fixture parses")
}

fn report(json: &str) -> PageReport {
    serde_json::from_str(json).expect("the report fixture parses")
}

fn invoice() -> NodeId {
    NodeId("n_invoicenum01".into())
}

struct Case {
    project: ProjectId,
    artboard: Artboard,
    nodes: Vec<Node>,
    modes: ModeSelection,
    policy: Option<Policy>,
    scope: Option<NodeId>,
    checks: Vec<InspectCheck>,
}

impl Case {
    fn billing() -> Self {
        let payload = payload();
        Self {
            project: payload.project_id,
            modes: payload.artboard.modes.clone(),
            artboard: payload.artboard,
            nodes: payload.nodes,
            policy: None,
            scope: None,
            checks: Vec::new(),
        }
    }

    fn run(&self, report: &PageReport) -> delight_render::Analysis {
        analyze(
            &AnalysisInput {
                project_id: &self.project,
                artboard: &self.artboard,
                nodes: &self.nodes,
                policy: self.policy.as_ref(),
                width: 390.0,
                modes: &self.modes,
                state: None,
                scope: self.scope.as_ref(),
                checks: &self.checks,
                created_at: CREATED_AT,
            },
            report,
        )
    }
}

fn policy(rule: &str, level: RuleLevel) -> Policy {
    Policy {
        enforcement: Enforcement::Guided,
        rules: vec![RuleConfig {
            rule: rule.into(),
            level,
            allow: Vec::new(),
        }],
    }
}

#[test]
fn a_long_invoice_number_overflows_at_390_and_is_reported_against_its_node() {
    let analysis = Case::billing().run(&report(OVERFLOWING));

    let overflow: Vec<_> = analysis
        .issues
        .iter()
        .filter(|issue| issue.rule == "overflow")
        .collect();
    assert_eq!(overflow.len(), 1, "only the innermost cause is reported");
    let issue = overflow[0];
    assert_eq!(issue.node_id.as_ref(), Some(&invoice()));
    assert_eq!(issue.source, IssueSource::Render);
    assert_eq!(issue.severity, Severity::Warning);
    assert_eq!(issue.revision, 7);
    assert_eq!(issue.reported_by.0, RENDERER_ACTOR);
    assert_eq!(
        issue.change_author.as_ref().map(|actor| actor.0.as_str()),
        Some("act_amberfalcon01")
    );
    assert_eq!(
        issue.message,
        "Invoice number's content spills out of its box by 49 px at 390 px; let it wrap or give it room."
    );
    let conditions = issue.conditions.as_ref().expect("conditions are recorded");
    assert_eq!(conditions.width, Some(390.0));
    assert_eq!(conditions.modes, Case::billing().modes);
    assert_eq!(conditions.state, None);

    let boxed = analysis
        .layout
        .iter()
        .find(|layout| layout.node_id == invoice())
        .expect("the invoice number has a layout box");
    assert!(boxed.overflows);
    assert_eq!((boxed.x, boxed.y, boxed.width), (24.0, 72.0, 342.0));
    assert!(
        analysis
            .layout
            .iter()
            .find(|layout| layout.node_id.as_str() == "n_billingmain1")
            .is_some_and(|layout| layout.overflows),
        "the container's box shows the spill too"
    );
    assert_eq!(
        analysis.result,
        CheckStatus::Failed(delight_protocol::CheckFailed { issue_count: 1 })
    );
}

#[test]
fn the_finding_clears_once_the_invoice_number_wraps() {
    let analysis = Case::billing().run(&report(WRAPPED));
    assert!(analysis.issues.is_empty(), "{:?}", analysis.issues);
    assert!(analysis.layout.iter().all(|layout| !layout.overflows));
    assert_eq!(analysis.result, CheckStatus::Passed);
}

#[test]
fn an_off_rule_reports_nothing_and_passes() {
    let mut case = Case::billing();
    case.policy = Some(policy("overflow", RuleLevel::Off));
    let analysis = case.run(&report(OVERFLOWING));
    assert!(analysis.issues.is_empty());
    assert_eq!(analysis.result, CheckStatus::Passed);
}

#[test]
fn a_suggestion_is_reported_but_does_not_fail_the_check() {
    let mut case = Case::billing();
    case.policy = Some(policy("overflow", RuleLevel::Suggestion));
    let analysis = case.run(&report(OVERFLOWING));
    assert_eq!(analysis.issues.len(), 1);
    assert_eq!(analysis.issues[0].severity, Severity::Suggestion);
    assert_eq!(analysis.result, CheckStatus::Passed);
}

#[test]
fn a_scoped_inspect_only_reports_inside_its_node() {
    let mut case = Case::billing();
    case.scope = Some(NodeId("n_billingtitle".into()));
    let analysis = case.run(&report(OVERFLOWING));
    assert!(analysis.issues.is_empty());
    assert_eq!(analysis.layout.len(), 1);
    assert_eq!(analysis.layout[0].node_id.as_str(), "n_billingtitle");

    case.scope = Some(NodeId("n_billingmain1".into()));
    let analysis = case.run(&report(OVERFLOWING));
    assert_eq!(analysis.issues.len(), 1);
    assert_eq!(analysis.layout.len(), 3);
}

#[test]
fn only_the_requested_checks_run() {
    let mut case = Case::billing();
    case.checks = vec![InspectCheck::Contrast];
    let analysis = case.run(&report(OVERFLOWING));
    assert!(analysis.issues.is_empty());
    assert!(analysis.layout.is_empty());
    assert_eq!(analysis.result, CheckStatus::Passed);

    case.checks = vec![InspectCheck::Layout];
    let analysis = case.run(&report(OVERFLOWING));
    assert!(analysis.issues.is_empty());
    assert_eq!(analysis.layout.len(), 3);
}

fn metric(id: &str, parent: Option<&str>, x: f64, width: f64) -> NodeMetrics {
    NodeMetrics {
        node_id: NodeId(id.into()),
        parent_id: parent.map(|parent| NodeId(parent.into())),
        x,
        y: 0.0,
        width,
        height: 20.0,
        client_width: width,
        client_height: 20.0,
        scroll_width: width,
        scroll_height: 20.0,
        overflow_x: "visible".into(),
        overflow_y: "visible".into(),
        text_overflow: "clip".into(),
        out_of_flow: false,
        shown: true,
    }
}

#[test]
fn text_clipped_without_an_ellipsis_is_cut_off_but_with_one_it_is_fine() {
    let mut page = report(WRAPPED);
    let invoice = page
        .nodes
        .iter_mut()
        .find(|metric| metric.node_id.as_str() == "n_invoicenum01")
        .expect("invoice metrics");
    invoice.overflow_x = "hidden".into();
    invoice.scroll_width = 420.0;
    let analysis = Case::billing().run(&page);
    assert_eq!(analysis.issues.len(), 1);
    assert!(
        analysis.issues[0].message.contains("cut off by 78 px"),
        "{}",
        analysis.issues[0].message
    );

    let invoice = page
        .nodes
        .iter_mut()
        .find(|metric| metric.node_id.as_str() == "n_invoicenum01")
        .expect("invoice metrics");
    invoice.text_overflow = "ellipsis".into();
    let analysis = Case::billing().run(&page);
    assert!(analysis.issues.is_empty(), "{:?}", analysis.issues);
}

#[test]
fn a_node_past_the_artboard_edge_is_reported_unless_it_is_out_of_flow() {
    let mut page = report(WRAPPED);
    page.nodes.push(metric(
        "n_billingbtn01",
        Some("n_billingmain1"),
        300.0,
        120.0,
    ));
    let mut case = Case::billing();
    case.nodes.push(Node {
        id: NodeId("n_billingbtn01".into()),
        name: "Upgrade".into(),
        ..case.nodes[1].clone()
    });
    let analysis = case.run(&page);
    assert_eq!(analysis.issues.len(), 1);
    assert_eq!(
        analysis.issues[0].node_id.as_ref().map(NodeId::as_str),
        Some("n_billingbtn01")
    );
    assert!(
        analysis.issues[0]
            .message
            .contains("reaches 30 px past its container's edge"),
        "{}",
        analysis.issues[0].message
    );

    page.nodes.last_mut().expect("button").out_of_flow = true;
    let analysis = case.run(&page);
    assert!(analysis.issues.is_empty());
}

#[test]
fn low_contrast_text_is_reported_with_its_ratio() {
    let mut page = report(WRAPPED);
    page.text[1].color = Rgba::rgb(170.0, 170.0, 170.0);
    let analysis = Case::billing().run(&page);
    assert_eq!(analysis.issues.len(), 1);
    let issue = &analysis.issues[0];
    assert_eq!(issue.rule, "contrast");
    assert_eq!(issue.node_id.as_ref(), Some(&invoice()));
    assert_eq!(
        issue.message,
        "Invoice number's text (#aaaaaa on #ffffff) is 2.32:1; it needs 4.5:1."
    );

    // Large text only needs 3:1, and #949494 on white is 3.03:1.
    page.text[1].color = Rgba::rgb(148.0, 148.0, 148.0);
    page.text[1].font_size = 24.0;
    let analysis = Case::billing().run(&page);
    assert!(analysis.issues.is_empty(), "{:?}", analysis.issues);
}

#[test]
fn text_on_an_unknown_background_is_at_most_a_suggestion() {
    let mut page = report(WRAPPED);
    page.text[1].background_known = false;
    let mut case = Case::billing();
    case.policy = Some(policy("contrast", RuleLevel::Blocking));
    let analysis = case.run(&page);
    assert_eq!(analysis.issues.len(), 1);
    assert_eq!(analysis.issues[0].severity, Severity::Suggestion);
    assert_eq!(analysis.result, CheckStatus::Passed);
}

#[test]
fn axe_findings_map_to_delight_rules_once_per_node() {
    let mut page = report(WRAPPED);
    let node = |id: Option<&str>| AxeNode {
        node_id: id.map(|id| NodeId(id.into())),
        summary: "Fix any of the following: Element does not have inner text".into(),
    };
    page.accessibility = Some(vec![
        AxeViolation {
            id: "button-name".into(),
            impact: Some("critical".into()),
            help: "Buttons must have discernible text".into(),
            nodes: vec![node(Some("n_billingtitle")), node(Some("n_billingtitle"))],
        },
        AxeViolation {
            id: "target-size".into(),
            impact: Some("serious".into()),
            help: "All touch targets must be 24px large, or leave sufficient space.".into(),
            nodes: vec![node(None)],
        },
        AxeViolation {
            id: "region".into(),
            impact: Some("moderate".into()),
            help: "All page content should be contained by landmarks".into(),
            nodes: vec![node(Some("n_billingmain1"))],
        },
    ]);
    let analysis = Case::billing().run(&page);
    let rules: Vec<_> = analysis
        .issues
        .iter()
        .map(|issue| issue.rule.as_str())
        .collect();
    assert_eq!(rules, ["accessible-name", "target-size"]);
    assert_eq!(
        analysis.issues[0].message,
        "Title: Buttons must have discernible text. Fix any of the following: Element does not have inner text"
    );
    assert_eq!(analysis.issues[1].node_id, None);
    assert!(analysis.issues[1].message.starts_with("Billing: "));
    assert_eq!(
        analysis.result,
        CheckStatus::Failed(delight_protocol::CheckFailed { issue_count: 2 })
    );
}

#[test]
fn a_missing_accessibility_run_is_unavailable_not_passed() {
    let mut page = report(WRAPPED);
    page.accessibility = None;
    page.accessibility_error = Some("axe-core failed to load".into());
    let analysis = Case::billing().run(&page);
    assert!(analysis.issues.is_empty());
    match analysis.result {
        CheckStatus::Unavailable(not_run) => {
            assert!(not_run.reason.starts_with("render_unavailable"));
            assert!(not_run.reason.contains("axe-core failed to load"));
        }
        other => panic!("expected unavailable, got {other:?}"),
    }

    // Without the accessibility check, nothing is missing.
    let mut case = Case::billing();
    case.checks = vec![InspectCheck::Overflow, InspectCheck::Contrast];
    assert_eq!(case.run(&page).result, CheckStatus::Passed);
}

#[test]
fn hidden_nodes_are_not_checked() {
    let mut page = report(OVERFLOWING);
    for metric in &mut page.nodes {
        if metric.node_id == invoice() {
            metric.shown = false;
        }
    }
    page.text[1].color = Rgba::rgb(250.0, 250.0, 250.0);
    let analysis = Case::billing().run(&page);
    let invoice_issues = analysis
        .issues
        .iter()
        .filter(|issue| issue.node_id.as_ref() == Some(&invoice()))
        .count();
    assert_eq!(invoice_issues, 0);
}

#[test]
fn the_payload_carries_the_artboard_and_conditions() {
    let payload = payload();
    assert_eq!(payload.width, 390.0);
    assert_eq!(payload.artboard.width, 390.0);
    assert_eq!(payload.nodes.len(), 3);
    let back: RenderPayload =
        serde_json::from_value(serde_json::to_value(&payload).expect("serializes"))
            .expect("round trips");
    assert_eq!(back.job_id, payload.job_id);
    assert_eq!(back.checks, payload.checks);
}
