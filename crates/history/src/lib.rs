//! Checkpoints and history for Delight.
//!
//! This crate keeps named versions that stay true forever, compares and
//! restores them, recovers one historical artboard into the current design,
//! and keeps the attributed activity log.
//!
//! - **Checkpoints** ([`History::create_checkpoint`]) are immutable
//!   manifests of page order, artboard geometry and nodes, component
//!   definitions, variables and modes, assets (record and bytes), rules and
//!   exceptions. Content is addressed by its SHA-256, so an unchanged
//!   artboard or token is stored once however many checkpoints include it.
//!   A checkpoint keeps its author as the full [`delight_protocol::Actor`]
//!   at the time, so an agent's two-word name, client, model and reasoning
//!   effort stay true after the agent redeclares itself.
//! - **Compare** ([`History::compare`]) lists changed artboards and changed
//!   definitions between two versions, either of which may be the live
//!   state.
//! - **Restore** ([`History::plan_restore`], [`History::restore`]) saves an
//!   automatic checkpoint of the outgoing state, hands back the restored
//!   state with the generation advanced, and records the restore in the
//!   activity log, so history stays linear.
//! - **Recover** ([`History::recover`]) copies one historical artboard into
//!   a current page as a write batch for the engine, rebinding to today's
//!   library or importing missing or changed dependencies under new IDs. It
//!   never overwrites the live library.
//! - **Activity** ([`History::record_write`], [`History::activity`]) is one
//!   [`delight_protocol::HistoryEntry`] per committed write, queryable by
//!   actor, client kind, artboard, operation, node and property.
//!
//! Storage goes through [`SnapshotStore`]; the `.delight` file implements it
//! and [`MemorySnapshotStore`] stands in for tests. Times are passed in by
//! the caller as RFC 3339 strings.

pub mod activity;
pub mod attribution;
pub mod checkpoints;
pub mod compare;
pub mod error;
pub mod hash;
pub mod manifest;
pub mod recover;
pub mod resolve;
pub mod restore;
pub mod state;
pub mod store;

pub use activity::{ActivityPage, NewEntry, changed_props};
pub use attribution::{describe_actor, validate_actor};
pub use checkpoints::{AssetSource, NewCheckpoint, NoAssetBytes};
pub use error::{HistoryError, Result};
pub use manifest::{AssetEntry, BlobKey, Manifest};
pub use recover::{
    BindingAction, BindingDifference, BindingStatus, DependencyKind, RecoverRequest, Recovery,
};
pub use resolve::resolve_variable;
pub use restore::{RestoreRequest, Restored};
pub use state::{ArtboardSnapshot, ProjectState};
pub use store::{
    ActivityQuery, ActivityRecord, CheckpointRecord, MemorySnapshotStore, SnapshotStore, TouchKind,
    TouchedNode,
};

/// The history service for one project, over its snapshot store.
///
/// It keeps no state of its own beyond the store, so dropping it and opening
/// it again on the same store is a restart.
#[derive(Debug)]
pub struct History<S> {
    store: S,
}

impl<S: SnapshotStore> History<S> {
    pub fn open(store: S) -> Self {
        Self { store }
    }

    pub fn store(&self) -> &S {
        &self.store
    }

    pub fn store_mut(&mut self) -> &mut S {
        &mut self.store
    }

    pub fn into_store(self) -> S {
        self.store
    }
}
