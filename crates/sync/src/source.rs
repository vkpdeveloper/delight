//! Where initial snapshots come from.

use delight_protocol::sync::{Snapshot, Subscription};
use delight_protocol::{Generation, ProtocolError, Revision};

/// A snapshot read for one subscription.
#[derive(Clone, Debug, PartialEq)]
pub struct SourceSnapshot {
    /// The project generation the read was made at.
    pub generation: Generation,
    /// The scope revision the read was made at: the document revision for
    /// `outline`, the library revision for `library` and the artboard
    /// revision for `artboard`. For `issues`, the artboard revision when the
    /// subscription is limited to one artboard, else the document revision.
    pub revision: Revision,
    pub snapshot: Snapshot,
}

/// Reads the current state of a subscription's scope.
///
/// The hub calls this without holding its own lock, so commits keep flowing
/// while a snapshot is read; patches published meanwhile are held and sent
/// after the snapshot. `presence` subscriptions never reach the source: the
/// hub owns presence. The storage layer implements this in Wave 2; tests use
/// an in-memory project.
pub trait SnapshotSource: Send + Sync + 'static {
    fn snapshot(&self, subscription: &Subscription) -> Result<SourceSnapshot, ProtocolError>;
}
