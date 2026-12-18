//! Latency samples and per-client counters.

use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// p50, p95, p99 and max of a set of millisecond samples.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Percentiles {
    pub count: usize,
    pub p50: f64,
    pub p95: f64,
    pub p99: f64,
    pub max: f64,
}

impl Percentiles {
    pub fn of(values: &[f64]) -> Self {
        let mut sorted = values.to_vec();
        sorted.sort_by(f64::total_cmp);
        Self {
            count: sorted.len(),
            p50: crate::run::percentile(&sorted, 50.0),
            p95: crate::run::percentile(&sorted, 95.0),
            p99: crate::run::percentile(&sorted, 99.0),
            max: sorted.last().copied().unwrap_or(0.0),
        }
    }
}

/// What each simulated client published, counted over the measured window.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Counters {
    /// Writes started (each counted once, however many tries it took).
    pub attempted: u64,
    /// Writes acknowledged.
    pub accepted: u64,
    /// Tries refused because another write moved the artboard first.
    pub conflicted: u64,
    /// Tries sent again: after a conflict, a timeout or a busy answer.
    pub retried: u64,
    /// Tries that got no answer in time.
    pub timed_out: u64,
    /// Writes given up on, with the last reason.
    pub failed: u64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_failure: Option<String>,
}

impl Counters {
    pub fn add(&mut self, other: &Counters) {
        self.attempted += other.attempted;
        self.accepted += other.accepted;
        self.conflicted += other.conflicted;
        self.retried += other.retried;
        self.timed_out += other.timed_out;
        self.failed += other.failed;
        if other.last_failure.is_some() {
            self.last_failure.clone_from(&other.last_failure);
        }
    }
}

/// Millisecond samples by operation type.
#[derive(Clone, Debug, Default)]
pub struct Samples {
    /// The acknowledged try alone, by op kind (`textEdit`, ..., `checkpoint`,
    /// `context`).
    pub ack: BTreeMap<String, Vec<f64>>,
    /// From the first try to the acknowledgement, retries included.
    pub total: Vec<f64>,
}

impl Samples {
    pub fn record(&mut self, kind: &str, ack_ms: f64) {
        self.ack.entry(kind.to_string()).or_default().push(ack_ms);
    }

    pub fn merge(&mut self, other: Samples) {
        for (kind, values) in other.ack {
            self.ack.entry(kind).or_default().extend(values);
        }
        self.total.extend(other.total);
    }

    /// Every acknowledged write of the trace's mix, all kinds together.
    pub fn writes(&self) -> Vec<f64> {
        self.ack
            .iter()
            .filter(|(kind, _)| {
                super::mix::OpKind::ALL
                    .iter()
                    .any(|op| op.key() == kind.as_str())
            })
            .flat_map(|(_, values)| values.iter().copied())
            .collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn trace_percentiles_and_write_samples() {
        let mut samples = Samples::default();
        for ms in 1..=100 {
            samples.record("textEdit", ms as f64);
        }
        samples.record("context", 5000.0);
        let writes = Percentiles::of(&samples.writes());
        assert_eq!(writes.count, 100);
        assert!(writes.max <= 100.0);
        assert!(writes.p95 >= 90.0 && writes.p95 <= 100.0);
    }
}
