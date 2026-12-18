//! Checks beyond structure: lint (Delight rules and `@shadcn/lint`) and
//! rendered checks.
//!
//! The engine always runs its own structural validation before commit.
//! Lint and rendering belong to other parts (W1-17, the render queue), so
//! the engine asks a [`Checker`]. In Guided and Explore it only asks what to
//! report after commit (usually `pending`, with results attaching to the
//! revision later). In Strict it runs the required checks on the staged
//! change first and commits nothing if one finds a blocking issue or cannot
//! run.

use crate::read::DocumentRead;
use delight_protocol::sync::Change;
use delight_protocol::{CheckNotRun, CheckStatus, Policy, RuleLevel};

/// Rules that need a rendered preview.
pub const RENDERED_RULES: &[&str] = &["overflow", "contrast", "accessible-name", "target-size"];

/// The two check families a checker runs.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum CheckFamily {
    /// Delight rules and `@shadcn/lint` (reported as `checks.shadcn`).
    Shadcn,
    /// Rendered checks (reported as `checks.visual`).
    Visual,
}

impl CheckFamily {
    /// The reason reported when no checker for this family can run.
    pub fn unavailable_reason(self) -> &'static str {
        match self {
            Self::Shadcn => "lint_runner_missing",
            Self::Visual => "render_unavailable",
        }
    }
}

/// The result of checking a staged change.
#[derive(Clone, Debug, PartialEq)]
pub struct StagedCheck {
    pub status: CheckStatus,
    /// Findings at blocking severity.
    pub blocking: u32,
}

/// Runs lint and rendered checks.
pub trait Checker: Send + Sync {
    /// Checks a staged change before commit (Strict). `view` shows the
    /// project as it would be after the write.
    fn check_staged(
        &self,
        family: CheckFamily,
        view: &dyn DocumentRead,
        changes: &[Change],
    ) -> StagedCheck;

    /// What to report for a write committed under Guided or Explore.
    fn after_commit(&self, family: CheckFamily) -> CheckStatus;
}

/// No lint runner and no renderer: every check reports `unavailable`,
/// never `passed`.
#[derive(Clone, Copy, Debug, Default)]
pub struct NoCheckers;

impl Checker for NoCheckers {
    fn check_staged(
        &self,
        family: CheckFamily,
        _view: &dyn DocumentRead,
        _changes: &[Change],
    ) -> StagedCheck {
        StagedCheck {
            status: self.after_commit(family),
            blocking: 0,
        }
    }

    fn after_commit(&self, family: CheckFamily) -> CheckStatus {
        CheckStatus::Unavailable(CheckNotRun {
            reason: family.unavailable_reason().to_owned(),
        })
    }
}

/// The families Strict must run before commit: those with at least one
/// rule configured as blocking.
pub fn required_families(policy: &Policy) -> Vec<CheckFamily> {
    let mut shadcn = false;
    let mut visual = false;
    for rule in &policy.rules {
        if rule.level != RuleLevel::Blocking || rule.rule == "valid-structure" {
            continue;
        }
        if RENDERED_RULES.contains(&rule.rule.as_str()) {
            visual = true;
        } else {
            shadcn = true;
        }
    }
    let mut families = Vec::new();
    if shadcn {
        families.push(CheckFamily::Shadcn);
    }
    if visual {
        families.push(CheckFamily::Visual);
    }
    families
}
