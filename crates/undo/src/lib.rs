//! Undo and redo per actor for Delight.
//!
//! Every write an owner makes (a person, or an agent's session) becomes a
//! [`Step`]: what each layer, artboard, page and token looked like before
//! and after, field by field. Undo takes back the owner's newest step with
//! one ordinary write that puts back only the fields that step changed,
//! so edits by anyone else stay where they are.
//!
//! Undo never quietly throws away someone else's work. When another actor
//! changed one of the step's fields later, deleted what the step changed,
//! or put something inside what the step created, undo stops and explains
//! who changed what, as a `conflict` error.
//!
//! - [`Capture`] reads a write's surroundings before and after it commits.
//! - [`plan`] checks a step against the project as it is now and builds
//!   the write that undoes it.
//! - [`UndoService`] keeps bounded stacks per owner, merges the writes of
//!   one gesture into one step, and runs undo and redo.
//!
//! The crate reads the project through [`Source`] and writes through a
//! closure, so the server wires it to the runtime and the tests to the
//! write engine's in-memory document.

mod capture;
mod inverse;
mod record;
mod service;
mod snapshot;
mod step;

pub use capture::{
    Capture, LIBRARY_REFUSAL, Needs, RACE_REFUSAL, READ_REFUSAL, SWAP_REFUSAL, Stamp, needs,
};
pub use inverse::{Blocked, Plan, explain, plan, snapshot_for};
pub use record::{Entity, Fields, Record, describe_field};
pub use service::{Clock, Config, StepInfo, SystemClock, TOO_BIG_REFUSAL, Targets, UndoService};
pub use snapshot::{Scope, Snapshot, Source};
pub use step::{FieldChange, Step, StepKind, Touch, diff};
