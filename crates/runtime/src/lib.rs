//! Delight's runtime: the pieces of Wave 1 wired into one working system.
//!
//! - [`StoreDoc`] is the `.delight` store (W1-02) seen through the write
//!   engine's `DocumentRead` and `DocumentStore` traits (W1-03).
//! - [`RuntimeTsx`] compiles and prints TSX (W1-04) with the Tailwind
//!   mapping (W1-05).
//! - Each open project has its own write thread fed by the engine's
//!   [`delight_engine::FairQueue`], so writes commit one at a time and no
//!   caller starves another.
//! - [`Runtime`] is the MCP [`delight_mcp::Backend`] (W1-06) and the sync
//!   hub's [`delight_sync::SnapshotSource`] (W1-07); every commit is
//!   published to the hub, which sends the writing agent's presence before
//!   the patch.
//! - Checkpoints live in the store; compare, restore and recover run W1-18's
//!   history logic over them.
//! - [`checks`] is where the design checks attach (W2-03): the engine's
//!   checker, the issues each commit rechecks, and `lint run`.
//! - [`export`] reads a version of a project for `delight-export`, so the
//!   MCP `export` tool produces React, TSX, design-system and `.delight`
//!   exports, of the current state or of a checkpoint.
//! - [`seed`] makes new projects, including the Atom project the tests and
//!   the `seed_atom` example use.

pub mod checks;
pub mod doc;
pub mod export;
pub mod history;
pub mod project;
pub mod runtime;
pub mod seed;
pub mod tsx;

pub use checks::{Apply, Checks, FollowUp, Later};
pub use doc::{Actors, StoreDoc};
pub use project::OpenProject;
pub use runtime::{EXTENSION, Runtime, RuntimeConfig, system_actor};
pub use tsx::RuntimeTsx;

/// What a writer may change, re-exported for the server.
pub use delight_engine::Role;
