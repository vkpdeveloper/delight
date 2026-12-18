//! The design checks on the runtime (W2-03).
//!
//! After every commit the runtime asks [`IssueChecks`] what changed: the
//! touched layers are checked again with Delight's rules, exceptions an
//! edit invalidated reopen, findings on older revisions go stale, and the
//! new list is stored as one issues-only commit by the checks actor and
//! published to the editors watching issues. When the `@shadcn/lint`
//! runner is installed, each checked artboard also gets a run in the
//! background; its findings attach only if the artboard has not moved on.
//! `lint run` checks a scope on demand the same way.

use delight_engine::{Checker, Commit, DocumentRead, Tsx, now_rfc3339};
use delight_issues::{
    IssueChecker, RecheckScope, ShadcnOutcome, attach_shadcn, checks_actor, issue_commit,
    only_issues,
};
use delight_lint::ShadcnLint;
use delight_mcp::{Availability, LintRun, LintScope};
use delight_protocol::{
    Actor, ActorKind, CheckNotRun, CheckStatus, CheckSummary, ErrorCode, Issue, ProtocolError,
};
use delight_runtime::{Apply, Checks, FollowUp, Later, Runtime, RuntimeTsx, StoreDoc};
use std::sync::Arc;

/// Attaches the checks to `runtime`. Call before any project opens.
pub(super) fn attach(runtime: &Runtime) {
    let tsx: Arc<dyn Tsx> = Arc::new(RuntimeTsx);
    let checker = IssueChecker::new(checks_actor(), ShadcnLint::from_env(), tsx);
    if let Some(reason) = checker.runner_missing() {
        tracing::info!(%reason, "@shadcn/lint will not run; Delight's own rules still do");
    }
    if !runtime.attach_checks(Arc::new(IssueChecks { checker })) {
        tracing::warn!("design checks were already attached");
    }
}

struct IssueChecks {
    checker: IssueChecker,
}

/// The stored issue list. `None` when it cannot be read: rechecking from
/// an empty list would report every finding as new.
fn stored(doc: &StoreDoc) -> Option<Vec<Issue>> {
    match doc.store(|store| store.issues(None)) {
        Ok(issues) => Some(issues),
        Err(error) => {
            tracing::warn!(%error, "could not read the stored issues");
            None
        }
    }
}

impl IssueChecks {
    /// Rechecks `scope`. Returns the new list and what to store, with a
    /// background `@shadcn/lint` run for each checked artboard when the
    /// runner can run.
    fn recheck(
        &self,
        doc: &StoreDoc,
        existing: &[Issue],
        scope: &RecheckScope,
    ) -> (Vec<Issue>, FollowUp) {
        let recheck = self
            .checker
            .revalidator()
            .recheck(doc, existing, scope, &now_rfc3339());
        let commit = (!recheck.is_unchanged())
            .then(|| issue_commit(doc, &checks_actor(), recheck.changes.clone()));
        let mut later: Vec<Later> = Vec::new();
        if self.checker.runner_missing().is_none() {
            for artboard_id in recheck.checked.keys() {
                if let Some(job) = self.checker.shadcn_job(doc, artboard_id) {
                    let checker = self.checker.clone();
                    later.push(Box::new(move || {
                        let report = job.run(checker.shadcn());
                        let apply: Apply = Box::new(move |doc: &StoreDoc| {
                            let existing = stored(doc)?;
                            match attach_shadcn(checker.revalidator(), doc, &existing, &job, report)
                            {
                                ShadcnOutcome::Attached(found) if !found.is_unchanged() => {
                                    Some(issue_commit(doc, &checks_actor(), found.changes))
                                }
                                _ => None,
                            }
                        });
                        apply
                    }));
                }
            }
        }
        (recheck.issues, FollowUp { commit, later })
    }
}

impl Checks for IssueChecks {
    fn actor(&self) -> Actor {
        Actor {
            id: checks_actor(),
            kind: ActorKind::System,
            display_name: "Delight checks".into(),
            color: "#6B7280".into(),
            agent: None,
        }
    }

    fn checker(&self) -> Arc<dyn Checker> {
        Arc::new(self.checker.clone())
    }

    fn after_commit(&self, doc: &StoreDoc, commit: &Commit) -> FollowUp {
        if only_issues(&commit.changes) {
            return FollowUp::default();
        }
        let scope = RecheckScope::from_changes(doc, &commit.changes);
        if scope.is_empty() {
            return FollowUp::default();
        }
        match stored(doc) {
            Some(existing) => self.recheck(doc, &existing, &scope).1,
            None => FollowUp::default(),
        }
    }

    fn run(
        &self,
        doc: &StoreDoc,
        scope: &LintScope,
    ) -> Result<(Availability<LintRun>, FollowUp), ProtocolError> {
        let recheck_scope = match &scope.artboard_id {
            Some(artboard_id) => {
                if doc.artboard(artboard_id).is_none() {
                    return Err(ProtocolError::new(
                        ErrorCode::NotFound,
                        format!("No artboard `{artboard_id}` in this project."),
                    ));
                }
                RecheckScope::artboard(artboard_id.clone(), scope.node_id.clone())
            }
            None => RecheckScope::everything(),
        };
        let existing = stored(doc).ok_or_else(|| {
            ProtocolError::new(ErrorCode::Internal, "The stored issues could not be read.")
        })?;
        let (issues, follow) = self.recheck(doc, &existing, &recheck_scope);
        let run = LintRun {
            issues,
            checks: CheckSummary {
                structure: CheckStatus::Passed,
                shadcn: self.checker.shadcn_after_commit(),
                visual: CheckStatus::Unavailable(CheckNotRun {
                    reason: "render_unavailable".into(),
                }),
            },
        };
        Ok((Availability::Available(run), follow))
    }
}
