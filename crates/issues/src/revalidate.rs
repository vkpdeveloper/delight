//! Rechecking after edits: Delight's rules on what changed, findings on
//! removed elements dropped, other checkers' results marked stale when the
//! artboard moves on, exceptions applied and invalidated, and the
//! difference from the stored list as `issueUpserted` and `issueRemoved`
//! changes.

use crate::doc::{ViewTargets, all_artboards, artboard_nodes, author_of, library_of};
use crate::scope::RecheckScope;
use delight_engine::DocumentRead;
use delight_lint::{LintContext, LintRun, reconcile};
use delight_protocol::sync::{Change, IssueChanged, Removed};
use delight_protocol::{
    ActorId, Artboard, ArtboardId, ComponentId, ExceptionId, Issue, IssueId, IssueSource,
    IssueStatus, NodeId, PolicyException, Revision,
};
use std::collections::{BTreeMap, BTreeSet};

/// The issue list after a recheck.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Recheck {
    /// The whole list, in ID order.
    pub issues: Vec<Issue>,
    /// What changed against the list the recheck started from, in issue ID
    /// order: commit these and publish them.
    pub changes: Vec<Change>,
    /// Exceptions that later edits invalidated in this recheck; their
    /// findings are open again.
    pub reopened: Vec<ExceptionId>,
    /// The artboards Delight's rules ran on, at the revision they checked.
    pub checked: BTreeMap<ArtboardId, Revision>,
    /// Whether component definitions were checked.
    pub definitions_checked: bool,
}

impl Recheck {
    /// Whether the stored list needs no change.
    pub fn is_unchanged(&self) -> bool {
        self.changes.is_empty()
    }
}

/// Runs Delight's rules again where a commit changed something and keeps
/// the issue list true.
#[derive(Clone, Debug)]
pub struct Revalidator {
    reporter: ActorId,
}

impl Revalidator {
    /// `reporter` is recorded as `reportedBy` on new findings.
    pub fn new(reporter: ActorId) -> Self {
        Self { reporter }
    }

    pub fn reporter(&self) -> &ActorId {
        &self.reporter
    }

    /// A lint context for `view` with the project's policy, looking up the
    /// screens and layers prototype interactions name in `view`.
    pub fn context<'a>(
        &self,
        view: &'a dyn DocumentRead,
        library: &'a delight_protocol::Library,
        now: &str,
    ) -> LintContext<'a> {
        LintContext::new(view.project().id, library, self.reporter.clone(), now)
            .with_policy(view.policy())
            .with_targets(ViewTargets { view })
    }

    /// Rechecks `scope` on `view` (the project after the commit), starting
    /// from `existing` (the stored list).
    pub fn recheck(
        &self,
        view: &dyn DocumentRead,
        existing: &[Issue],
        scope: &RecheckScope,
        now: &str,
    ) -> Recheck {
        if scope.is_empty() {
            return Recheck {
                issues: sorted(existing.to_vec()),
                ..Recheck::default()
            };
        }
        let library = library_of(view);
        let ctx = self.context(view, &library, now);
        let components: BTreeSet<&ComponentId> = library
            .components
            .iter()
            .map(|component| &component.id)
            .collect();
        let mut working: Vec<Issue> = existing
            .iter()
            .filter(|issue| still_exists(view, &components, issue))
            .cloned()
            .collect();
        let mut checked = BTreeMap::new();

        let artboards: Vec<(Artboard, Option<BTreeSet<NodeId>>)> = if scope.everything {
            all_artboards(view)
                .into_iter()
                .map(|artboard| (artboard, None))
                .collect()
        } else {
            scope
                .artboards
                .iter()
                .filter_map(|(id, nodes)| view.artboard(id).map(|a| (a, nodes.clone())))
                .collect()
        };
        for (artboard, only) in artboards {
            // Only the listed layers are linted, so only they are read: a
            // walk of the whole artboard costs a query per layer.
            let nodes = match &only {
                Some(ids) => ids
                    .iter()
                    .filter_map(|id| view.node(id))
                    .filter(|node| node.artboard_id == artboard.id)
                    .collect(),
                None => artboard_nodes(view, &artboard.id),
            };
            let changed: Option<Vec<NodeId>> =
                only.as_ref().map(|ids| ids.iter().cloned().collect());
            let target = ctx.target(&artboard);
            let mut found = ctx.lint_nodes(target, &nodes, changed.as_deref());
            for issue in &mut found {
                place(view, &artboard, issue);
            }
            let run = LintRun {
                source: IssueSource::Delight,
                revision: artboard.revision,
                artboard_id: Some(artboard.id.clone()),
                node_ids: only,
                component_ids: None,
                issues: found,
            };
            let earlier = working.clone();
            working = reconcile(working, run, artboard.revision, &[], &BTreeSet::new()).issues;
            keep_identity(&mut working, &earlier);
            mark_stale(&mut working, &artboard.id, artboard.revision);
            checked.insert(artboard.id.clone(), artboard.revision);
        }

        let definitions_checked = if let Some(only) = &scope.definitions {
            let ids: Option<Vec<_>> = only.as_ref().map(|ids| ids.iter().cloned().collect());
            let found = ctx.lint_definitions(ids.as_deref());
            let run = LintRun {
                source: IssueSource::Delight,
                revision: library.revision,
                artboard_id: None,
                node_ids: None,
                component_ids: only.clone(),
                issues: found,
            };
            let earlier = working.clone();
            working = reconcile(working, run, library.revision, &[], &BTreeSet::new()).issues;
            keep_identity(&mut working, &earlier);
            true
        } else {
            false
        };

        self.finish(view, existing, working, scope, checked, definitions_checked)
    }

    /// Applies exceptions, prunes resolved findings and diffs against the
    /// starting list.
    pub(crate) fn finish(
        &self,
        view: &dyn DocumentRead,
        existing: &[Issue],
        mut working: Vec<Issue>,
        scope: &RecheckScope,
        checked: BTreeMap<ArtboardId, Revision>,
        definitions_checked: bool,
    ) -> Recheck {
        let before: BTreeMap<&IssueId, &Issue> =
            existing.iter().map(|issue| (&issue.id, issue)).collect();
        let reopened = apply_exceptions(view, &view.exceptions(), &mut working, &before, scope);
        // A finding resolved by an earlier check leaves the list once its
        // place is checked again.
        working.retain(|issue| {
            let was_resolved = before
                .get(&issue.id)
                .is_some_and(|old| old.status == IssueStatus::Resolved);
            let rechecked = match &issue.artboard_id {
                Some(id) => checked.contains_key(id),
                None => definitions_checked,
            };
            !(issue.status == IssueStatus::Resolved && was_resolved && rechecked)
        });
        let issues = sorted(working);
        let changes = diff(existing, &issues);
        Recheck {
            issues,
            changes,
            reopened,
            checked,
            definitions_checked,
        }
    }
}

/// What makes a finding the same finding even when its wording changes,
/// such as after its layer is renamed.
fn identity(issue: &Issue) -> [Option<&str>; 5] {
    [
        Some(issue.rule.as_str()),
        issue.artboard_id.as_ref().map(ArtboardId::as_str),
        issue.node_id.as_ref().map(NodeId::as_str),
        issue.component_id.as_ref().map(|id| id.as_str()),
        issue.root_cause.as_deref(),
    ]
}

/// After a reconcile: a new finding that only reworded one the same run
/// resolved keeps that finding's ID and age, so an excepted finding whose
/// layer was renamed reopens instead of resolving while a new one opens.
pub(crate) fn keep_identity(working: &mut Vec<Issue>, earlier: &[Issue]) {
    let before: BTreeMap<&IssueId, &IssueStatus> = earlier
        .iter()
        .map(|issue| (&issue.id, &issue.status))
        .collect();
    let mut just_resolved: BTreeMap<[Option<String>; 5], Vec<usize>> = BTreeMap::new();
    for (index, issue) in working.iter().enumerate() {
        let was_live = before
            .get(&issue.id)
            .is_some_and(|status| **status != IssueStatus::Resolved);
        if issue.status == IssueStatus::Resolved && was_live {
            just_resolved
                .entry(identity(issue).map(|part| part.map(str::to_owned)))
                .or_default()
                .push(index);
        }
    }
    if just_resolved.is_empty() {
        return;
    }
    let mut renames = Vec::new();
    for (index, issue) in working.iter().enumerate() {
        if before.contains_key(&issue.id) {
            continue;
        }
        let key = identity(issue).map(|part| part.map(str::to_owned));
        if let Some(old) = just_resolved.get_mut(&key).and_then(Vec::pop) {
            renames.push((index, old));
        }
    }
    let mut replaced = BTreeSet::new();
    for (index, old) in renames {
        let (id, created_at) = (working[old].id.clone(), working[old].created_at.clone());
        working[index].id = id;
        working[index].created_at = created_at;
        replaced.insert(old);
    }
    let mut index = 0;
    working.retain(|_| {
        let keep = !replaced.contains(&index);
        index += 1;
        keep
    });
}

/// Fills in where a finding is and who made the change behind it: the
/// node's last editor, else the artboard's.
pub(crate) fn place(view: &dyn DocumentRead, artboard: &Artboard, issue: &mut Issue) {
    issue.page_id = Some(artboard.page_id.clone());
    issue.artboard_id = Some(artboard.id.clone());
    issue.revision = artboard.revision;
    if let Some(author) = author_of(view, artboard, issue.node_id.as_ref()) {
        issue.change_author = Some(author);
    }
}

/// Whether the element a finding is on still exists.
fn still_exists(
    view: &dyn DocumentRead,
    components: &BTreeSet<&ComponentId>,
    issue: &Issue,
) -> bool {
    issue
        .artboard_id
        .as_ref()
        .is_none_or(|id| view.artboard(id).is_some())
        && issue
            .node_id
            .as_ref()
            .is_none_or(|id| view.node(id).is_some())
        && issue
            .component_id
            .as_ref()
            .is_none_or(|id| components.contains(id))
}

/// Open findings from other checkers (the shadcn lint, rendered checks) on
/// `artboard_id` made for an older revision no longer describe it: they are
/// stale until that checker runs again.
pub fn mark_stale(issues: &mut [Issue], artboard_id: &ArtboardId, revision: Revision) -> usize {
    let mut changed = 0;
    for issue in issues.iter_mut() {
        if issue.source != IssueSource::Delight
            && issue.status == IssueStatus::Open
            && issue.artboard_id.as_ref() == Some(artboard_id)
            && issue.revision < revision
        {
            issue.status = IssueStatus::Stale;
            changed += 1;
        }
    }
    changed
}

/// Whether an exception's rule and scope cover a finding.
pub fn covers(exception: &PolicyException, issue: &Issue) -> bool {
    delight_lint::lifecycle::exception_covers(exception, issue)
}

/// Whether `exception` still excuses `issue`.
///
/// Exceptions are recorded against what an element was. A new exception
/// covers every finding it names. After that:
///
/// - a layer's exception keeps covering its finding until the layer is
///   edited;
/// - an artboard's exception covers findings that appear on it later, and
///   keeps covering each until its layer is edited;
/// - a component's exception keeps covering its findings until the
///   definition changes.
///
/// A finding whose exception no longer applies is open again and stays
/// open; record a new exception to excuse it again.
fn excuses(
    view: &dyn DocumentRead,
    exception: &PolicyException,
    issue: &Issue,
    before: Option<&Issue>,
    scope: &RecheckScope,
) -> bool {
    if let Some(component_id) = &exception.scope.component_id
        && view
            .component(component_id)
            .is_some_and(|component| component.revision > exception.revision)
    {
        return false;
    }
    if scope.new_exceptions.contains(&exception.id) {
        return true;
    }
    let was_excepted = before.is_some_and(|old| old.status == IssueStatus::Excepted);
    let since = before
        .filter(|_| was_excepted)
        .map_or(issue.revision, |old| old.revision);
    let unchanged = issue
        .node_id
        .as_ref()
        .and_then(|id| view.node(id))
        .is_none_or(|node| node.last_edited_revision <= since);
    if exception.scope.node_id.is_some() {
        was_excepted && unchanged
    } else if exception.scope.artboard_id.is_some() {
        before.is_none() || (was_excepted && unchanged)
    } else {
        before.is_none() || was_excepted
    }
}

/// Sets `excepted` or `open` on every open or excepted finding. Returns
/// the exceptions whose findings went from excepted to open.
fn apply_exceptions(
    view: &dyn DocumentRead,
    exceptions: &[PolicyException],
    issues: &mut [Issue],
    before: &BTreeMap<&IssueId, &Issue>,
    scope: &RecheckScope,
) -> Vec<ExceptionId> {
    let mut reopened = BTreeSet::new();
    for issue in issues.iter_mut() {
        if !matches!(issue.status, IssueStatus::Open | IssueStatus::Excepted) {
            continue;
        }
        let old = before.get(&issue.id).copied();
        let covering: Vec<&PolicyException> = exceptions
            .iter()
            .filter(|exception| covers(exception, issue))
            .collect();
        let excused = covering
            .iter()
            .any(|exception| excuses(view, exception, issue, old, scope));
        let was_excepted = old.is_some_and(|old| old.status == IssueStatus::Excepted)
            || issue.status == IssueStatus::Excepted;
        if excused {
            // An excepted finding keeps the revision it was excused at, so
            // a later edit to its layer can be told apart.
            if let Some(old) = old.filter(|old| old.status == IssueStatus::Excepted) {
                issue.revision = old.revision;
            }
            issue.status = IssueStatus::Excepted;
        } else {
            if was_excepted {
                reopened.extend(covering.iter().map(|exception| exception.id.clone()));
            }
            issue.status = IssueStatus::Open;
        }
    }
    reopened.into_iter().collect()
}

fn sorted(mut issues: Vec<Issue>) -> Vec<Issue> {
    issues.sort_by(|a, b| a.id.cmp(&b.id));
    issues
}

/// The changes that turn `before` into `after`, in issue ID order.
pub fn diff(before: &[Issue], after: &[Issue]) -> Vec<Change> {
    let old: BTreeMap<&IssueId, &Issue> = before.iter().map(|issue| (&issue.id, issue)).collect();
    let new: BTreeMap<&IssueId, &Issue> = after.iter().map(|issue| (&issue.id, issue)).collect();
    let ids: BTreeSet<&IssueId> = old.keys().chain(new.keys()).copied().collect();
    let mut changes = Vec::new();
    for id in ids {
        match (old.get(id), new.get(id)) {
            (_, Some(issue)) if old.get(id) != Some(issue) => {
                changes.push(Change::IssueUpserted(IssueChanged {
                    issue: Box::new((*issue).clone()),
                }));
            }
            (Some(_), None) => changes.push(Change::IssueRemoved(Removed { id: id.0.clone() })),
            _ => {}
        }
    }
    changes
}
