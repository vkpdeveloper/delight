//! Which findings a list shows, and the findings an agent is asked to fix.

use delight_protocol::mcp::IssueFilter;
use delight_protocol::{ActorId, Issue, IssueStatus};

/// Whether a finding passes a filter. `actorId` matches findings on changes
/// that actor made.
pub fn matches(filter: &IssueFilter, issue: &Issue) -> bool {
    filter
        .page_id
        .as_ref()
        .is_none_or(|id| issue.page_id.as_ref() == Some(id))
        && filter
            .artboard_id
            .as_ref()
            .is_none_or(|id| issue.artboard_id.as_ref() == Some(id))
        && filter
            .component_id
            .as_ref()
            .is_none_or(|id| issue.component_id.as_ref() == Some(id))
        && filter.rule.as_ref().is_none_or(|rule| &issue.rule == rule)
        && filter
            .severity
            .is_none_or(|severity| issue.severity == severity)
        && filter.status.is_none_or(|status| issue.status == status)
        && filter
            .actor_id
            .as_ref()
            .is_none_or(|actor| issue.change_author.as_ref() == Some(actor))
}

/// The findings that pass `filter`, most severe first, then in ID order.
pub fn filtered(issues: &[Issue], filter: &IssueFilter) -> Vec<Issue> {
    let mut out: Vec<Issue> = issues
        .iter()
        .filter(|issue| matches(filter, issue))
        .cloned()
        .collect();
    sort_for_display(&mut out);
    out
}

/// Whether a finding still asks for work: open, or stale until its check
/// runs again.
pub fn unresolved(issue: &Issue) -> bool {
    matches!(issue.status, IssueStatus::Open | IssueStatus::Stale)
}

/// The unresolved findings on changes `actor` made: what an agent fetches
/// to fix its own work. Other people's findings are left out.
pub fn own_unresolved(issues: &[Issue], actor: &ActorId) -> Vec<Issue> {
    let mut out: Vec<Issue> = issues
        .iter()
        .filter(|issue| unresolved(issue) && issue.change_author.as_ref() == Some(actor))
        .cloned()
        .collect();
    sort_for_display(&mut out);
    out
}

/// Most severe first, open before stale before excepted before resolved,
/// then in ID order.
pub fn sort_for_display(issues: &mut [Issue]) {
    let rank = |status: IssueStatus| match status {
        IssueStatus::Open => 0,
        IssueStatus::Stale => 1,
        IssueStatus::Excepted => 2,
        IssueStatus::Resolved => 3,
    };
    issues.sort_by(|a, b| {
        rank(a.status)
            .cmp(&rank(b.status))
            .then(a.severity.cmp(&b.severity))
            .then_with(|| a.id.cmp(&b.id))
    });
}
