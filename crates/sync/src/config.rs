//! Hub settings.

use delight_protocol::MAX_OPS_PER_BATCH;
use delight_protocol::sync::SyncLimits;

/// The limits sent in `welcome` unless the runtime chooses others.
pub fn default_limits() -> SyncLimits {
    SyncLimits {
        max_message_bytes: 1_048_576,
        max_ops_per_batch: u32::try_from(MAX_OPS_PER_BATCH).unwrap_or(u32::MAX),
        max_queued_patches: 256,
        presence_ttl_ms: 30_000,
    }
}

/// How the hub batches, throttles and expires.
#[derive(Clone, Debug, PartialEq)]
pub struct HubConfig {
    /// Sent to clients in `welcome`. `max_queued_patches` bounds each
    /// subscription's outbound queue and `presence_ttl_ms` expires presence.
    pub limits: SyncLimits,
    /// Patches are coalesced and sent at frame boundaries this far apart.
    pub frame_ms: u64,
    /// At most one presence broadcast per actor in this window, except the
    /// presence that leads an agent's write, which is never held back.
    pub presence_throttle_ms: u64,
    /// A connection whose oldest queued patch or presence message has waited
    /// this long has stopped reading; its subscriptions are told to resync.
    pub stall_ms: u64,
}

impl Default for HubConfig {
    fn default() -> Self {
        Self {
            limits: default_limits(),
            frame_ms: 16,
            presence_throttle_ms: 50,
            stall_ms: 10_000,
        }
    }
}

impl HubConfig {
    pub(crate) fn max_queued(&self) -> usize {
        usize::try_from(self.limits.max_queued_patches).unwrap_or(usize::MAX)
    }

    pub(crate) fn presence_ttl_ms(&self) -> u64 {
        u64::from(self.limits.presence_ttl_ms)
    }
}
