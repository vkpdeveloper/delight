//! What a write reports about its checks, Strict's check before commit,
//! and the slower `@shadcn/lint` run that attaches to a revision after it.

use crate::doc::library_of;
use crate::revalidate::{Recheck, Revalidator, keep_identity, place};
use crate::scope::RecheckScope;
use delight_engine::{CheckFamily, Checker, DocumentRead, StagedCheck, Tsx, sorted_children};
use delight_lint::lifecycle::exception_covers;
use delight_lint::status::{check_status, shadcn_check};
use delight_lint::{LintRun, ShadcnLint, ShadcnReport, reconcile};
use delight_protocol::sync::Change;
use delight_protocol::{
    ActorId, Artboard, ArtboardId, CheckNotRun, CheckStatus, Issue, IssueSource, IssueStatus,
    Library, Policy, ProjectId, Severity,
};
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;

/// Reports checks for the engine: Delight's rules and `@shadcn/lint` as
/// `checks.shadcn`, rendered checks as `checks.visual`.
///
/// Under Guided and Explore a write saves at once. `checks.shadcn` is
/// `pending` when the lint runner can run (the result attaches to the
/// written revision) and `unavailable` with `lint_runner_missing` when it
/// cannot; Delight's own rules still run after every commit. No renderer
/// runs here, so `checks.visual` is `unavailable` with
/// `render_unavailable`, never `passed`.
#[derive(Clone)]
pub struct IssueChecker {
    revalidator: Revalidator,
    shadcn: Arc<ShadcnLint>,
    tsx: Arc<dyn Tsx>,
}

impl IssueChecker {
    pub fn new(reporter: ActorId, shadcn: ShadcnLint, tsx: Arc<dyn Tsx>) -> Self {
        Self {
            revalidator: Revalidator::new(reporter),
            shadcn: Arc::new(shadcn),
            tsx,
        }
    }

    pub fn revalidator(&self) -> &Revalidator {
        &self.revalidator
    }

    pub fn shadcn(&self) -> &ShadcnLint {
        &self.shadcn
    }

    /// Why the lint runner cannot run, or `None` when it can.
    pub fn runner_missing(&self) -> Option<String> {
        match self.shadcn.runner() {
            None => Some(String::from("no lint runner is configured")),
            Some(runner) => runner.verify().err(),
        }
    }

    /// What `checks.shadcn` reports for a write that saved.
    pub fn shadcn_after_commit(&self) -> CheckStatus {
        if self.runner_missing().is_some() {
            unavailable(CheckFamily::Shadcn)
        } else {
            CheckStatus::Pending
        }
    }

    /// Prepares the `@shadcn/lint` run for an artboard as it is now.
    pub fn shadcn_job(
        &self,
        view: &dyn DocumentRead,
        artboard_id: &ArtboardId,
    ) -> Option<ShadcnJob> {
        let artboard = view.artboard(artboard_id)?;
        let roots = sorted_children(view, artboard_id, None);
        let tsx = roots
            .iter()
            .map(|root| self.tsx.print(view, &root.id, u32::MAX))
            .collect::<Vec<_>>()
            .join("\n");
        Some(ShadcnJob {
            project_id: view.project().id,
            library: library_of(view),
            policy: view.policy(),
            artboard,
            tsx,
            reporter: self.revalidator.reporter().clone(),
        })
    }
}

impl Checker for IssueChecker {
    fn check_staged(
        &self,
        family: CheckFamily,
        view: &dyn DocumentRead,
        changes: &[Change],
    ) -> StagedCheck {
        match family {
            CheckFamily::Visual => StagedCheck {
                status: unavailable(CheckFamily::Visual),
                blocking: 0,
            },
            CheckFamily::Shadcn => self.strict_check(view, changes),
        }
    }

    fn after_commit(&self, family: CheckFamily) -> CheckStatus {
        match family {
            CheckFamily::Shadcn => self.shadcn_after_commit(),
            CheckFamily::Visual => unavailable(CheckFamily::Visual),
        }
    }
}

impl IssueChecker {
    /// Strict's check on a staged write: Delight's rules on what it
    /// changed, then `@shadcn/lint` on each changed artboard.
    fn strict_check(&self, view: &dyn DocumentRead, changes: &[Change]) -> StagedCheck {
        let scope = RecheckScope::from_changes(view, changes);
        let exceptions = view.exceptions();
        let recheck = self
            .revalidator
            .recheck(view, &[], &scope, &delight_engine::now_rfc3339());
        let mut found: Vec<Issue> = recheck
            .issues
            .into_iter()
            .filter(|issue| issue.status == IssueStatus::Open)
            .filter(|issue| {
                !exceptions
                    .iter()
                    .any(|exception| exception_covers(exception, issue))
            })
            .collect();
        let status = if self.runner_missing().is_some() {
            shadcn_check(&found, &unavailable(CheckFamily::Shadcn))
        } else {
            let mut runner = CheckStatus::Passed;
            for artboard_id in recheck.checked.keys() {
                let Some(job) = self.shadcn_job(view, artboard_id) else {
                    continue;
                };
                let report = job.run(&self.shadcn);
                found.extend(report.issues.into_iter().filter(|issue| {
                    !exceptions
                        .iter()
                        .any(|exception| exception_covers(exception, issue))
                }));
                runner = worse(runner, report.status);
            }
            match runner {
                CheckStatus::Unavailable(_) => runner,
                _ => check_status(&found),
            }
        };
        let blocking = found
            .iter()
            .filter(|issue| issue.severity == Severity::Blocking)
            .count();
        StagedCheck {
            status,
            blocking: u32::try_from(blocking).unwrap_or(u32::MAX),
        }
    }
}

/// The worse of two runner results: unavailable beats failed beats passed.
fn worse(a: CheckStatus, b: CheckStatus) -> CheckStatus {
    let rank = |status: &CheckStatus| match status {
        CheckStatus::Unavailable(_) => 3,
        CheckStatus::Failed(_) => 2,
        CheckStatus::Pending => 1,
        CheckStatus::Passed | CheckStatus::Skipped(_) => 0,
    };
    if rank(&b) > rank(&a) { b } else { a }
}

fn unavailable(family: CheckFamily) -> CheckStatus {
    CheckStatus::Unavailable(CheckNotRun {
        reason: family.unavailable_reason().to_owned(),
    })
}

/// One `@shadcn/lint` run, prepared on the write thread and run off it.
#[derive(Clone, Debug)]
pub struct ShadcnJob {
    project_id: ProjectId,
    library: Library,
    policy: Policy,
    artboard: Artboard,
    tsx: String,
    reporter: ActorId,
}

impl ShadcnJob {
    pub fn artboard_id(&self) -> &ArtboardId {
        &self.artboard.id
    }

    /// The artboard revision the job checks.
    pub fn revision(&self) -> delight_protocol::Revision {
        self.artboard.revision
    }

    pub fn tsx(&self) -> &str {
        &self.tsx
    }

    /// Runs the lint. Slow: start it away from the write thread.
    pub fn run(&self, shadcn: &ShadcnLint) -> ShadcnReport {
        let ctx = delight_lint::LintContext::new(
            self.project_id.clone(),
            &self.library,
            self.reporter.clone(),
            delight_engine::now_rfc3339(),
        )
        .with_policy(self.policy.clone());
        let target = ctx.target(&self.artboard);
        shadcn.run(&ctx, target, &self.tsx)
    }
}

/// What became of a finished `@shadcn/lint` run.
#[derive(Clone, Debug, PartialEq)]
pub enum ShadcnOutcome {
    /// Its findings replaced the artboard's earlier ones.
    Attached(Recheck),
    /// The artboard changed while it ran, so its results describe a
    /// revision nobody is looking at any more. Nothing changed; the newer
    /// revision gets its own run.
    Superseded,
    /// The runner could not run; the reason is the check's status.
    Unavailable(CheckStatus),
    /// The artboard is gone.
    Gone,
}

/// Attaches a finished run to the issue list, unless the artboard moved on
/// while it ran.
pub fn attach_shadcn(
    revalidator: &Revalidator,
    view: &dyn DocumentRead,
    existing: &[Issue],
    job: &ShadcnJob,
    report: ShadcnReport,
) -> ShadcnOutcome {
    let Some(artboard) = view.artboard(job.artboard_id()) else {
        return ShadcnOutcome::Gone;
    };
    if artboard.revision != report.revision || !report.is_current(job.tsx(), artboard.revision) {
        return ShadcnOutcome::Superseded;
    }
    if matches!(report.status, CheckStatus::Unavailable(_)) {
        return ShadcnOutcome::Unavailable(report.status);
    }
    let mut found = report.issues;
    for issue in &mut found {
        issue.source = IssueSource::ShadcnLint;
        place(view, &artboard, issue);
    }
    let run = LintRun {
        source: IssueSource::ShadcnLint,
        revision: artboard.revision,
        artboard_id: Some(artboard.id.clone()),
        node_ids: None,
        component_ids: None,
        issues: found,
    };
    let mut working = reconcile(
        existing.to_vec(),
        run,
        artboard.revision,
        &[],
        &BTreeSet::new(),
    )
    .issues;
    keep_identity(&mut working, existing);
    let scope = RecheckScope::default();
    let checked = BTreeMap::from([(artboard.id.clone(), artboard.revision)]);
    ShadcnOutcome::Attached(revalidator.finish(view, existing, working, &scope, checked, false))
}
