//! Delight's issue list over time.
//!
//! Lint (`delight-lint`) finds problems in one revision. This crate keeps
//! the list true as the project changes:
//!
//! - after every commit, Delight's rules run again on what changed
//!   ([`RecheckScope`], [`Revalidator`]); findings that are fixed resolve,
//!   findings on removed elements leave, and the difference is stored as
//!   issue changes in one commit ([`issue_commit`]) that every viewer gets;
//! - exceptions excuse the findings they cover and reopen when an edit
//!   invalidates them;
//! - slower checks (`@shadcn/lint`) attach to the revision they checked,
//!   or are dropped as superseded when the artboard moved on
//!   ([`attach_shadcn`]); their older findings show as stale meanwhile;
//! - writes report `pending`, `unavailable` or a result for each check
//!   family ([`IssueChecker`]);
//! - lists filter by page, artboard, component, rule, severity, status and
//!   the agent whose change produced a finding, and an agent can fetch only
//!   the unresolved findings on its own work ([`own_unresolved`]).

pub mod actions;
pub mod checker;
pub mod commit;
pub mod doc;
pub mod filter;
pub mod revalidate;
pub mod scope;

pub use actions::{ExceptionReach, agent_reference, exception_op, safe_fix};
pub use checker::{IssueChecker, ShadcnJob, ShadcnOutcome, attach_shadcn};
pub use commit::{issue_commit, only_issues};
pub use filter::{filtered, matches, own_unresolved, sort_for_display, unresolved};
pub use revalidate::{Recheck, Revalidator, diff, mark_stale};
pub use scope::RecheckScope;

/// The actor that reports Delight's findings. It is never a person and is
/// never shown as an author.
pub const CHECKS_ACTOR: &str = "act_delightchecks";

/// [`CHECKS_ACTOR`] as an actor ID.
pub fn checks_actor() -> delight_protocol::ActorId {
    delight_protocol::ActorId(CHECKS_ACTOR.to_owned())
}
