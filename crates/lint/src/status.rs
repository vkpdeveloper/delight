//! Findings into check statuses, and the `strict` gate.
//!
//! The `shadcn` check family covers Delight's rules and the official
//! `@shadcn/lint`. A missing runner makes it `unavailable`, never `passed`.

use delight_protocol::{
    CheckFailed, CheckNotRun, CheckStatus, Enforcement, ErrorCode, Issue, IssueStatus,
    ProtocolError, Severity,
};

/// Open findings that count against a check: warnings and blocking ones.
/// Suggestions never fail a check.
pub fn counted(issues: &[Issue]) -> u32 {
    let count = issues
        .iter()
        .filter(|issue| issue.status == IssueStatus::Open && issue.severity != Severity::Suggestion)
        .count();
    u32::try_from(count).unwrap_or(u32::MAX)
}

/// The status of one set of findings.
pub fn check_status(issues: &[Issue]) -> CheckStatus {
    match counted(issues) {
        0 => CheckStatus::Passed,
        issue_count => CheckStatus::Failed(CheckFailed { issue_count }),
    }
}

/// The `shadcn` check family: Delight's findings together with the
/// `@shadcn/lint` result. Unavailable when the runner could not run, even
/// when Delight's rules passed.
pub fn shadcn_check(delight: &[Issue], runner: &CheckStatus) -> CheckStatus {
    let delight_count = counted(delight);
    match runner {
        CheckStatus::Unavailable(reason) => CheckStatus::Unavailable(reason.clone()),
        CheckStatus::Failed(failed) => CheckStatus::Failed(CheckFailed {
            issue_count: failed.issue_count.saturating_add(delight_count),
        }),
        CheckStatus::Pending => CheckStatus::Pending,
        CheckStatus::Passed | CheckStatus::Skipped(_) => check_status(delight),
    }
}

/// The error a `strict` write stops with, or `None` when it may commit.
/// Blocking open findings stop it with `policy_blocked`; an unavailable
/// required checker stops it with `lint_unavailable`. Other enforcement
/// levels never stop here.
pub fn strict_gate(
    enforcement: Enforcement,
    issues: &[Issue],
    shadcn: &CheckStatus,
) -> Option<ProtocolError> {
    if enforcement != Enforcement::Strict {
        return None;
    }
    let blocking: Vec<&Issue> = issues
        .iter()
        .filter(|issue| issue.status == IssueStatus::Open && issue.severity == Severity::Blocking)
        .collect();
    if let Some(first) = blocking.first() {
        return Some(
            ProtocolError::new(
                ErrorCode::PolicyBlocked,
                format!(
                    "{} blocking finding{} stop this write. First: {}",
                    blocking.len(),
                    if blocking.len() == 1 { "" } else { "s" },
                    first.message
                ),
            )
            .with_next_action(
                "Apply a suggested fix, change the edit, or record an exception, then write again.",
            ),
        );
    }
    if let CheckStatus::Unavailable(CheckNotRun { reason }) = shadcn {
        return Some(
            ProtocolError::new(
                ErrorCode::LintUnavailable,
                format!(
                    "The shadcn lint check could not run ({reason}), and strict projects require it."
                ),
            )
            .with_next_action(
                "Install the pinned lint toolchain on this machine, or switch the project to guided enforcement.",
            ),
        );
    }
    None
}
