//! What the issue list's actions send: an exception, a fix, and the
//! reference an agent gets.

use delight_protocol::{DesignLink, ExceptionScope, Issue, Op, RecordException, SuggestedFix};
use std::fmt::Write;

/// How widely an exception applies.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ExceptionReach {
    /// This layer only. Reopens when the layer is edited.
    Layer,
    /// Every finding of this rule on the artboard.
    Artboard,
    /// Every finding of this rule on the component. Reopens when its
    /// definition changes.
    Component,
}

/// The `recordException` op for a finding. `None` when the finding has
/// nothing at the reach asked for, or the reason is empty.
pub fn exception_op(issue: &Issue, reach: ExceptionReach, reason: &str) -> Option<Op> {
    let reason = reason.trim();
    if reason.is_empty() {
        return None;
    }
    let scope = match reach {
        ExceptionReach::Layer => ExceptionScope {
            artboard_id: issue.artboard_id.clone(),
            node_id: Some(issue.node_id.clone()?),
            component_id: None,
        },
        ExceptionReach::Artboard => ExceptionScope {
            artboard_id: Some(issue.artboard_id.clone()?),
            node_id: None,
            component_id: None,
        },
        ExceptionReach::Component => ExceptionScope {
            artboard_id: None,
            node_id: None,
            component_id: Some(issue.component_id.clone()?),
        },
    };
    Some(Op::RecordException(RecordException {
        id: None,
        rule: issue.rule.clone(),
        scope,
        reason: reason.to_owned(),
        issue_id: Some(issue.id.clone()),
    }))
}

/// The fix the list may preview and apply in one step: the first
/// suggestion, unless the suggestions are alternatives to choose between.
pub fn safe_fix(issue: &Issue) -> Option<&SuggestedFix> {
    delight_lint::safe_fix(&issue.suggestions)
}

/// The link that opens a finding's element.
pub fn link(issue: &Issue) -> DesignLink {
    DesignLink {
        project_id: issue.project_id.clone(),
        page_id: issue.page_id.clone(),
        artboard_id: issue.artboard_id.clone(),
        node_ids: issue.node_id.iter().cloned().collect(),
        checkpoint_id: None,
    }
}

/// The reference an agent gets: what is wrong, where, and how to fetch the
/// finding. `base` is the runtime's URL, such as `http://127.0.0.1:7410`.
pub fn agent_reference(issue: &Issue, base: &str) -> String {
    let mut out = format!(
        "Delight finding {} ({}, {}): {}\nOpen: {}{}",
        issue.id,
        issue.rule,
        severity_word(issue),
        issue.message,
        base.trim_end_matches('/'),
        link(issue).to_path(),
    );
    if let Some(fix) = safe_fix(issue) {
        let _ = write!(out, "\nSuggested fix: {}", fix.description);
    }
    let _ = write!(
        out,
        "\nFetch it with the lint tool: action \"list\", projectId \"{}\", filter {{\"status\": \"open\"}}.",
        issue.project_id
    );
    out
}

fn severity_word(issue: &Issue) -> &'static str {
    match issue.severity {
        delight_protocol::Severity::Blocking => "blocking",
        delight_protocol::Severity::Warning => "warning",
        delight_protocol::Severity::Suggestion => "suggestion",
    }
}
