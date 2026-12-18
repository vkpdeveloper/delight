//! Bounded latency samples and process memory, for `/api/metrics` and load checks.

use crate::util::lock;
use serde_json::{Map, Value, json};
use std::{
    collections::{HashMap, VecDeque},
    sync::Mutex,
    time::{Duration, Instant},
};

/// Samples kept per series. Old samples drop off, so memory stays flat.
const WINDOW: usize = 8192;

#[derive(Default)]
struct Series {
    samples: VecDeque<u64>,
    count: u64,
    max: u64,
}

pub struct Metrics {
    started: Instant,
    series: Mutex<HashMap<&'static str, Series>>,
}

impl Default for Metrics {
    fn default() -> Self {
        Self::new()
    }
}

impl Metrics {
    pub fn new() -> Self {
        Self {
            started: Instant::now(),
            series: Mutex::new(HashMap::new()),
        }
    }

    pub fn uptime(&self) -> Duration {
        self.started.elapsed()
    }

    pub fn record(&self, name: &'static str, elapsed: Duration) {
        let micros = u64::try_from(elapsed.as_micros()).unwrap_or(u64::MAX);
        let mut all = lock(&self.series);
        let series = all.entry(name).or_default();
        if series.samples.len() == WINDOW {
            series.samples.pop_front();
        }
        series.samples.push_back(micros);
        series.count += 1;
        series.max = series.max.max(micros);
    }

    /// Percentiles in milliseconds over the most recent samples of each series.
    pub fn snapshot(&self) -> Value {
        let all = lock(&self.series);
        let mut out = Map::new();
        for (name, series) in all.iter() {
            let mut sorted: Vec<u64> = series.samples.iter().copied().collect();
            sorted.sort_unstable();
            out.insert(
                (*name).to_string(),
                json!({
                    "count": series.count,
                    "p50Ms": millis(percentile(&sorted, 50.0)),
                    "p95Ms": millis(percentile(&sorted, 95.0)),
                    "p99Ms": millis(percentile(&sorted, 99.0)),
                    "maxMs": millis(series.max),
                }),
            );
        }
        Value::Object(out)
    }
}

fn millis(micros: u64) -> f64 {
    (micros as f64 / 1000.0 * 100.0).round() / 100.0
}

/// Nearest-rank percentile of sorted values. Returns 0 for no values.
pub fn percentile(sorted: &[u64], p: f64) -> u64 {
    if sorted.is_empty() {
        return 0;
    }
    let rank = ((p / 100.0) * sorted.len() as f64).ceil() as usize;
    sorted[rank.clamp(1, sorted.len()) - 1]
}

/// Resident memory of this process in bytes, where the platform tells us.
pub fn resident_bytes() -> Option<u64> {
    #[cfg(target_os = "linux")]
    {
        let status = std::fs::read_to_string("/proc/self/status").ok()?;
        let line = status.lines().find(|l| l.starts_with("VmRSS:"))?;
        let kib: u64 = line.split_whitespace().nth(1)?.parse().ok()?;
        Some(kib * 1024)
    }
    #[cfg(target_os = "macos")]
    {
        let output = std::process::Command::new("ps")
            .args(["-o", "rss=", "-p", &std::process::id().to_string()])
            .output()
            .ok()?;
        let kib: u64 = String::from_utf8_lossy(&output.stdout)
            .trim()
            .parse()
            .ok()?;
        Some(kib * 1024)
    }
    #[cfg(not(any(target_os = "linux", target_os = "macos")))]
    {
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn percentiles_use_nearest_rank() {
        let values: Vec<u64> = (1..=100).collect();
        assert_eq!(percentile(&values, 50.0), 50);
        assert_eq!(percentile(&values, 95.0), 95);
        assert_eq!(percentile(&values, 100.0), 100);
        assert_eq!(percentile(&[], 95.0), 0);
    }

    #[test]
    fn window_is_bounded() {
        let metrics = Metrics::new();
        for _ in 0..(WINDOW + 10) {
            metrics.record("write", Duration::from_micros(1500));
        }
        let snapshot = metrics.snapshot();
        assert_eq!(snapshot["write"]["count"], (WINDOW + 10) as u64);
        assert_eq!(snapshot["write"]["p95Ms"], 1.5);
        assert_eq!(lock(&metrics.series)["write"].samples.len(), WINDOW);
    }
}
