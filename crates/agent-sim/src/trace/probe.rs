//! Server-side measures from `/api/metrics` while the trace runs: memory as
//! the server reports it, and the write queue after every burst (how deep
//! it got and how long it took to drain). Process RSS and CPU are sampled
//! outside, every 5 s, by `perf/load/run.sh`.

use super::{conn::Server, writer::first_burst_mark};
use serde::Serialize;
use serde_json::Value;
use std::{
    collections::BTreeMap,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};
use tokio::sync::watch;

/// When each client's burst write finished (landed or gave up), by burst
/// mark (1 for the first minute mark, 2 for the second, ...).
pub type BurstLog = Arc<Mutex<BTreeMap<u64, usize>>>;

const POLL: Duration = Duration::from_millis(200);

/// How many clients write on each burst mark, worked out for one mark at a
/// time from each client's phase rather than stored for every mark.
#[derive(Clone, Debug, Default)]
pub struct BurstPlan {
    period: f64,
    /// Each client's phase: (start, end) in seconds from the trace start.
    phases: Vec<(f64, f64)>,
}

impl BurstPlan {
    pub fn new(period: f64, phases: impl IntoIterator<Item = (f64, f64)>) -> Self {
        Self {
            period,
            phases: phases.into_iter().collect(),
        }
    }

    /// Clients due to write on `mark`, the same marks `burst_marks` gives.
    pub fn clients_on(&self, mark: u64) -> usize {
        self.phases
            .iter()
            .filter(|(start, end)| {
                mark >= first_burst_mark(*start, self.period) && (mark as f64) * self.period < *end
            })
            .count()
    }
}
const DRAIN_LIMIT: Duration = Duration::from_secs(30);

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Burst {
    /// Seconds from the start of the trace.
    pub at_secs: f64,
    pub measured: bool,
    /// Deepest write queue seen after the burst.
    pub max_depth: u64,
    /// Clients due to write on this mark, and how many had finished their
    /// burst write when the probe stopped watching.
    pub expected_writes: usize,
    pub finished_writes: usize,
    /// Time from the burst mark until every client's burst write had
    /// finished and the queue was empty, or none if that took over 30 s.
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

/// Polls until `stop` turns true. `expected` says, by burst mark, how many
/// clients write on it; `log` is where they report finishing.
#[allow(clippy::too_many_arguments)]
pub async fn run(
    server: Server,
    t0: Instant,
    burst_every: f64,
    measure_from: f64,
    end: f64,
    expected: BurstPlan,
    log: BurstLog,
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
            let mark = (due / burst_every).round() as u64;
            let want = expected.clients_on(mark);
            if want == 0 {
                continue;
            }
            let at = t0 + Duration::from_secs_f64(due);
            let mut burst = Burst {
                at_secs: due,
                measured: due >= measure_from,
                max_depth: 0,
                expected_writes: want,
                finished_writes: 0,
                drained_ms: None,
            };
            // The burst has drained once every client due on this mark has
            // had its burst write answered and the queue is empty. An empty
            // queue alone isn't enough: a client still waiting on an
            // earlier write sends its burst write late. The count is read
            // before the queue is sampled, so the empty queue is one seen
            // after the last burst write was answered.
            while at.elapsed() < DRAIN_LIMIT {
                let finished = log
                    .lock()
                    .map(|log| log.get(&mark).copied().unwrap_or(0))
                    .unwrap_or(0);
                match server.get_json("/api/metrics").await {
                    Ok(metrics) => {
                        let depth = queued(&metrics).unwrap_or(0);
                        burst.max_depth = burst.max_depth.max(depth);
                        burst.finished_writes = finished;
                        if depth == 0 && finished >= want {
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
