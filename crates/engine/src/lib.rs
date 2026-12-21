//! The write engine.
//!
//! Every change to a Delight project, from a person in the editor, an agent
//! over MCP or the runtime's own jobs, is a [`WriteRequest`]. The engine
//! turns one request into either one atomic set of changes with new
//! revisions, or a precise refusal that changes nothing. People and agents
//! go through exactly the same rules.
//!
//! The pieces:
//!
//! - [`DocumentRead`] is how the engine reads a project. The store
//!   implements it on the `.delight` file; [`MemoryDocument`] implements it
//!   in memory for tests and examples.
//! - [`Engine::plan`] validates a request against a [`DocumentRead`] and
//!   returns a [`Plan`]: the whole-record [`Change`]s, the new revisions, the
//!   [`WriteResult`] and the receipt to store. Planning never mutates
//!   anything, so it runs outside the commit critical section.
//! - [`ProjectWriter`] owns one project's store. It plans under a shared
//!   lock, then takes the exclusive lock only to recheck the revisions the
//!   plan read and commit, re-planning if another write landed in between.
//! - [`FairQueue`] sits in front of a writer: one lane per caller, served
//!   round robin, with `rate_limited` and a retry hint when one caller
//!   floods.
//! - [`Tsx`] and [`Checker`] are stand-ins for the TSX compiler and the lint
//!   and render checks, which other crates provide.
//!
//! [`Change`]: delight_protocol::sync::Change

mod apply_library;
mod apply_nodes;
mod apply_structure;
mod checks;
mod engine;
mod errors;
mod fingerprint;
mod memory;
pub mod order;
mod prototype;
mod queue;
mod read;
mod staged;
mod time;
mod tokens;
mod tsx;
mod validate;
mod writer;

pub use checks::{CheckFamily, Checker, NoCheckers, StagedCheck, required_families};
pub use engine::{Engine, Notice, Plan, Planned, Role, WriteContext};
pub use fingerprint::request_fingerprint;
pub use memory::MemoryDocument;
pub use queue::{FairQueue, QueueLimits};
pub use read::{Commit, DocumentRead, DocumentStore, Receipt, sorted_children};
pub use time::{now_rfc3339, rfc3339};
pub use tokens::resolve_variable;
pub use tsx::{NoTsx, Tsx, TsxDraft, TsxInteraction, outline_markup};
pub use writer::{Prepared, ProjectWriter, WriteOutcome};

#[doc(no_inline)]
pub use delight_protocol::{WriteRequest, WriteResult};
