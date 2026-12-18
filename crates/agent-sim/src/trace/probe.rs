//! Server-side measures from `/api/metrics` while the trace runs: memory as
//! the server reports it, and the write queue after every burst (how deep
//! it got and how long it took to drain). Process RSS and CPU are sampled
//! outside, every 5 s, by `perf/load/run.sh`.

use super::conn::Server;
use serde::Serialize;
use serde_json::Value;
use std::time::{Duration, Instant};
use tokio::sync::watch;

const POLL: Duration = Duration::from_millis(200);
const DRAIN_LIMIT: Duration = Duration::from_secs(30);

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Burst {
    /// Seconds from the start of the trace.
    pub at_secs: f64,
    pub measured: bool,
    /// Deepest write queue seen after the burst.
    pub max_depth: u64,
    /// Time from the burst until the queue was empty, or none if it never
    /// emptied within 30 s.
    pub drained_ms: Option<f64>,
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MemorySample {
    pub at_secs: f64,
    pub resident_bytes: Option<u64>,
    pub queued_writes: Option<u64>,
    pub open_projects: Option<u64>,
}

#[derive(Clone, Debug, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ProbeReport {
    pub bursts: Vec<Burst>,
    pub memory: Vec<MemorySample>,
    /// The server's own figures at the end of the trace.
    #[serde(skip_serializing_if = "Value::is_null")]
    pub final_metrics: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

fn queued(metrics: &Value) -> Option<u64> {
    metrics["backend"]["queuedWrites"].as_u64()
}

fn open_projects(metrics: &Value) -> Option<u64> {
    match &metrics["backend"]["openProjects"] {
        Value::Array(list) => Some(list.len() as u64),
        other => other.as_u64(),
    }
}

/// Polls until `stop` turns true.
pub async fn run(
    server: Server,
    t0: Instant,
    burst_every: f64,
    measure_from: f64,
    end: f64,
    mut stop: watch::Receiver<bool>,
) -> ProbeReport {
    let mut report = ProbeReport::default();
    let mut next_memory = 0.0f64;
    let mut next_burst = burst_every;
    loop {
        let now = t0.elapsed().as_secs_f64();
        let due = next_memory.min(next_burst);
        if due >= end {
            break;
        }
        if due > now {
            tokio::select! {
                _ = stop.changed() => break,
                _ = tokio::time::sleep(Duration::from_secs_f64(due - now)) => {}
            }
        }
        if due == next_burst {
            next_burst += burst_every;
            let at = t0 + Duration::from_secs_f64(due);
            let mut burst = Burst {
                at_secs: due,
                measured: due >= measure_from,
                max_depth: 0,
                drained_ms: None,
            };
            // Let the burst's writes reach the queue first.
            tokio::time::sleep(Duration::from_millis(20)).await;
            while at.elapsed() < DRAIN_LIMIT {
                match server.get_json("/api/metrics").await {
                    Ok(metrics) => {
                        let depth = queued(&metrics).unwrap_or(0);
                        burst.max_depth = burst.max_depth.max(depth);
                        if depth == 0 {
                            burst.drained_ms = Some(at.elapsed().as_secs_f64() * 1000.0);
                            break;
                        }
                    }
                    Err(err) => {
                        report.error = Some(err.0);
                        break;
                    }
                }
                tokio::time::sleep(POLL).await;
            }
            report.bursts.push(burst);
        } else {
            next_memory += 5.0;
            let sample = match server.get_json("/api/metrics").await {
                Ok(metrics) => MemorySample {
                    at_secs: due,
                    resident_bytes: metrics["residentBytes"].as_u64(),
                    queued_writes: queued(&metrics),
                    open_projects: open_projects(&metrics),
                },
                Err(err) => {
                    report.error = Some(err.0);
                    MemorySample {
                        at_secs: due,
                        resident_bytes: None,
                        queued_writes: None,
                        open_projects: None,
                    }
                }
            };
            report.memory.push(sample);
        }
    }
    report.final_metrics = server.get_json("/api/metrics").await.unwrap_or(Value::Null);
    report
}
