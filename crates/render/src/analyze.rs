//! Turns a page's measurements into layout boxes, findings and a status.
//!
//! - **Overflow.** A node's content spills out of its own box (its scroll
//!   size is larger than its client size while overflow is visible), text is
//!   cut off without an ellipsis, or an in-flow node reaches past its
//!   parent's box or the artboard's edge. Only the innermost cause is
//!   reported, so one long invoice number is one finding on its own node,
//!   not one on every ancestor.
//! - **Contrast.** Text against the first solid background behind it, at
//!   4.5:1, or 3:1 for large text (WCAG 2.2 AA).
//! - **Accessible semantics.** axe-core's name and target-size rules, mapped
//!   to Delight's `accessible-name` and `target-size`.
//!
//! Severity comes from the project's policy; a rule set to `off` reports
//! nothing. A check that was asked for and couldn't run makes the render
//! `unavailable`, never `passed`.

use crate::color::{contrast_ratio, floor2, required_ratio};
use crate::report::{NodeMetrics, PageReport};
use delight_protocol::mcp::{InspectCheck, LayoutBox, ModeSelection};
use delight_protocol::{
    ActorId, Artboard, CheckFailed, CheckNotRun, CheckStatus, Issue, IssueId, IssueSource,
    IssueStatus, Node, NodeId, Policy, PreviewConditions, ProjectId, RuleLevel, Severity,
};
use std::collections::{BTreeMap, BTreeSet, HashMap};

/// The actor rendered findings are reported by.
pub const RENDERER_ACTOR: &str = "act_delightsystem";

/// Pixels of slack before a box counts as overflowing, for subpixel layout.
pub const TOLERANCE_PX: f64 = 1.0;

/// axe-core rules that check an element's accessible name.
pub const NAME_RULES: &[&str] = &[
    "area-alt",
    "aria-command-name",
    "aria-dialog-name",
    "aria-input-field-name",
    "aria-meter-name",
    "aria-progressbar-name",
    "aria-toggle-field-name",
    "aria-tooltip-name",
    "button-name",
    "image-alt",
    "input-button-name",
    "input-image-alt",
    "label",
    "link-name",
    "object-alt",
    "role-img-alt",
    "select-name",
    "summary-name",
    "svg-img-alt",
];

/// axe-core rules that check target size.
pub const TARGET_RULES: &[&str] = &["target-size"];

/// The Delight rule an axe-core rule reports under, if it is one we run.
pub fn delight_rule_for_axe(axe_rule: &str) -> Option<&'static str> {
    if NAME_RULES.contains(&axe_rule) {
        Some("accessible-name")
    } else if TARGET_RULES.contains(&axe_rule) {
        Some("target-size")
    } else {
        None
    }
}

/// What one render is checked against.
#[derive(Clone, Debug)]
pub struct AnalysisInput<'a> {
    pub project_id: &'a ProjectId,
    pub artboard: &'a Artboard,
    pub nodes: &'a [Node],
    pub policy: Option<&'a Policy>,
    pub width: f64,
    /// The modes the render was shown in, the artboard's own with the
    /// requested overrides on top.
    pub modes: &'a ModeSelection,
    pub state: Option<&'a str>,
    /// Limit layout and findings to this node's subtree.
    pub scope: Option<&'a NodeId>,
    pub checks: &'a [InspectCheck],
    pub created_at: &'a str,
}

/// The outcome of one render.
#[derive(Clone, Debug, PartialEq)]
pub struct Analysis {
    pub result: CheckStatus,
    pub layout: Vec<LayoutBox>,
    pub issues: Vec<Issue>,
}

/// The level a rule runs at, from the policy; `warning` when unset.
pub fn rule_level(policy: Option<&Policy>, rule: &str) -> RuleLevel {
    policy
        .and_then(|policy| policy.rules.iter().find(|config| config.rule == rule))
        .map(|config| config.level)
        .unwrap_or(RuleLevel::Warning)
}

fn severity(level: RuleLevel) -> Option<Severity> {
    match level {
        RuleLevel::Off => None,
        RuleLevel::Suggestion => Some(Severity::Suggestion),
        RuleLevel::Warning => Some(Severity::Warning),
        RuleLevel::Blocking => Some(Severity::Blocking),
    }
}

/// Every node in `scope`'s subtree, scope included, by the page's
/// ancestry. `None` means every node.
fn in_scope(
    report: &PageReport,
    nodes: &[Node],
    scope: Option<&NodeId>,
) -> Option<BTreeSet<NodeId>> {
    let scope = scope?;
    let mut parents: HashMap<&NodeId, Option<&NodeId>> = HashMap::new();
    for node in nodes {
        parents.insert(&node.id, node.parent_id.as_ref());
    }
    for metric in &report.nodes {
        parents
            .entry(&metric.node_id)
            .or_insert(metric.parent_id.as_ref());
    }
    let mut kept = BTreeSet::new();
    for id in parents.keys() {
        let mut current = Some(*id);
        let mut steps = 0;
        while let Some(at) = current {
            if at == scope {
                kept.insert((*id).clone());
                break;
            }
            steps += 1;
            if steps > 10_000 {
                break;
            }
            current = parents.get(at).copied().flatten();
        }
    }
    kept.insert(scope.clone());
    Some(kept)
}

/// Why a node overflows, if it does.
#[derive(Clone, Debug, PartialEq)]
enum Overflow {
    /// Content spills out of the node's box by this many pixels.
    Spills { x: f64, y: f64 },
    /// Text is cut off by `overflow: hidden` without an ellipsis.
    CutOff { x: f64 },
    /// The node reaches past its parent's right edge.
    PastParent { by: f64 },
    /// The node reaches past the artboard's right edge.
    PastArtboard { by: f64 },
}

fn clips(overflow: &str) -> bool {
    matches!(overflow, "hidden" | "clip")
}

fn scrolls(overflow: &str) -> bool {
    matches!(overflow, "auto" | "scroll")
}

fn overflow_of(
    metric: &NodeMetrics,
    parent: Option<&NodeMetrics>,
    artboard_width: f64,
    is_text: bool,
) -> Option<Overflow> {
    if !metric.shown {
        return None;
    }
    let spill_x = metric.scroll_width - metric.client_width;
    let spill_y = metric.scroll_height - metric.client_height;
    let spills_x = spill_x > TOLERANCE_PX && metric.overflow_x == "visible";
    let spills_y = spill_y > TOLERANCE_PX && metric.overflow_y == "visible";
    if (spills_x || spills_y) && metric.client_width > 0.0 {
        return Some(Overflow::Spills {
            x: if spills_x { spill_x } else { 0.0 },
            y: if spills_y { spill_y } else { 0.0 },
        });
    }
    if is_text
        && clips(&metric.overflow_x)
        && metric.text_overflow != "ellipsis"
        && spill_x > TOLERANCE_PX
    {
        return Some(Overflow::CutOff { x: spill_x });
    }
    if metric.out_of_flow {
        return None;
    }
    let right = metric.x + metric.width;
    if let Some(parent) = parent
        && !scrolls(&parent.overflow_x)
        && !clips(&parent.overflow_x)
    {
        let parent_right = parent.x + parent.width;
        if right - parent_right > TOLERANCE_PX {
            return Some(Overflow::PastParent {
                by: right - parent_right,
            });
        }
    }
    if right - artboard_width > TOLERANCE_PX {
        return Some(Overflow::PastArtboard {
            by: right - artboard_width,
        });
    }
    None
}

fn px(value: f64) -> String {
    let rounded = (value * 10.0).round() / 10.0;
    if rounded.fract() == 0.0 {
        format!("{rounded:.0} px")
    } else {
        format!("{rounded:.1} px")
    }
}

fn overflow_message(name: &str, overflow: &Overflow, width: f64) -> String {
    let at = px(width);
    match overflow {
        Overflow::Spills { x, y } if *x > 0.0 && *y > 0.0 => format!(
            "{name}'s content spills out of its box by {} across and {} down at {at}.",
            px(*x),
            px(*y)
        ),
        Overflow::Spills { y, .. } if *y > 0.0 => format!(
            "{name}'s content spills out of the bottom of its box by {} at {at}.",
            px(*y)
        ),
        Overflow::Spills { x, .. } => format!(
            "{name}'s content spills out of its box by {} at {at}; let it wrap or give it room.",
            px(*x)
        ),
        Overflow::CutOff { x } => format!(
            "{name}'s text is cut off by {} at {at} without an ellipsis.",
            px(*x)
        ),
        Overflow::PastParent { by } => format!(
            "{name} reaches {} past its container's edge at {at}.",
            px(*by)
        ),
        Overflow::PastArtboard { by } => format!(
            "{name} reaches {} past the artboard's edge at {at}.",
            px(*by)
        ),
    }
}

struct Finder<'a> {
    input: &'a AnalysisInput<'a>,
    nodes: HashMap<&'a NodeId, &'a Node>,
    scope: Option<BTreeSet<NodeId>>,
    issues: Vec<Issue>,
}

impl Finder<'_> {
    fn wanted(&self, node: &NodeId) -> bool {
        self.scope.as_ref().is_none_or(|scope| scope.contains(node))
    }

    fn name(&self, node: &NodeId) -> String {
        self.nodes
            .get(node)
            .map(|node| node.name.clone())
            .filter(|name| !name.trim().is_empty())
            .unwrap_or_else(|| node.as_str().to_owned())
    }

    fn report(&mut self, rule: &str, node: Option<&NodeId>, message: String) {
        self.report_at_most(rule, node, message, Severity::Blocking);
    }

    /// Reports at the policy's severity, but no more severe than `cap`.
    fn report_at_most(
        &mut self,
        rule: &str,
        node: Option<&NodeId>,
        message: String,
        cap: Severity,
    ) {
        let Some(severity) = severity(rule_level(self.input.policy, rule)) else {
            return;
        };
        // `Severity` orders Blocking < Warning < Suggestion.
        let severity = severity.max(cap);
        if let Some(node) = node
            && !self.wanted(node)
        {
            return;
        }
        let record = node.and_then(|id| self.nodes.get(id).copied());
        let issue = Issue {
            id: IssueId::generate(),
            project_id: self.input.project_id.clone(),
            source: IssueSource::Render,
            rule: rule.to_owned(),
            severity,
            status: IssueStatus::Open,
            message,
            page_id: Some(self.input.artboard.page_id.clone()),
            artboard_id: Some(self.input.artboard.id.clone()),
            node_id: node.cloned(),
            component_id: record
                .and_then(|node| node.instance.as_ref())
                .map(|instance| instance.component_id.clone()),
            revision: self.input.artboard.revision,
            change_author: record
                .and_then(|node| node.last_edited_by.clone())
                .or_else(|| self.input.artboard.last_edited_by.clone()),
            reported_by: ActorId(RENDERER_ACTOR.into()),
            conditions: Some(PreviewConditions {
                width: Some(self.input.width),
                modes: self.input.modes.clone(),
                state: self.input.state.map(str::to_owned),
            }),
            suggestions: Vec::new(),
            root_cause: None,
            created_at: self.input.created_at.to_owned(),
        };
        self.issues.push(issue);
    }
}

fn wants(checks: &[InspectCheck], check: InspectCheck) -> bool {
    checks.is_empty() || checks.contains(&check)
}

/// Checks one render.
pub fn analyze(input: &AnalysisInput<'_>, report: &PageReport) -> Analysis {
    let nodes: HashMap<&NodeId, &Node> = input.nodes.iter().map(|node| (&node.id, node)).collect();
    let mut finder = Finder {
        input,
        nodes,
        scope: in_scope(report, input.nodes, input.scope),
        issues: Vec::new(),
    };
    let metrics: HashMap<&NodeId, &NodeMetrics> =
        report.nodes.iter().map(|m| (&m.node_id, m)).collect();
    let artboard_width = if report.width > 0.0 {
        report.width
    } else {
        input.width
    };

    // Overflow, innermost cause only.
    let mut overflowing: BTreeMap<NodeId, Overflow> = BTreeMap::new();
    for metric in &report.nodes {
        let parent = metric
            .parent_id
            .as_ref()
            .and_then(|id| metrics.get(id).copied());
        let is_text = finder
            .nodes
            .get(&metric.node_id)
            .is_some_and(|node| node.kind == delight_protocol::NodeKind::Text);
        if let Some(overflow) = overflow_of(metric, parent, artboard_width, is_text) {
            overflowing.insert(metric.node_id.clone(), overflow);
        }
    }
    let mut causes: Vec<NodeId> = Vec::new();
    for id in overflowing.keys() {
        let has_overflowing_descendant = report.nodes.iter().any(|metric| {
            metric.node_id != *id && overflowing.contains_key(&metric.node_id) && {
                let mut at = metric.parent_id.as_ref();
                let mut steps = 0;
                let mut found = false;
                while let Some(parent) = at {
                    if parent == id {
                        found = true;
                        break;
                    }
                    steps += 1;
                    if steps > 10_000 {
                        break;
                    }
                    at = metrics.get(parent).and_then(|m| m.parent_id.as_ref());
                }
                found
            }
        });
        if !has_overflowing_descendant {
            causes.push(id.clone());
        }
    }

    let layout: Vec<LayoutBox> = if wants(input.checks, InspectCheck::Layout)
        || wants(input.checks, InspectCheck::Overflow)
    {
        report
            .nodes
            .iter()
            .filter(|metric| finder.wanted(&metric.node_id))
            .map(|metric| LayoutBox {
                node_id: metric.node_id.clone(),
                x: metric.x,
                y: metric.y,
                width: metric.width,
                height: metric.height,
                overflows: overflowing.contains_key(&metric.node_id),
            })
            .collect()
    } else {
        Vec::new()
    };

    if wants(input.checks, InspectCheck::Overflow) {
        for id in &causes {
            let name = finder.name(id);
            let message = overflow_message(&name, &overflowing[id], input.width);
            finder.report("overflow", Some(id), message);
        }
    }

    if wants(input.checks, InspectCheck::Contrast) {
        for sample in &report.text {
            if sample.text.trim().is_empty() {
                continue;
            }
            if metrics
                .get(&sample.node_id)
                .is_some_and(|metric| !metric.shown)
            {
                continue;
            }
            let name = finder.name(&sample.node_id);
            if !sample.background_known {
                finder.report_at_most(
                    "contrast",
                    Some(&sample.node_id),
                    format!(
                        "{name}'s text sits on an image or gradient, so its contrast \
                         couldn't be measured; check it by eye."
                    ),
                    Severity::Suggestion,
                );
                continue;
            }
            let ratio = contrast_ratio(sample.color, sample.background);
            let needed = required_ratio(sample.font_size, sample.font_weight);
            if ratio + 1e-9 < needed {
                finder.report(
                    "contrast",
                    Some(&sample.node_id),
                    format!(
                        "{name}'s text ({} on {}) is {:.2}:1; it needs {needed}:1.",
                        sample.color.hex(),
                        sample.background.hex(),
                        floor2(ratio)
                    ),
                );
            }
        }
    }

    let mut not_run: Vec<String> = Vec::new();
    if wants(input.checks, InspectCheck::Accessibility) {
        match &report.accessibility {
            Some(violations) => {
                for violation in violations {
                    let Some(rule) = delight_rule_for_axe(&violation.id) else {
                        continue;
                    };
                    let mut seen = BTreeSet::new();
                    for node in &violation.nodes {
                        if !seen.insert(node.node_id.clone()) {
                            continue;
                        }
                        let name = node
                            .node_id
                            .as_ref()
                            .map(|id| finder.name(id))
                            .unwrap_or_else(|| input.artboard.name.clone());
                        let summary = if node.summary.trim().is_empty() {
                            String::new()
                        } else {
                            format!(" {}", node.summary.trim())
                        };
                        finder.report(
                            rule,
                            node.node_id.as_ref(),
                            format!("{name}: {}.{summary}", violation.help.trim_end_matches('.')),
                        );
                    }
                }
            }
            None => not_run.push(format!(
                "accessibility ({})",
                report
                    .accessibility_error
                    .as_deref()
                    .unwrap_or("axe-core didn't run")
            )),
        }
    }

    let issues = finder.issues;
    let failing = issues
        .iter()
        .filter(|issue| issue.severity != Severity::Suggestion)
        .count() as u32;
    let result = if failing > 0 {
        CheckStatus::Failed(CheckFailed {
            issue_count: failing,
        })
    } else if !not_run.is_empty() {
        CheckStatus::Unavailable(CheckNotRun {
            reason: format!("render_unavailable: {} not run", not_run.join(", ")),
        })
    } else {
        CheckStatus::Passed
    };
    Analysis {
        result,
        layout,
        issues,
    }
}
