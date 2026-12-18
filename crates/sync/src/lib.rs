//! Delight's sync hub: fans committed changes out to live viewers and keeps
//! presence, including agent cursors.
//!
//! The runtime owns the WebSocket; this crate owns what goes through it.
//!
//! - **Subscriptions** (`outline`, `library`, `artboard`, `presence`,
//!   `issues`) answer with `subscribed` and a snapshot from a
//!   [`SnapshotSource`], then `patch` messages whose `seq` rises by one per
//!   subscription.
//! - **Publishing** a [`Commit`] after a durable commit never waits on a
//!   viewer. Patches are coalesced per record and sent at frame boundaries
//!   (16 ms).
//! - **Bounded queues.** Each subscription may have
//!   `SyncLimits::max_queued_patches` messages waiting. Past that, or when a
//!   reader has not read for 10 s, the queue is dropped and the client gets
//!   `resyncRequired` with reason `behind`, then a fresh snapshot on
//!   `resync`.
//! - **Generations.** A restore ends the project's subscriptions and sends
//!   `generationChanged`.
//! - **Presence** is kept in memory only, throttled per actor and expired
//!   after `SyncLimits::presence_ttl_ms` without updates or on disconnect.
//!   An agent's commit moves its presence to the first created or changed
//!   node with `activity: "writing"` and the write's label, and that
//!   `presenceUpserted` is queued before the write's patches, which carry
//!   the same `cursor`.
//!
//! ```no_run
//! # use std::sync::Arc;
//! # use delight_sync::{Hub, SnapshotSource};
//! # fn run(source: Arc<dyn SnapshotSource>) {
//! let hub = Hub::new(source);
//! let _ticker = hub.spawn_ticker(); // inside a Tokio runtime
//! # }
//! ```

mod clock;
mod commit;
mod config;
mod hub;
mod outbox;
mod routing;
mod source;

pub use clock::{Clock, ManualClock, SystemClock, format_rfc3339_ms};
pub use commit::{Commit, CommitChange};
pub use config::{HubConfig, default_limits};
pub use hub::{AgentPresence, Connection, ConnectionId, Hub, HubStats};
pub use source::{SnapshotSource, SourceSnapshot};
