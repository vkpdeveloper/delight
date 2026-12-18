//! The issue lifecycle: merging a lint run into the issue list, discarding
//! runs that finished after a newer edit, applying and reopening
//! exceptions, marking findings stale and grouping shared root causes.

use delight_protocol::{
    ArtboardId, ComponentDefinition, ComponentId, ExceptionId, Issue, IssueSource, IssueStatus,
    Node, NodeId, PolicyException, Revision,
};
use std::collections::{BTreeMap, BTreeSet};

/// One finished lint run and what it covered.
#[derive(Clone, Debug)]
pub struct LintRun {
    pub source: IssueSource,
    /// The revision the run checked.
    pub revision: Revision,
    /// The artboard it covered, or `None` for definitions.
    pub artboard_id: Option<ArtboardId>,
    /// The nodes it covered, or `None` for the whole artboard.
    pub node_ids: Option<BTreeSet<NodeId>>,
    /// The definitions it covered, for definition runs. `None` covers
    /// every definition.
    pub component_ids: Option<BTreeSet<ComponentId>>,
    pub issues: Vec<Issue>,
}

impl LintRun {
    /// Whether an existing issue falls inside what this run checked, so
    /// the run's result replaces it.
    pub fn covers(&self, issue: &Issue) -> bool {
        if issue.source != self.source || issue.artboard_id != self.artboard_id {
            return false;
        }
        if self.artboard_id.is_none() {
            return match (&self.component_ids, &issue.component_id) {
                (None, _) => true,
                (Some(ids), Some(id)) => ids.contains(id),
                (Some(_), None) => false,
            };
        }
        match (&self.node_ids, &issue.node_id) {
            (None, _) => true,
            (Some(ids), Some(id)) => ids.contains(id),
            // Findings without a node belong to the whole artboard.
            (Some(_), None) => false,
        }
    }
}

/// The issue list after a run.
#[derive(Clone, Debug, PartialEq)]
pub struct Reconciled {
    pub issues: Vec<Issue>,
    /// The run checked an older revision than the current one, so its
    /// results were dropped and the list is unchanged.
    pub discarded: bool,
    /// Exceptions that later edits invalidated and whose findings are open
    /// again.
    pub reopened: Vec<ExceptionId>,
}

/// Whether an exception's scope and rule cover an issue. An exception
/// with an empty scope covers nothing.
pub fn exception_covers(exception: &PolicyException, issue: &Issue) -> bool {
    let scope = &exception.scope;
    exception.rule == issue.rule
        && (scope.artboard_id.is_some() || scope.node_id.is_some() || scope.component_id.is_some())
        && scope
            .artboard_id
            .as_ref()
            .is_none_or(|id| issue.artboard_id.as_ref() == Some(id))
        && scope
            .node_id
            .as_ref()
            .is_none_or(|id| issue.node_id.as_ref() == Some(id))
        && scope
            .component_id
            .as_ref()
            .is_none_or(|id| issue.component_id.as_ref() == Some(id))
}

/// Exceptions that edits made after them invalidate: the excepted node
/// changed, the excepted definition changed, or (for an artboard-wide
/// exception) a node it excused changed.
pub fn invalidated_exceptions(
    exceptions: &[PolicyException],
    issues: &[Issue],
    nodes: &[Node],
    components: &[ComponentDefinition],
) -> BTreeSet<ExceptionId> {
    let edited = |node_id: &NodeId, after: Revision| {
        nodes
            .iter()
            .any(|node| &node.id == node_id && node.last_edited_revision > after)
    };
    let mut out = BTreeSet::new();
    for exception in exceptions {
        let scope = &exception.scope;
        let invalid = if let Some(node_id) = &scope.node_id {
            edited(node_id, exception.revision)
        } else if let Some(component_id) = &scope.component_id {
            components.iter().any(|component| {
                &component.id == component_id && component.revision > exception.revision
            })
        } else {
            issues
                .iter()
                .filter(|issue| exception_covers(exception, issue))
                .filter_map(|issue| issue.node_id.as_ref())
                .any(|node_id| edited(node_id, exception.revision))
        };
        if invalid {
            out.insert(exception.id.clone());
        }
    }
    out
}

/// Merges a run into the issue list.
///
/// - A run that checked a revision older than `current_revision` is
///   discarded: a newer edit has already superseded it.
/// - A finding the list already has keeps its ID and creation time and
///   takes the run's message, severity, fixes and revision.
/// - Findings the run covered but no longer reports are resolved.
/// - A finding covered by a valid exception is `excepted`; one whose
///   exception was invalidated is open again, and the exception is
///   reported in [`Reconciled::reopened`].
/// - Findings outside what the run covered are left alone.
pub fn reconcile(
    existing: Vec<Issue>,
    run: LintRun,
    current_revision: Revision,
    exceptions: &[PolicyException],
    invalidated: &BTreeSet<ExceptionId>,
) -> Reconciled {
    if run.revision < current_revision {
        return Reconciled {
            issues: existing,
            discarded: true,
            reopened: Vec::new(),
        };
    }
    let mut reopened = BTreeSet::new();
    let mut status_for = |issue: &Issue| {
        let covering: Vec<&PolicyException> = exceptions
            .iter()
            .filter(|exception| exception_covers(exception, issue))
            .collect();
        if covering
            .iter()
            .any(|exception| !invalidated.contains(&exception.id))
        {
            return IssueStatus::Excepted;
        }
        reopened.extend(covering.iter().map(|exception| exception.id.clone()));
        IssueStatus::Open
    };

    let (covered, mut kept): (Vec<Issue>, Vec<Issue>) =
        existing.into_iter().partition(|issue| run.covers(issue));
    let mut previous: BTreeMap<String, Vec<Issue>> = BTreeMap::new();
    for issue in covered {
        previous.entry(key(&issue)).or_default().push(issue);
    }
    for mut issue in run.issues {
        if let Some(old) = previous.get_mut(&key(&issue)).and_then(Vec::pop) {
            issue.id = old.id;
            issue.created_at = old.created_at;
        }
        issue.status = status_for(&issue);
        kept.push(issue);
    }
    for mut issue in previous.into_values().flatten() {
        issue.status = IssueStatus::Resolved;
        kept.push(issue);
    }
    Reconciled {
        issues: kept,
        discarded: false,
        reopened: reopened.into_iter().collect(),
    }
}

/// What makes two findings the same finding across runs.
fn key(issue: &Issue) -> String {
    let parts = [
        issue.rule.as_str(),
        issue.artboard_id.as_ref().map_or("", ArtboardId::as_str),
        issue.node_id.as_ref().map_or("", NodeId::as_str),
        issue.component_id.as_ref().map_or("", ComponentId::as_str),
        issue.root_cause.as_deref().unwrap_or(""),
        issue.message.as_str(),
    ];
    parts.join("\u{1f}")
}

/// Marks open findings on `artboard_id` older than `revision` as stale, so
/// they show as needing a rerun. Returns how many changed.
pub fn mark_stale(issues: &mut [Issue], artboard_id: &ArtboardId, revision: Revision) -> usize {
    let mut changed = 0;
    for issue in issues.iter_mut() {
        if issue.status == IssueStatus::Open
            && issue.artboard_id.as_ref() == Some(artboard_id)
            && issue.revision < revision
        {
            issue.status = IssueStatus::Stale;
            changed += 1;
        }
    }
    changed
}

/// Open findings that share one root cause, shown once with the affected
/// instances.
#[derive(Clone, Debug, PartialEq)]
pub struct RootCauseGroup {
    pub root_cause: String,
    pub rules: Vec<String>,
    pub issue_ids: Vec<delight_protocol::IssueId>,
    /// The affected nodes, each once, in first-seen order.
    pub node_ids: Vec<NodeId>,
    pub component_id: Option<ComponentId>,
}

/// Groups open findings by root cause. Findings without one are left out.
/// Groups come in the order their first finding appears.
pub fn group_root_causes(issues: &[Issue]) -> Vec<RootCauseGroup> {
    let mut groups: Vec<RootCauseGroup> = Vec::new();
    for issue in issues
        .iter()
        .filter(|issue| matches!(issue.status, IssueStatus::Open | IssueStatus::Stale))
    {
        let Some(root) = &issue.root_cause else {
            continue;
        };
        let index = match groups.iter().position(|group| &group.root_cause == root) {
            Some(index) => index,
            None => {
                groups.push(RootCauseGroup {
                    root_cause: root.clone(),
                    rules: Vec::new(),
                    issue_ids: Vec::new(),
                    node_ids: Vec::new(),
                    component_id: issue.component_id.clone(),
                });
                groups.len() - 1
            }
        };
        let group = &mut groups[index];
        if !group.rules.contains(&issue.rule) {
            group.rules.push(issue.rule.clone());
        }
        group.issue_ids.push(issue.id.clone());
        if let Some(node_id) = &issue.node_id
            && !group.node_ids.contains(node_id)
        {
            group.node_ids.push(node_id.clone());
        }
    }
    groups
}
